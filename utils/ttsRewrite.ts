/**
 * 手动「转语音」前的口播改写：先用对话模型把这条消息改写成适合朗读的中文台词，再交给 TTS。
 * 这里只有纯计算（提示词、结果清洗与校验），请求由 Chat.tsx 走对话 API 发出。
 *
 * 失败（请求空、结果太长或太短、混进标签/旁白/英文、丢了数字或专名）一律返回 null，
 * 调用方静默回退原文，不影响转语音本身。
 */

const MIN_RATIO = 0.7;
const MAX_RATIO = 1.4;
const CJK = /[\u3400-\u9fff]/;
const LATIN_OR_NUMBER = /[A-Za-z][A-Za-z0-9._%+-]*|\d+(?:[.,:]\d+)*/g;
const URL = /(?:https?:\/\/|www\.)[^\s，。！？；、）)】]+/gi;

export interface TtsRewriteTurn { speaker: string; text: string }
export interface TtsRewriteInput {
    /** 已经清掉 TTS 标记的台词。 */
    text: string;
    /** 最近一两轮对话，用来判断语气；模型不许复述或回答它们。 */
    recent?: readonly TtsRewriteTurn[];
    /** 角色名，用来提醒保持自称。 */
    charName?: string;
}

const trimLine = (text: string, max: number): string => {
    const line = text.replace(/\s+/g, ' ').trim();
    return line.length > max ? `${line.slice(0, max)}…` : line;
};

/** 拼改写提示词；返回 system 和 user 两段，交给 chat/completions。 */
export function buildTtsRewritePrompt(input: TtsRewriteInput): { system: string; user: string } {
    const context = (input.recent || [])
        .map(turn => ({ speaker: turn.speaker.trim(), text: trimLine(turn.text, 120) }))
        .filter(turn => turn.text)
        .map(turn => `${turn.speaker || '对方'}：${turn.text}`)
        .join('\n');
    const system = [
        '你负责把一句话改写成适合直接朗读的中文口播台词，保留原意和情绪。',
        '规则：',
        '1. 只输出改写后的台词本身，不要解释，不要加引号、括号、旁白、动作或表情描述，也不要写「改写如下」这类前言。',
        '2. 只用中文。原文里的数字、英文专名、网址和链接原样保留，不要翻译、不要删掉。',
        '3. 不要添加原文没有的信息，长度和原文差不多（大约是原文的 0.7 到 1.4 倍）。',
        '4. 让它像人在说话：可以调整语序、补一点自然的语气词，但不要改成书面语或播音腔。',
        ...(input.charName ? [`5. 这是${input.charName}要说的话，保持第一人称和原来的自称，不要用旁白介绍 TA。`] : []),
        ...(context ? [`最近的对话（只用来判断语气，不要复述，也不要回答）：\n${context}`] : []),
    ].join('\n');
    return { system, user: input.text };
}

const stripWrappingQuotes = (text: string): string => text
    .replace(/^["'“”「」『』]+/, '')
    .replace(/["'“”「」『』]+$/, '')
    .trim();

const tokensOf = (text: string): Set<string> => new Set((text.match(LATIN_OR_NUMBER) || []).map(token => token.toLowerCase()));
const urlsOf = (text: string): string[] => (text.match(URL) || []).map(url => url.replace(/[.,;:!?，。；：！？]+$/, ''));

/** 去掉模型偶尔加的整段引号；其余原样留着交给校验。 */
export function normalizeTtsRewrite(raw: string): string {
    return stripWrappingQuotes(raw.replace(/\r\n?/g, '\n').trim());
}

/** 原文里有没有中文——没有中文的消息（纯外语）不改写，保持原来的链路。 */
export const containsChinese = (text: string): boolean => CJK.test(text);

/**
 * 改写结果能不能用。空结果、长度跑偏、带标签/括号/前言、混进原文没有的英文或数字、
 * 丢了原文的专名或链接，都算不能用。
 */
export function isUsableTtsRewrite(original: string, rewritten: string): boolean {
    const before = original.trim();
    const after = rewritten.trim();
    if (!after || !containsChinese(after)) return false;
    if (/[<>[\]{}（）()*]/.test(after)) return false;
    if (/^(?:改写|润色|口播|优化|整理)(?:后|如下|结果)?[：:，,]?/.test(after)) return false;
    const ratio = after.length / Math.max(1, before.length);
    if (ratio < MIN_RATIO || ratio > MAX_RATIO) return false;
    for (const url of urlsOf(before)) if (!after.includes(url)) return false;
    const beforeTokens = tokensOf(before);
    const afterTokens = tokensOf(after);
    for (const token of beforeTokens) if (!afterTokens.has(token)) return false;
    for (const token of afterTokens) if (!beforeTokens.has(token)) return false;
    return true;
}

/** 清洗并校验；能用返回台词，不能用返回 null（调用方回退原文）。 */
export function usableTtsRewrite(original: string, raw: string): string | null {
    const rewritten = normalizeTtsRewrite(raw);
    return isUsableTtsRewrite(original, rewritten) ? rewritten : null;
}
