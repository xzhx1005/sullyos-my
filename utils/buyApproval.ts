/**
 * 买了吗：让一个角色看用户想买的东西、价格和理由，给一句「通过 / 驳回」和理由。
 *
 * 四条边界（改之前先看）：
 * 1. 走公共管线：人设、这个角色挂载的世界书都按 `apps.buyApproval` 场景装配，
 *    记忆一条都不读——召回结果、宫殿门牌、印象档案、自我领悟都是从聊天里长出来的；
 * 2. 图上信息只用于判断这个东西是什么、值不值，用户没传就不提；
 * 3. 提示词必须压住两种跑偏：宠溺（「想要就买」）和把用户当有钱人（「这点钱还纠结」），
 *    结论要落在用户写的那几条理由上；
 * 4. 结果只回给调用方存进「买了吗」的表，不写回聊天、不进记忆。
 */

import type { APIConfig, BuyApprovalVerdict, CharacterProfile, UserProfile } from '../types';
import { AppID } from '../types';
import { ContextBuilder, type ContextMessage } from './context';
import { resolveDialogueApi } from './characterApi';
import { normalizeLlmBaseUrl } from './llmEndpoint';
import { safeFetchJson } from './safeApi';
import { readAssistantMessage, splitInlineThinking } from './assistantThinking';
import { describeImageWithVisionApi, isVisionApiReady } from './visionApi';
import { isVisionInputUnsupportedError } from './userCameraSnapshot';

/** 想买什么：够写清型号 / 规格，又不至于塞进一整段广告文案。 */
export const BUY_APPROVAL_ITEM_LIMIT = 60;
/** 买与不买的理由上限。 */
export const BUY_APPROVAL_REASON_LIMIT = 300;
/** 替代品上限。 */
export const BUY_APPROVAL_ALTERNATIVE_LIMIT = 300;
/** 一次提交最多几张图。 */
export const BUY_APPROVAL_IMAGE_LIMIT = 4;
/** 角色给出的理由上限：要能说清判断，又不至于写成一整篇小作文。 */
export const BUY_APPROVAL_COMMENT_LIMIT = 400;
/** 价格上限：挡住误输入的离谱数字，也避免把提示词写成天文数字。 */
export const BUY_APPROVAL_PRICE_MAX = 999_999_999;

/** 审批比聊天短，但带图的请求慢一些；超时就当这次没成，用户可以自己重试。 */
const BUY_APPROVAL_TIMEOUT_MS = 90_000;

/**
 * 玩法规则：追加在核心提示词后面（不进世界书关键词扫描）。
 *
 * 三条硬规则写在这里而不是让角色自己「看情况」：模型默认会往讨好方向漂，
 * 不点名就会开始哄人；反过来也容易变成嘲讽。所以两边都封住，只留「认真看理由」这条路。
 */
export const BUY_APPROVAL_INSTRUCTIONS = [
    '### 这次要做的事：帮他看一笔支出',
    '他不是在和你聊天，你也不用把话发到聊天里：这份判断只留在这张审批单上，他之后自己会看。',
    '先读懂他写的理由，再决定买还是不买：',
    '- 理由具体、指向真实需要（已经缺了、天天用、能解决一个明确的问题、会用很久）就倾向于通过；',
    '- 理由只是在说想要、被种草、怕涨价、怕错过、凑单、别人都有，就倾向于驳回，并把不成立的地方直接讲出来；',
    '- 价格要放回这些理由里看：这笔钱换来的是不是他说的那个用处。他写了更便宜的替代品，就一并比较，明显更划算就直说。',
    '- 你看不到他的收入、存款和账本，也不要去猜。你评价的是这一笔，不是他的经济状况。',
    '结论必须是「通过」或「驳回」中的一个，单独写在第一行，不带任何前缀、冒号、括号或解释。',
    '从第二行开始写理由，200 字以内：用你自己的话说，先点出你认或不认他哪一条，再说清这一笔值不值。可以带上你平时说话的语气，但别写成小作文，也别分点列清单。',
    '这几条是硬规则，违反了这次就白做了：',
    '- 不要宠溺：不许写「想要就买」「我养你」「钱的事你别管」「买就是了」这类话。钱是他自己的，你不是来替他当冤大头的。',
    '- 不要把他当有钱人：不许写「这点钱还纠结」「才这么点」「至于吗」这类话。你不知道他手头宽不宽裕，就不要替他觉得便宜。',
    '- 也不要反过来把他说得可怜、寒酸，更不要说教、数落、教训他。',
    '- 不要编造你知道他以前买过什么、欠过什么钱、家里什么情况。',
].join('\n');

