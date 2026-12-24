// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { ChatPrompts } from './chatPrompts';
import type { CharacterProfile, Message, UserProfile } from '../types';

const char = {
    id: 'ps-char', name: '阿一', memories: [],
    contextRangePolicyVersion: 1, contextRangeMode: 'manual', contextLimit: 50,
} as unknown as CharacterProfile;
const user = { name: '小夏' } as UserProfile;

const msg = (over: Partial<Message>): Message => ({
    id: 1, charId: char.id, role: 'assistant', type: 'text', content: '在吗', timestamp: 1_700_000_000_000,
    ...over,
} as Message);

const history = (messages: Message[]) => ChatPrompts.buildMessageHistory(messages, 50, char, user, []).apiMessages;

describe('查手机代发 · 上下文标注', () => {
    it('还没被角色发现的代发消息，进上下文时标注「不是你发的」', () => {
        const api = history([msg({ metadata: { phoneSelfSent: { contactId: 'self', batchId: 'b1', seq: 1 } } })]);
        expect(String(api[0].content)).toContain('这条不是你自己发的');
        expect(String(api[0].content)).toContain('在吗');
    });

    it('角色发现过（reactedAt 有值）之后，恢复成普通消息', () => {
        const api = history([msg({
            metadata: { phoneSelfSent: { contactId: 'self', batchId: 'b1', seq: 1, reactedAt: 1_700_000_100_000 } },
        })]);
        expect(String(api[0].content)).not.toContain('这条不是你自己发的');
        expect(api[0].role).toBe('assistant');
    });

    it('用户自己的消息不受影响', () => {
        const api = history([msg({
            role: 'user', content: '我出门了',
            metadata: { phoneSelfSent: { contactId: 'self', batchId: 'b1', seq: 1 } },
        })]);
        expect(String(api[0].content)).not.toContain('这条不是你自己发的');
    });
});
