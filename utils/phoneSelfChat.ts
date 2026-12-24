import type { PhoneContact, PhoneEvidence } from '../types';

/**
 * 查手机 ·「用 TA 的号给自己发消息」。
 *
 * 通讯录里固定一条「用户自己」（id 恒为 'self'）：用户在这条对话里以机主的身份打字，
 * 消息立刻以 `assistant` 落进机主与用户的私聊，并打上 `phoneSelfSent` 标记。
 * 角色发现手机被拿去用之后回一条反应（触发与生成见 utils/phoneSelfReaction.ts）。
 *
 * 这里只放纯函数与常量，方便单测。
 */

/** 固定「用户自己」条目的 id。 */
export const SELF_CONTACT_ID = 'self';
/** 代发之后的冷却：冷却期内再发会合并进下一批，不立刻再触发一次。 */
export const PHONE_SELF_COOLDOWN_MS = 10 * 60_000;

/** 落在私聊消息上的标记。reactedAt 有值 = 角色已经发现过，上下文里按普通消息处理。 */
export interface PhoneSelfSentMeta {
    contactId: string;
    batchId: string;
    seq: number;
    reactedAt?: number;
}

export interface PhoneSelfPending {
    batchId: string;
    messageIds: number[];
    texts: string[];
    createdAt: number;
}

export interface PhoneSelfState {
    seq?: number;
    pending?: PhoneSelfPending;
    lastReactedAt?: number;
}

/** 固定的「用户自己」条目：置顶、不可删、没有好感，也不参与真假甄别。 */
export const isSelfContact = (c: PhoneContact | null | undefined): boolean =>
    !!c && (c.isSelf === true || c.id === SELF_CONTACT_ID);

const buildSelfContact = (user: { name: string; avatar?: string }, prev?: PhoneContact): PhoneContact => ({
    ...prev,
    id: SELF_CONTACT_ID,
    name: user.name,
    avatar: user.avatar || prev?.avatar,
    isSelf: true,
    // 用 npc 只为满足类型；所有涉及 real/npc 的行为都会按 isSelf 先排除。
    kind: 'npc',
    affinity: 0,
    status: 'friend',
    createdAt: prev?.createdAt || Date.now(),
});

/**
 * 保证通讯录里有且只有一条置顶的「用户自己」。
 * 没有变化时原样返回传入的数组，调用方据此跳过落库（避免每次进 App 都写一次角色）。
 */
export const ensureSelfContact = (
    contacts: PhoneContact[],
    user: { name: string; avatar?: string },
): PhoneContact[] => {
    if (!user.name) return contacts;
    const prev = contacts.find(isSelfContact);
    const next = buildSelfContact(user, prev);
    const pinnedFirst = !!prev && contacts[0] === prev;
    if (pinnedFirst && prev.name === next.name && prev.avatar === next.avatar) return contacts;
    return [next, ...contacts.filter(c => !isSelfContact(c))];
};

/** 机主手机里那段「我（机主）↔ 用户」的聊天记录。 */
export const findSelfRecord = (records: PhoneEvidence[]): PhoneEvidence | undefined =>
    records.find(r => r.type === 'chat' && r.contactId === SELF_CONTACT_ID);

/** 把一条「我: …」追加进脚本；原有内容原样保留（含归档段）。 */
export const appendSelfLine = (detail: string | undefined, text: string): string => {
    const line = `我: ${text.trim()}`;
    const base = (detail || '').trim();
    return base ? `${base}\n${line}` : line;
};

/** 私聊消息去重编号：同一条代发不会因为重试写两次。 */
export const selfSendDeliveryId = (charId: string, seq: number): string => `phone-self:${charId}:${seq}`;

/** 还没被角色发现过的代发标记（上下文据此标注「不是你发的」）。 */
export const isPendingSelfSent = (metadata: any): boolean =>
    metadata?.phoneSelfSent != null && metadata.phoneSelfSent.reactedAt == null;

/** 一批代发还没被角色发现、且已经出了冷却，才轮得到触发反应。 */
export const shouldReactNow = (state: PhoneSelfState | undefined, nowMs: number): boolean => {
    const pending = state?.pending;
    if (!pending || !pending.messageIds.length) return false;
    const last = state?.lastReactedAt;
    // 从没反应过 = 没有冷却起点，直接触发。
    return last == null || nowMs - last >= PHONE_SELF_COOLDOWN_MS;
};

/** 记一条刚发出的代发：冷却期内的多条并进同一批，一次反应把它们一起交代掉。 */
export const mergeSelfPending = (
    state: PhoneSelfState | undefined,
    sent: { batchId: string; messageId: number; text: string; at: number },
): PhoneSelfState => {
    const pending = state?.pending;
    const merged: PhoneSelfPending = pending
        ? {
            ...pending,
            messageIds: [...pending.messageIds, sent.messageId],
            texts: [...pending.texts, sent.text],
        }
        : { batchId: sent.batchId, messageIds: [sent.messageId], texts: [sent.text], createdAt: sent.at };
    return { ...state, pending: merged };
};

/**
 * 角色反应成功后清掉这一批，并记下冷却起点。
 * batchId 对不上说明期间又攒了新的一批，保留现状等下一次。
 */
export const clearSelfPending = (
    state: PhoneSelfState | undefined,
    batchId: string,
    reactedAt: number,
): PhoneSelfState => {
    if (state?.pending?.batchId !== batchId) return state || {};
    return { ...state, pending: undefined, lastReactedAt: reactedAt };
};

/** 反应这一轮的「本次任务」：把用户代发的内容原样交给角色。 */
export const buildSelfSendReactionInstruction = (input: { userName: string; texts: string[] }): string => {
    // 冷却期里可能攒下很多条，只交代最近的、并且单条截断，避免把提示词撑爆。
    const MAX_ITEMS = 12;
    const MAX_LEN = 200;
    const recent = input.texts.slice(-MAX_ITEMS);
    const omitted = input.texts.length - recent.length;
    const quotes = recent
        .map(t => {
            const text = t.replace(/\s+/g, ' ').trim();
            return `「${text.length > MAX_LEN ? `${text.slice(0, MAX_LEN)}…` : text}」`;
        })
        .filter(q => q !== '「」')
        .join('\n');
    return [
        `你刚发现你的手机被人拿去用过：对方用你的账号，给「${input.userName}」发了下面这些消息——`,
        omitted > 0 ? `（更早还有 ${omitted} 条，大意差不多）` : '',
        quotes,
        '这些不是你发的，你也完全不记得自己说过这些话。现在轮到你想找对方说点什么。',
        '怎么开口按你的人设和你们的关系来定：质问、装作不在意、阴阳一句、发火、当成笑话都行，但必须是你自己的语气，话头落在「你看到了这几条」上。',
        '不要解释成号被盗、喝多了、梦游之类替自己找补的说法，除非以你的人设真的会这么想。',
    ].filter(Boolean).join('\n');
};
