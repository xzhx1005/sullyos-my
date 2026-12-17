/**
 * 聊天里的 AI 生图（OpenAI 兼容 `/images/edits` 与 `/images/generations`）。
 *
 * 走法：角色在私聊回复里单独写一行 `[[GEN_IMAGE: 画面描述]]`（画面里还有用户时写
 * `[[GEN_IMAGE_WITH_USER: 画面描述]]`），后处理管线把这一行剥掉，把描述当提示词发给
 * 用户自己配的生图接口，拿回一张图后落成一条 `type: 'image'` 的聊天消息
 * （二进制进 blob_assets，正文里只留 `blobref:` 令牌），并顺手存进角色的相册。
 *
 * 即时对话（回复在云端生成）走同一条出图逻辑，但标签由 worker 的 classifier 结构化回传
 * （描述截到 200 字，避免顶爆 4096 字节的推送上限），客户端在推送落库后现画；参考图仍然
 * 只读本机，不经过 Worker。
 *
 * 三条边界：
 * 1. 默认关，且必须由用户在设置里显式接入并配齐地址、Key、模型才生效；
 * 2. 参考图只认人设里上传的那张：有就走 `/images/edits`，没有就退成纯文生图
 *    （`/images/generations`）。头像、立绘是聊天里的形象，不再拿来顶替参考图；
 *    带用户的画面（合照 / 给 TA 拍照）在用户档案里传了参考图时才把 TA 的图一起带上；
 * 3. 失败一律降级成一条 toast，绝不阻塞已经落库的正文气泡，也不重复扣费（不自动重试）。
 */

import type { CharacterProfile, ImageGenApiConfig } from '../types';
import { getBlobForRef, isBlobRef, isImageValue, putImageBlobDeduped } from './blobRef';
import { resolveEffectiveSlot } from './apiSlots';
import { trackEvent } from './analytics';

/**
 * 角色写出来的一行生图指令。`_WITH_USER` 表示画面里还有用户（合照 / 给 TA 拍照），
 * 要同时参考用户档案里上传的参考图。冒号兼容全角；个别模型会顺手把整行包进反引号，
 * 一并吃掉。
 */
export const CHAT_IMAGE_TAG_RE = /`?\[\[\s*GEN_IMAGE(_WITH_USER)?\s*[:：]\s*([\s\S]*?)\]\]`?/gi;

/** 一条待画的图：画面描述 + 是否要带上用户的参考图。 */
export interface ChatImageRequest {
    prompt: string;
    withUser: boolean;
}

/** 单条描述的长度上限：够写清画面，又不至于把整段正文塞进提示词。 */
const MAX_PROMPT_LENGTH = 600;

/** 生图提示词 + 画面描述拼起来的总长度上限。 */
const MAX_TOTAL_PROMPT_LENGTH = 1200;

/**
 * 把「设置里的生图提示词」和「角色写的画面描述」拼成最终提示词。
 *
 * 提示词在前、描述在后：提示词是固定画风与构图约束，描述是这一次的具体画面。
 * 两者都可能是空串（只配了其中一边），拼完只剩有内容的那段。
 */
export function composeImagePrompt(stylePrompt: string | undefined, scenePrompt: string): string {
    const style = String(stylePrompt ?? '').trim().slice(0, MAX_PROMPT_LENGTH);
    const scene = String(scenePrompt ?? '').trim().slice(0, MAX_PROMPT_LENGTH);
    return [style, scene].filter(Boolean).join('\n').slice(0, MAX_TOTAL_PROMPT_LENGTH);
}

/** 生图普遍比对话慢，给足时间；超时就当这次没画成，不重试。 */
const IMAGE_REQUEST_TIMEOUT_MS = 120_000;

/**
 * 带参考图的那条路被上游当场拒掉的状态码：这些是「请求形状本身不成立」，
 * 校验阶段就失败、不会有半张图产出，退回纯文生图不算重复扣费。
 */
const REFERENCE_REQUEST_REJECTED = new Set([400, 404, 405, 415, 422]);


/**
 * 把回复里的 `[[GEN_IMAGE: …]]` / `[[GEN_IMAGE_WITH_USER: …]]` 摘出来，
 * 并返回剥掉标签后的正文。正文只做换行折叠，其它标点原样保留（下游还有自己的清洗）。
 */