const clip = (value: string | undefined, max: number): string =>
    String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** 价格统一按人民币写：整数不带小数点，小数最多两位。 */
export const formatCny = (price: number): string => {
    const value = Number.isFinite(price) ? Math.max(0, price) : 0;
    const fixed = value.toFixed(2);
    return '¥' + (fixed.endsWith('.00') ? fixed.slice(0, -3) : fixed.replace(/0$/, ''));
};

/**
 * 审批时不读记忆：把神经链接召回、宫殿注入、门牌、印象与自我认知都清掉。
 * 这几块全是从聊天里长出来的，留着就等于读了记忆。
 */
export function stripMemoriesForApproval(char: CharacterProfile): CharacterProfile {
    return {
        ...char,
        memories: [],
        refinedMemories: {},
        activeMemoryMonths: [],
        memoryPalaceEnabled: false,
        memoryPalaceInjection: '',
        roomPlatesInjection: '',
        impression: undefined,
        selfInsights: [],
    };
}

export interface BuyApprovalTextInput {
    item: string;
    price: number;
    reasons: string;
    alternative?: string;
}

/** 审批单正文：只写这一单的信息，不要复述人设（人设已经在系统提示词里）。 */
export function buildBuyApprovalText(input: BuyApprovalTextInput): string {
    const parts = [
        '我想买这个东西，想请你帮我看看该不该买。',
        '',
        `想买的东西：${clip(input.item, BUY_APPROVAL_ITEM_LIMIT)}`,
        `价格：${formatCny(input.price)}`,
        '买与不买的理由：',
        clip(input.reasons, BUY_APPROVAL_REASON_LIMIT) || '（我没写）',
    ];
    const alternative = clip(input.alternative, BUY_APPROVAL_ALTERNATIVE_LIMIT);
    parts.push('', `有没有更便宜的替代品：${alternative || '（我没找到）'}`);
    return parts.join('\n');
}

/**
 * 拼给模型的这条用户消息。图片走 `image_url`；不识图时由调用方换成文字描述再传进来。
 */
export function buildBuyApprovalMessage(input: BuyApprovalTextInput & { images?: string[] }): ContextMessage {
    const text = buildBuyApprovalText(input);
    const images = (input.images || []).filter(Boolean).slice(0, BUY_APPROVAL_IMAGE_LIMIT);
    if (!images.length) return { role: 'user', content: text };
    return {
        role: 'user',
        content: [
            { type: 'text', text },
            ...images.map(url => ({ type: 'image_url' as const, image_url: { url } })),
        ],
    };
}

const NEGATIVE_VERDICT = /(驳回|不通过|不予通过|未通过|否决|不同意|不建议买|不建议|别买|不要买|再想想)/;
const POSITIVE_VERDICT = /(通过|批准|同意|支持买|可以买|值得买|买吧)/;

/** 一句话里有没有明确结论；否定优先，「不通过」不会被当成「通过」。 */
function verdictOf(text: string): BuyApprovalVerdict | undefined {
    if (NEGATIVE_VERDICT.test(text)) return 'rejected';
    if (POSITIVE_VERDICT.test(text)) return 'approved';
    return undefined;
}

