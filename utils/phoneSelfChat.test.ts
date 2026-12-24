import { describe, expect, it } from 'vitest';
import type { PhoneContact } from '../types';
import {
    SELF_CONTACT_ID, PHONE_SELF_COOLDOWN_MS, appendSelfLine, buildSelfSendReactionInstruction,
    clearSelfPending, ensureSelfContact, isPendingSelfSent, isSelfContact, mergeSelfPending,
    selfSendDeliveryId, shouldReactNow,
} from './phoneSelfChat';

const contact = (over: Partial<PhoneContact> & { name: string }): PhoneContact => ({
    ...over,
    id: over.id || `ct-${over.name}`,
    name: over.name,
    kind: over.kind || 'npc',
    affinity: over.affinity ?? 0,
    status: over.status || 'friend',
    createdAt: over.createdAt ?? 1,
});

describe('固定「用户自己」联系人', () => {
    it('没有时补一条并置顶', () => {
        const list = [contact({ name: '阿哲' }), contact({ name: '小鹿' })];
        const next = ensureSelfContact(list, { name: '我', avatar: 'me.png' });
        expect(next[0]).toMatchObject({ id: SELF_CONTACT_ID, name: '我', avatar: 'me.png', isSelf: true });
        expect(next.map(c => c.name)).toEqual(['我', '阿哲', '小鹿']);
        expect(isSelfContact(next[0])).toBe(true);
    });

    it('已存在且没变化时返回原数组，不触发写库', () => {
        const first = ensureSelfContact([contact({ name: '阿哲' })], { name: '我' });
        expect(ensureSelfContact(first, { name: '我' })).toBe(first);
    });

    it('改名或头像变化时就地更新，不产生重复条目', () => {
        const first = ensureSelfContact([contact({ name: '阿哲' })], { name: '我', avatar: 'a.png' });
        const next = ensureSelfContact(first, { name: '小夏', avatar: 'b.png' });
        expect(next.filter(isSelfContact)).toHaveLength(1);
        expect(next[0]).toMatchObject({ name: '小夏', avatar: 'b.png', createdAt: first[0].createdAt });
    });

    it('即使通讯录里已有同名联系人也不会顶掉固定条目', () => {
        const list = [contact({ name: '阿哲' }), contact({ name: '我', id: 'npc-me' })];
        const next = ensureSelfContact(list, { name: '我' });
        expect(next.filter(c => c.name === '我')).toHaveLength(2);
        expect(next[0].id).toBe(SELF_CONTACT_ID);
        expect(next.some(c => c.id === 'npc-me')).toBe(true);
    });
});

describe('代发脚本与去重', () => {
    it('按「我:」追加一行，原文保留', () => {
        expect(appendSelfLine(undefined, ' 在吗 ')).toBe('我: 在吗');
        expect(appendSelfLine('对方: 你是谁\n我: 老地方见', '别装')).toBe('对方: 你是谁\n我: 老地方见\n我: 别装');
    });

    it('去重编号按角色与序号区分', () => {
        expect(selfSendDeliveryId('c1', 2)).not.toBe(selfSendDeliveryId('c2', 2));
        expect(selfSendDeliveryId('c1', 2)).toBe('phone-self:c1:2');
    });
});

describe('待反应与冷却', () => {
    const sent = (id: number, text: string) => ({ batchId: 'b1', messageId: id, text, at: 1000 });

    it('冷却期内的多条合并进同一批', () => {
        const s1 = mergeSelfPending(undefined, sent(1, '第一条'));
        const s2 = mergeSelfPending(s1, { ...sent(2, '第二条'), batchId: 'b2' });
        expect(s2.pending).toMatchObject({ batchId: 'b1', messageIds: [1, 2], texts: ['第一条', '第二条'] });
    });

    it('没有待反应不触发；出了冷却才触发', () => {
        const state = mergeSelfPending(undefined, sent(1, '在吗'));
        expect(shouldReactNow(state, 1000)).toBe(true);
        expect(shouldReactNow({ ...state, lastReactedAt: 1000 }, 1000 + PHONE_SELF_COOLDOWN_MS - 1)).toBe(false);
        expect(shouldReactNow({ ...state, lastReactedAt: 1000 }, 1000 + PHONE_SELF_COOLDOWN_MS)).toBe(true);
        expect(shouldReactNow({ pending: { batchId: 'b', messageIds: [], texts: [], createdAt: 0 } }, 9e12)).toBe(false);
    });

    it('反应成功后清掉同一批并记冷却起点；批号对不上则保留', () => {
        const state = mergeSelfPending(undefined, sent(1, '在吗'));
        expect(clearSelfPending(state, 'other', 5000)).toBe(state);
        expect(clearSelfPending(state, 'b1', 5000)).toMatchObject({ pending: undefined, lastReactedAt: 5000 });
    });

    it('标记只在角色反应前算「不是我发的」', () => {
        expect(isPendingSelfSent({ phoneSelfSent: { batchId: 'b', seq: 1 } })).toBe(true);
        expect(isPendingSelfSent({ phoneSelfSent: { batchId: 'b', seq: 1, reactedAt: 9 } })).toBe(false);
        expect(isPendingSelfSent(undefined)).toBe(false);
    });
});

describe('反应指令', () => {
    it('把代发内容原样交给角色，并说明不是它发的', () => {
        const text = buildSelfSendReactionInstruction({ userName: '小夏', texts: ['在吗', '  别装  '] });
        expect(text).toContain('「小夏」');
        expect(text).toContain('「在吗」');
        expect(text).toContain('「别装」');
        expect(text).toContain('这些不是你发的');
        expect(text).not.toContain('「」');
    });

    it('代发太多时只交代最近的，并说明更早还有几条', () => {
        const texts = Array.from({ length: 15 }, (_, i) => `第${i}条`);
        const text = buildSelfSendReactionInstruction({ userName: '小夏', texts });
        expect(text).toContain('更早还有 3 条');
        expect(text).not.toContain('第0条');
        expect(text).toContain('第14条');
    });
});