export function extractChatImagePrompts(raw: string): { prompts: ChatImageRequest[]; text: string } {
    const prompts: ChatImageRequest[] = [];
    const text = String(raw ?? '').replace(CHAT_IMAGE_TAG_RE, (_match, withUser: string | undefined, body: string) => {
        const prompt = String(body ?? '')
            .replace(/^[\s"'“”「」『』]+|[\s"'“”「」『』]+$/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, MAX_PROMPT_LENGTH);
        if (prompt) prompts.push({ prompt, withUser: Boolean(withUser) });
        return '';
    });
    return { prompts, text: text.replace(/\n{3,}/g, '\n\n').trim() };
}

/** 解析出生图接口此刻真正生效的连接参数；未开启或没配齐返回 null。 */
export function resolveImageGenEndpoint(
    config?: ImageGenApiConfig | null,
): { baseUrl: string; apiKey: string; model: string } | null {
    if (!config || config.enabled !== true) return null;
    const resolved = resolveEffectiveSlot(config);
    if (!resolved) return null;
    // 预设来自对话槽位，个别用户会把完整对话端点填进 baseUrl；先剥掉再拼 /images/edits 或 /images/generations。
    const baseUrl = resolved.baseUrl.trim()
        .replace(/\/(?:chat\/completions|messages)\/?$/i, '')
        .replace(/\/+$/, '');
    const model = resolved.model.trim();
    if (!baseUrl || !model) return null;
    return { baseUrl, apiKey: resolved.apiKey.trim(), model };
}

export const isImageGenApiReady = (config?: ImageGenApiConfig | null): boolean =>
    Boolean(resolveImageGenEndpoint(config));

/**
 * 角色参考图只认人设里上传的那张（`imageGenReference`）。
 * 头像、立绘、皮肤立绘是聊天里的形象，不拿来当生图参考；没有就由调用方退成纯文生图。
 *
 * 返回列表而不是单张：上传的图可能是备份/角色卡带过来的死令牌，读不出来时
 * 调用方按「没有参考图」处理。
 */
export function pickCharacterReferenceImages(char?: CharacterProfile | null): string[] {
    if (!char) return [];
    const uploaded = char.imageGenReference;
    return isImageValue(uploaded) ? [uploaded] : [];
}

export function pickCharacterReferenceImage(char?: CharacterProfile | null): string | null {
    return pickCharacterReferenceImages(char)[0] ?? null;
}

/**
 * 把字段里的图片值取成 Blob。
 * 令牌读本机 Blob，data URL / http(s) 走 fetch；取不到返回 null（当作没有参考图）。
 */
export async function imageValueToBlob(value: string): Promise<Blob | null> {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) return null;
    if (isBlobRef(trimmed)) return getBlobForRef(trimmed);
    try {
        const response = await fetch(trimmed);
        if (!response.ok) return null;
        const blob = await response.blob();
        return blob.size > 0 ? blob : null;
    } catch {
        return null;
    }
}

/** 从 OpenAI 兼容响应里取出第一张图（base64 或网络地址）。 */
function pickImagePayload(data: any): string | null {
    const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.images) ? data.images : null;
    const first = list?.[0];
    if (!first) return null;
    if (typeof first === 'string') return first.trim() || null;
    const candidate = first.b64_json || first.b64 || first.base64 || first.url || first.image_url?.url;
    return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : null;
}

