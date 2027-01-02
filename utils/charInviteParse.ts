/**
 * 角色主动来电的标签解析。纯函数，零依赖，浏览器与 Cloudflare Worker 共用同一份：
 * 云端生成的回复由 Worker 认出标签、转成指令随消息下发，手机拼回标签后和本地回复走同一套执行。
 */

export type CharInviteDirective = { kind: 'call'; note?: string };

export interface ExtractedCharInvites {
    cleanedText: string;
    directives: CharInviteDirective[];
    malformedCount: number;
}

const MAX_NOTE = 120;

const KEYWORDS = 'CALL|打电话|来电';

// 有双层括号或 `ACTION:` 前缀才算标签：「[来电]」「【来电】」这类单层写法在叙述里太常见。
const BRACKETED_RE = new RegExp(
    `(\\[{1,2}|【{1,2})\\s*(ACTION\\s*[:：]\\s*)?(${KEYWORDS})\\s*(?:[:：|｜]([^\\[\\]【】\\r\\n]{0,360}))?(?:\\]{1,2}|】{1,2})`, 'giu');
const BARE_LINE_RE = new RegExp(
    `^[ \\t]*ACTION[ \\t]*[:：][ \\t]*(${KEYWORDS})[ \\t]*(?:[:：|｜]([^\\r\\n]{0,360}))?$`, 'gimu');

// 竖线和括号不能留在字段里：拼回标签时会把一段切成两段，或提前闭合标签。
const cleanField = (value: string, max: number): string => Array.from(value
    .replace(/[|｜]/gu, '/')
    .replace(/[[\]【】]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()).slice(0, max).join('');

const parseBody = (rest: string): CharInviteDirective => {
    const note = cleanField(rest, MAX_NOTE);
    return { kind: 'call', ...(note ? { note } : {}) };
};

/** 正式格式：`[[ACTION:CALL | 理由]]`。 */
export const extractCharInviteDirectives = (text: string): ExtractedCharInvites => {
    const directives: CharInviteDirective[] = [];
    let malformedCount = 0;
    const consume = (rest: string): string => {
        directives.push(parseBody(rest));
        return '';
    };
    const cleaned = (text || '')
        .replace(BRACKETED_RE, (whole, open: string, prefix: string | undefined, _keyword: string, rest: string | undefined) =>
            open.length === 2 || prefix ? consume(rest ?? '') : whole)
        .replace(BARE_LINE_RE, (_whole, _keyword: string, rest: string | undefined) => consume(rest ?? ''));
    // 没认出标签时原样奉还，连空白都不碰。
    if (!directives.length && !malformedCount) return { cleanedText: text || '', directives, malformedCount };
    return {
        cleanedText: cleaned.replace(/[ \t]+\r?\n/gu, '\n').replace(/\n{3,}/gu, '\n\n').trim(),
        directives,
        malformedCount,
    };
};

/** 把指令拼回规范标签。 */
export const formatCharInviteTag = (directive: CharInviteDirective): string => {
    const note = cleanField(directive.note ?? '', MAX_NOTE);
    const fields = ['ACTION:CALL', note];
    return `[[${fields.filter(Boolean).join(' | ')}]]`;
};
