// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyLLMOutput } from '../worker/amsg/src/classifier';
import { CALL_PREFERENCES_KEY } from './callPreferences';
import { CHAR_INVITE_SETTLED_EVENT, charInviteContextText, readCharInvite } from './charInviteCard';
import { extractCharInviteDirectives, formatCharInviteTag } from './charInviteParse';
import { buildCharInviteTeaching } from './charInvitePrompt';
import { deliverCharInvites, INCOMING_CALL_EVENT, isProactiveCallAllowed, settleCharInvite } from './charInvites';
import { DB } from './db';

const setDefault = (allowed: boolean) => localStorage.setItem(CALL_PREFERENCES_KEY, JSON.stringify({ proactiveCallDefault: allowed }));
const deliver = (char: any, directives: any[], charId = char.id) => deliverCharInvites({
    char, directives, malformedCount: 0, spokenAt: Date.now(), fromCloud: false,
    save: card => DB.saveMessage({ ...card, charId, role: 'assistant' }),
});

beforeEach(() => { localStorage.clear(); });

describe('标签解析', () => {
    it.each([
        ['[[ACTION:CALL]]', { kind: 'call' }],
        ['[[ACTION:CALL | 想讲睡前故事]]', { kind: 'call', note: '想讲睡前故事' }],
        ['【【打电话｜想你了】】', { kind: 'call', note: '想你了' }],
    ])('认得 %s', (tag, expected) => {
        const out = extractCharInviteDirectives(`好呀\n${tag}`);
        expect(out).toEqual({ cleanedText: '好呀', directives: [expected], malformedCount: 0 });
        expect(extractCharInviteDirectives(formatCharInviteTag(out.directives[0])).directives).toEqual([expected]);
    });

    it.each(['【来电】是她打来的', '[打电话] 这件事', '我想打电话给你', '[[ACTION:LOCK | app | 彼方 | 45]]'])('普通叙述和别的标签原样留着：%s', text => {
        expect(extractCharInviteDirectives(text)).toEqual({ cleanedText: text, directives: [], malformedCount: 0 });
    });

    it('云端 Worker 把标签转成指令，正文里不留标签', () => {
        expect(classifyLLMOutput('等我\n[[ACTION:CALL | 想你]]')).toMatchObject({
            kind: 'finish', cleanedText: '等我',
            directives: [{ type: 'invite_call', note: '想你' }],
        });
    });
});

describe('开关', () => {
    it('来电：角色单独设置优先，没设置跟随默认，默认不允许', () => {
        expect(isProactiveCallAllowed({})).toBe(false);
        setDefault(true);
        expect(isProactiveCallAllowed({})).toBe(true);
        expect(isProactiveCallAllowed({ proactiveCall: 'deny' })).toBe(false);
        setDefault(false);
        expect(isProactiveCallAllowed({ proactiveCall: 'allow' })).toBe(true);
    });

    it('没开就不教，也不执行', async () => {
        const char = { id: 'off' };
        expect(buildCharInviteTeaching(char)).toBe('');
        await deliver(char, [{ kind: 'call' }]);
        expect(await DB.getMessagesByCharId('off', true)).toHaveLength(0);
    });

    it('开了就教，云端快照同样按开关教', () => {
        const char = { id: 'on', proactiveCall: 'allow' as const };
        expect(buildCharInviteTeaching(char)).toContain('ACTION:CALL');
        expect(buildCharInviteTeaching(char, true)).toContain('ACTION:CALL');
    });
});

describe('落卡片与状态', () => {
    it('来电存下时就是未接，再交给界面响铃；接听后角色看到的也跟着变', async () => {
        const onRing = vi.fn();
        window.addEventListener(INCOMING_CALL_EVENT, onRing);
        await deliver({ id: 'caller', proactiveCall: 'allow' }, [{ kind: 'call', note: '讲故事' }]);
        window.removeEventListener(INCOMING_CALL_EVENT, onRing);
        const [message] = await DB.getMessagesByCharId('caller', true);
        expect(readCharInvite(message)).toEqual({ kind: 'call', note: '讲故事', status: 'missed' });
        expect(onRing.mock.calls[0][0].detail).toMatchObject({ charId: 'caller', messageId: message.id });
        expect(charInviteContextText(message, '阿澈', '小明')).toBe('[阿澈给小明打了电话（打电话的原因：讲故事），小明没有接到]');
        await settleCharInvite('caller', message.id, 'accepted');
        const [after] = await DB.getMessagesByCharId('caller', true);
        expect(charInviteContextText(after, '阿澈', '小明')).toContain('小明接听了');
    });

    it('用户回应后通知云端快照重传', async () => {
        const settled = vi.fn();
        window.addEventListener(CHAR_INVITE_SETTLED_EVENT, settled);
        await deliver({ id: 'sync', proactiveCall: 'allow' }, [{ kind: 'call' }]);
        expect(settled).not.toHaveBeenCalled();
        await settleCharInvite('sync', (await DB.getMessagesByCharId('sync', true))[0].id, 'declined');
        window.removeEventListener(CHAR_INVITE_SETTLED_EVENT, settled);
        expect(settled.mock.calls[0][0].detail).toBe('sync');
    });

    it('状态写不进去时留下原因，不抛给通话', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await settleCharInvite('caller', 999999, 'accepted');
        expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ messageId: 999999, error: expect.any(Error) }));
        warn.mockRestore();
    });

    it('形状不对的卡片按没有处理', () => {
        expect(readCharInvite({ metadata: { invite: { kind: 'meet', status: 'pending' } } })).toBeNull();
        expect(readCharInvite({ metadata: { invite: { kind: 'call', status: 'ringing' } } })).toBeNull();
    });
});