/** 去掉模型爱加的 Markdown 与包裹引号，保留换行结构（第一行是结论）。 */
function cleanRaw(raw: string): string {
    return String(raw ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/```[a-z]*\n?/gi, '')
        .replace(/^#{1,6}\s*/gm, '')
        .replace(/\*\*/g, '')
        .replace(/^[\s"'“”「」『』]+|[\s"'“”「」『』]+$/g, '')
        .trim();
}

/**
 * 解析角色返回的「结论 + 理由」。
 *
 * 先看前几行的短行里有没有结论（模型偶尔会加一句「我的结论：」），
 * 找不到再退回全文扫描。理由取结论行之后的部分，并去掉「理由：」这类前缀。
 * 只有结论没有理由时算失败——审批单上留一句「驳回」等于没说。
 */
export function parseBuyApprovalReply(raw: string): { verdict: BuyApprovalVerdict; comment: string } {
    const cleaned = cleanRaw(raw);
    const lines = cleaned.split('\n').map(line => line.trim()).filter(Boolean);

    let verdict: BuyApprovalVerdict | undefined;
    let verdictIndex = -1;
    for (let index = 0; index < Math.min(lines.length, 3); index += 1) {
        if (lines[index].length > 24) continue;
        const found = verdictOf(lines[index]);
        if (found) {
            verdict = found;
            verdictIndex = index;
            break;
        }
    }
    if (!verdict) verdict = verdictOf(cleaned);

    const body = verdictIndex >= 0 ? lines.slice(verdictIndex + 1) : lines;
    const comment = body
        .join('\n')
        .replace(/^(审批)?理由\s*[：:]\s*/, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .slice(0, BUY_APPROVAL_COMMENT_LIMIT);

    if (!verdict) throw new Error('模型没有给出「通过」或「驳回」，可以再试一次');
    if (!comment) throw new Error('模型只给了结论、没写理由，可以再试一次');
    return { verdict, comment };
}

/** 这个角色的对话 API 够不够发一次审批请求。 */
export const isBuyApprovalApiReady = (api?: APIConfig | null): boolean =>
    Boolean(api?.baseUrl?.trim() && api?.model?.trim());

export interface BuyApprovalRequestInput {
    apiConfig: APIConfig;
    char: CharacterProfile;
    user: UserProfile;
    item: string;
    price: number;
    reasons: string;
    alternative?: string;
    /** 用户随单提交的图片（data URL）。 */
    images?: string[];
    signal?: AbortSignal;
}

/**
 * 生成一次审批。
 *
 * 图片两种走法：配了独立识图就直接拿文字描述（主模型不用支持图片），
 * 没配就把图放进消息里交给主模型。失败一律抛错，不拿本地模板冒充审批结果。
 */
export async function requestBuyApproval(input: BuyApprovalRequestInput): Promise<{ verdict: BuyApprovalVerdict; comment: string }> {
    const api = resolveDialogueApi(input.apiConfig, input.char);
    if (!isBuyApprovalApiReady(api)) throw new Error('还没有配置对话 API');

    const images = (input.images || []).filter(Boolean).slice(0, BUY_APPROVAL_IMAGE_LIMIT);
    const meta = {
        appId: AppID.BuyApproval,
        appName: '买了吗',
        charId: input.char.id,
        charName: input.char.name,
        purpose: '审批建议',
    };

    let message: ContextMessage;
    if (images.length && isVisionApiReady(input.apiConfig.visionApi)) {
        const descriptions: string[] = [];
        for (const [index, url] of images.entries()) {
            if (input.signal?.aborted) throw new DOMException('已取消', 'AbortError');
            const description = await describeImageWithVisionApi(url, input.apiConfig.visionApi, { ...meta, purpose: '审批图片识图' });
            descriptions.push(`图 ${index + 1}：${description}`);
        }
        message = {
            role: 'user',
            content: [buildBuyApprovalText(input), '', '[图片里能看到的内容]', ...descriptions].join('\n'),
        };
    } else {
        message = buildBuyApprovalMessage({ ...input, images });
    }

    const messages = await ContextBuilder.buildCharacterRequest({
        scene: 'apps.buyApproval',
        char: stripMemoriesForApproval(input.char),
        user: input.user,
        includeDetailedMemories: false,
        // 审批只关心这一笔：不带日程、不带「距离上次联系多久」，免得角色顺手聊起今天的事。
        timeOptions: { skipTimeAwareness: true },
        instructions: BUY_APPROVAL_INSTRUCTIONS,
    }, [message]);

    let response: any;
    try {
        response = await safeFetchJson(
            normalizeLlmBaseUrl(api.baseUrl, api.apiType) + '/chat/completions',
            {
                method: 'POST',
                signal: input.signal,
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${api.apiKey}`,
                },
                body: JSON.stringify({ model: api.model, stream: false, temperature: 0.7, messages }),
            },
            0,
            BUY_APPROVAL_TIMEOUT_MS,
            meta,
        );
    } catch (failure) {
        if (images.length && isVisionInputUnsupportedError(failure)) {
            throw new Error('当前对话 API 读不了图片。可以换一个支持图片的模型，或到「设置 → API 配置」配好识图，也可以先去掉图片再提交。');
        }
        throw failure;
    }

    const choice = response?.choices?.[0];
    const text = [
        readAssistantMessage(choice?.message).content,
        typeof choice?.text === 'string' ? choice.text : '',
    ]
        .filter((part): part is string => typeof part === 'string')
        .map(part => splitInlineThinking(part).content.trim())
        .find(Boolean);

    return parseBuyApprovalReply(text || '');
}
