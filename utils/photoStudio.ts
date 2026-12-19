/**
 * 照相馆：把「角色设定 + 用户想拍的照片」写成一段画面描述（参考词），
 * 再交给聊天生图同一套接口出图，图直接存进该角色的相册。
 *
 * 三条边界：
 * 1. 只读人设（角色外貌、核心设定、角色专属的用户资料），不装世界书、不召回记忆——
 *    这是一次轻请求，不是剧情生成；
 * 2. 出图完全复用 utils/chatImageGen（同一套槽位、同一套参考图规则、同样的 200 秒超时）；
 * 3. 参考词失败直接抛错，不拿用户原文硬画——那等于白扣一次生图。
 */

import type { APIConfig, CharacterProfile, UserProfile } from '../types';
import { normalizeLlmBaseUrl } from './llmEndpoint';
import { safeFetchJson } from './safeApi';
import { readAssistantMessage, splitInlineThinking } from './assistantThinking';

/** 用户需求输入上限：够写清一整个画面，又不至于把整篇作文塞进提示词。 */
export const PHOTO_STUDIO_REQUEST_LIMIT = 500;

/** 参考词上限：跟聊天生图的画面描述同一个量级。 */
export const PHOTO_STUDIO_SCENE_LIMIT = 600;

/** 人设摘要各自的截断长度：只够写清外观与气质，不把整份角色卡发过去。 */
const CHAR_DESCRIPTION_LIMIT = 300;
const CHAR_PROMPT_LIMIT = 600;
const CHAR_WORLDVIEW_LIMIT = 200;
const USER_BIO_LIMIT = 300;

/** 生成参考词比出图快得多；超时就当这次没成，用户可以自己重试。 */
const PHOTO_STUDIO_PROMPT_TIMEOUT_MS = 60_000;

const clip = (value: string | undefined, max: number): string =>
    String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * 拼给文本模型的说明。
 *
 * 只输出画面描述：出现解释、编号、引号或画面内的文字都会直接污染生图提示词，
 * 而下游 composeImagePrompt 不会再做二次清洗。
 */
const SCENE_SYSTEM_PROMPT = [
    '你是摄影指导，要为用户写一段可以直接交给文生图模型的画面描述。',
    '只输出画面描述本身：不要解释、不要引号、不要 Markdown、不要编号或分镜，不要写画面里的文字、水印或对话框。',
    '画面里必须写清：人物外观（发型、眼睛、体型、常穿的衣着）、表情与动作、所处场景、光线与时段、整体氛围、镜头与构图。',
    '外观与气质以给定设定为准，不要新增与设定冲突的特征；用户想要的情景优先，但不能改变人物的根本外观。',
    `不超过 ${PHOTO_STUDIO_SCENE_LIMIT} 字。`,
].join('\n');

export interface PhotoStudioSceneInput {
    char: CharacterProfile;
    /** 已经过 resolveCharacterUser 合并的当前用户资料。 */
    user: UserProfile;
    /** 用户自由输入的需求：场景 / 动作 / 氛围 / 服装等。 */
    request: string;
    /** 画面里是否还有用户本人（合照 / 给用户拍照）。 */
    withUser: boolean;
}

/** 角色与用户的人设摘要，供参考词请求使用。 */
export function buildPhotoStudioSceneMessages(input: PhotoStudioSceneInput): Array<{ role: 'system' | 'user'; content: string }> {
    const { char, user, withUser } = input;
    const parts: string[] = ['人物设定：', `姓名：${char.name}`];
    const description = clip(char.description, CHAR_DESCRIPTION_LIMIT);
    if (description) parts.push(`简介：${description}`);
    const persona = clip(char.systemPrompt, CHAR_PROMPT_LIMIT);
    if (persona) parts.push(`核心设定：${persona}`);
    const worldview = clip(char.worldview, CHAR_WORLDVIEW_LIMIT);
    if (worldview) parts.push(`所在世界：${worldview}`);

    if (withUser) {
        parts.push('', '画面里还有这个人（用户本人）：', `姓名：${user.name}`);
        const bio = clip(user.bio, USER_BIO_LIMIT);
        if (bio) parts.push(`资料：${bio}`);
    }

    parts.push('', `想要的照片：${clip(input.request, PHOTO_STUDIO_REQUEST_LIMIT) || '（没有额外要求，按人物平时的样子拍）'}`);
    return [
        { role: 'system', content: SCENE_SYSTEM_PROMPT },
        { role: 'user', content: parts.join('\n') },
    ];
}

/** 去掉模型偶尔加上的包裹引号与多余空白，只留一段连续描述。 */
function cleanSceneText(raw: string): string {
    return String(raw ?? '')
        .replace(/^[\s"'“”「」『』]+|[\s"'“”「」『』]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, PHOTO_STUDIO_SCENE_LIMIT);
}

/** 主对话 API 是否够发一次参考词请求。 */
export const isPhotoStudioTextApiReady = (api?: APIConfig | null): boolean =>
    Boolean(api?.baseUrl?.trim() && api?.model?.trim());

/**
 * 用主对话 API 生成一段画面描述。
 * 失败一律抛错：调用方把它算成「参考词失败」，不会退回去拿用户原文直接生图。
 */
export async function generatePhotoStudioScene(input: PhotoStudioSceneInput & {
    apiConfig: APIConfig;
    signal?: AbortSignal;
}): Promise<string> {
    const api = input.apiConfig;
    if (!isPhotoStudioTextApiReady(api)) throw new Error('还没有配置对话 API');

    const response = await safeFetchJson(
        normalizeLlmBaseUrl(api.baseUrl, api.apiType) + '/chat/completions',
        {
            method: 'POST',
            signal: input.signal,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${api.apiKey}`,
            },
            body: JSON.stringify({
                model: api.model,
                stream: false,
                temperature: 0.8,
                messages: buildPhotoStudioSceneMessages(input),
            }),
        },
        0,
        PHOTO_STUDIO_PROMPT_TIMEOUT_MS,
        {
            appId: 'photo_studio',
            appName: '照相馆',
            charId: input.char.id,
            charName: input.char.name,
            purpose: '照相馆参考词',
        },
    );

    const choice = response?.choices?.[0];
    const text = [
        readAssistantMessage(choice?.message).content,
        typeof choice?.text === 'string' ? choice.text : '',
    ]
        .filter((part): part is string => typeof part === 'string')
        .map(part => splitInlineThinking(part).content.trim())
        .find(Boolean);

    const scene = cleanSceneText(text || '');
    if (!scene) throw new Error('模型没有返回画面描述，可以换一个模型再试');
    return scene;
}