/** 把接口返回的图（data URL / http 地址 / 裸 base64）变成 Blob。 */
async function payloadToBlob(payload: string): Promise<Blob | null> {
    if (/^data:/i.test(payload) || /^https?:\/\//i.test(payload)) return imageValueToBlob(payload);
    try {
        const binary = atob(payload);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return new Blob([bytes], { type: 'image/png' });
    } catch {
        return null;
    }
}

function referenceFilename(blob: Blob): string {
    const type = (blob.type || '').toLowerCase();
    if (type.includes('jpeg') || type.includes('jpg')) return 'reference.jpg';
    if (type.includes('webp')) return 'reference.webp';
    return 'reference.png';
}

/** 出错时把上游的真实原因带出来，不吞成一句「失败」。带上主机名，方便判断是连不上还是接口报错。 */
function describeImageApiError(status: number, body: string, host: string): string {
    const text = body.trim();
    if (!text) return `生图接口返回 ${status}（${host}）`;
    try {
        const parsed = JSON.parse(text);
        const message = parsed?.error?.message || parsed?.message || parsed?.msg || parsed?.detail;
        if (typeof message === 'string' && message.trim()) return `生图接口返回 ${status}（${host}）：${message.trim().slice(0, 160)}`;
    } catch { /* 非 JSON，按原文截断 */ }
    return `生图接口返回 ${status}（${host}）：${text.slice(0, 160)}`;
}

/**
 * 调一次生图接口，返回生成好的图片 Blob。
 * 有参考图走 `/images/edits`（multipart），没有就退成 `/images/generations`（纯文生图）。
 * 参考图这条路被上游以 4xx 当场拒掉时，会自动退回纯文生图再画一次（见 REFERENCE_REQUEST_REJECTED）；
 * 超时、5xx、返回无图都不重试，那才可能已经扣了费。失败抛错由调用方转成 toast。
 */
export async function generateChatImage(params: {
    config: ImageGenApiConfig;
    /** 角色写的画面描述。 */
    prompt: string;
    /** 设置里的生图提示词（画风 / 构图约束），会拼在描述前面。 */
    stylePrompt?: string;
    /** 角色参考图：人设里上传的那张；没有就传 null。 */
    reference?: Blob | null;
    /** 用户参考图：用户档案里上传的那张，只在合照 / 给用户拍照时带。 */
    userReference?: Blob | null;
    signal?: AbortSignal;
}): Promise<Blob> {
    const endpoint = resolveImageGenEndpoint(params.config);
    if (!endpoint) throw new Error('生图 API 尚未配置完整');
    // 只取主机名进报错：Key 和完整路径不进任何提示/日志。
    const targetHost = (() => {
        try { return new URL(endpoint.baseUrl).host; } catch { return endpoint.baseUrl; }
    })();

    const finalPrompt = composeImagePrompt(params.stylePrompt, params.prompt);
    if (!finalPrompt) throw new Error('没有可用的画面描述');

    const references = [params.reference, params.userReference]
        .filter((blob): blob is Blob => Boolean(blob));

    const headers: Record<string, string> = {};
    if (endpoint.apiKey) headers.Authorization = `Bearer ${endpoint.apiKey}`;
    const jsonHeaders: Record<string, string> = { ...headers, 'Content-Type': 'application/json' };

    /** 纯文生图：没有参考图时唯一的走法，也是参考图被上游拒掉之后的退路。 */
    const textOnlyRequest = () => ({
        url: `${endpoint.baseUrl}/images/generations`,
        body: JSON.stringify({ model: endpoint.model, prompt: finalPrompt, n: 1 }) as BodyInit,
        headers: jsonHeaders,
    });
    /** 带参考图：multipart，不能手写 Content-Type（boundary 由浏览器补）。 */
    const referenceRequest = () => {
        const form = new FormData();
        form.append('model', endpoint.model);
        form.append('prompt', finalPrompt);
        form.append('n', '1');
        if (references.length === 1) {
            form.append('image', references[0], referenceFilename(references[0]));
        } else {
            // 两张参考图（角色 + 用户）：OpenAI 兼容接口的数组字段是 `image[]`。
            for (const blob of references) form.append('image[]', blob, referenceFilename(blob));
        }
        return { url: `${endpoint.baseUrl}/images/edits`, body: form as BodyInit, headers };
    };

    /** 发一次请求；超时 / 取消 / 连不上按原口径抛错，HTTP 状态交给调用处判断。 */
    const send = async (request: { url: string; body: BodyInit; headers: Record<string, string> }) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), IMAGE_REQUEST_TIMEOUT_MS);
        const forwardAbort = () => controller.abort();
        params.signal?.addEventListener('abort', forwardAbort, { once: true });
        try {
            const response = await fetch(request.url, {
                method: 'POST',
                signal: controller.signal,
                headers: request.headers,
                body: request.body,
            });
            return { ok: response.ok, status: response.status, text: await response.text() };
        } catch (error: any) {
            if (params.signal?.aborted) throw Object.assign(new Error('已取消'), { name: 'AbortError' });
            if (error?.name === 'AbortError') throw new Error(`生图超时（${targetHost}），这次没有画成`);
            if (error instanceof TypeError) throw new Error(`连不上生图接口（${targetHost}），请检查地址与网络`);
            throw error;
        } finally {
            clearTimeout(timer);
            params.signal?.removeEventListener('abort', forwardAbort);
        }
    };

    const withReferences = references.length > 0;
    let result = await send(withReferences ? referenceRequest() : textOnlyRequest());
    // 参考图这条路被上游当场拒掉（400/404/405/415/422：这家只支持纯文生图，或者中转把
    // /images/edits 转给了不认参考图的对话模型）——退回纯文生图再画一次。只兜「请求形状
    // 本身不成立」这一档：它在校验阶段就失败，不会有半张图产出，不构成重复扣费；超时和
    // 5xx 不兜，那才可能已经画了一半。
    if (!result.ok && withReferences && REFERENCE_REQUEST_REJECTED.has(result.status)) {
        console.warn('[ChatImageGen] 生图接口不接受参考图，退回纯文生图', result.status);
        result = await send(textOnlyRequest());
    }
    if (!result.ok) throw new Error(describeImageApiError(result.status, result.text, targetHost));
    const bodyText = result.text;

    let parsed: any;
    try { parsed = JSON.parse(bodyText); } catch { throw new Error('生图接口返回的内容不是有效数据'); }
    const payload = pickImagePayload(parsed);
    if (!payload) throw new Error('生图接口没有返回图片');
    const blob = await payloadToBlob(payload);
    if (!blob || blob.size === 0) throw new Error('生图接口返回的图片读不出来');
    return blob;
}

/** 生成的图存进 blob_assets，返回可直接塞进消息正文的令牌。 */
export async function persistGeneratedImage(blob: Blob): Promise<string> {
    const { token } = await putImageBlobDeduped(blob);
    return token;
}

export type ChatImageGenFailure = '接口报错' | '返回无图' | '存储失败';

/**
 * 云端回放去重闸门：同一条推送可能被重试或重放两次，而生图要真金白银。
 *
 * 只记最近 50 个 key（一般是 `push:<messageId>`），先领后画；领过就返回 false，调用方跳过。
 * 读写失败一律放行——宁可多画一次，也不能因为存储坏掉永远画不出来。
 * 本地聊天不传 key，走不到这里，行为跟以前完全一致。
 */
const IMAGE_GEN_ONCE_STORE_KEY = 'os_chat_image_gen_once';
const IMAGE_GEN_ONCE_LIMIT = 50;

export function claimChatImageGenOnce(key: string): boolean {
    const trimmed = String(key ?? '').trim();
    if (!trimmed) return true;
    let list: string[] = [];
    try {
        const raw = JSON.parse(localStorage.getItem(IMAGE_GEN_ONCE_STORE_KEY) || '[]');
        if (Array.isArray(raw)) list = raw.filter((item): item is string => typeof item === 'string');
    } catch {
        list = [];
    }
    if (list.includes(trimmed)) return false;
    list.push(trimmed);
    try {
        localStorage.setItem(IMAGE_GEN_ONCE_STORE_KEY, JSON.stringify(list.slice(-IMAGE_GEN_ONCE_LIMIT)));
    } catch { /* 写不进去也放行，最多多画一次 */ }
    return true;
}

/**
 * 埋点：只报固定结果与固定失败原因，不带提示词、模型名、地址、角色或报错原文。
 * 失败原因用来区分「没画成」到底是配置问题还是上游问题。
 */
export function trackChatImageGen(result: '成功' | '失败', reason?: ChatImageGenFailure): void {
    const payload: Record<string, string> = { 结果: result };
    if (result === '失败' && reason) payload.原因 = reason;
    trackEvent('生成聊天图片', payload);
}

/** 把生成阶段的报错归到固定的失败原因上，避免把上游原文写进埋点。 */
export function classifyChatImageFailure(error: unknown): ChatImageGenFailure {
    const message = String((error as any)?.message ?? '');
    if (message.includes('没有返回图片') || message.includes('读不出来')) return '返回无图';
    return '接口报错';
}
