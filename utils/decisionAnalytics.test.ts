/**
 * 决策模型复核的结局埋点：三种结果各有一条，失败原因按固定分类，
 * 题目、答案、Key、地址、模型名和报错原文一个字都不能出门（docs/analytics.md「加新埋点的规矩」）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./amsgStateSync', () => ({ syncAmsgLlmCredentials: vi.fn() }));

import * as analyticsMod from './analytics';
import { DecisionApiError, requestDecisions } from './decisionApi';
import { decisionElapsedBucket, decisionFailureReason, trackDecisionUseToggle } from './decisionAnalytics';

const POISON = { stem: '小明的毒药题干-417', answer: '毒药标准答案-418', user: '毒药用户答案-419', key: 'poison-key-420', url: 'https://poison-host-421.example.invalid/v1beta', model: 'poison-model-422' };
const decisionApi = { format: 'gemini' as const, apiKey: POISON.key, baseUrl: POISON.url, model: POISON.model };

let track: ReturnType<typeof vi.spyOn>;
beforeEach(() => { track = vi.spyOn(analyticsMod, 'trackEvent').mockImplementation(() => {}); });
afterEach(() => { track.mockRestore(); vi.unstubAllGlobals(); });

const respond = (body: unknown, status = 200) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));
const reported = () => track.mock.calls.map(([name, props]) => [name, props]);
const expectNoLeak = () => {
    const serialized = JSON.stringify(track.mock.calls);
    for (const secret of Object.values(POISON)) expect(serialized).not.toContain(secret);
};

describe('失败原因分类', () => {
    const failWith = async (response: () => Promise<Response>, timeoutMs?: number) => {
        vi.stubGlobal('fetch', vi.fn(response));
        return requestDecisions(decisionApi, '输入', { q1: { type: 'yesno', prompt: '？' } }, { timeoutMs })
            .then(() => { throw new Error('应当失败'); }, (e: DecisionApiError) => e);
    };

    it('内容被拦只认 400 + 安全过滤错误码；填错 Key 的 400 归「其他」', async () => {
        for (const code of ['safety', 'prohibited_content', 'blocklist', 'image_safety', 'content_blocked']) {
            expect(decisionFailureReason(await failWith(async () => new Response(JSON.stringify({ error: { code, message: 'x' } }), { status: 400 })))).toBe('内容被拦');
        }
        const badKey = await failWith(async () => new Response(JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }), { status: 400 }));
        expect(decisionFailureReason(badKey)).toBe('其他');
    });

    it('鉴权、网络、超时、没有答案表、全没答', async () => {
        expect(decisionFailureReason(await failWith(async () => new Response('{}', { status: 401 })))).toBe('鉴权失败');
        expect(decisionFailureReason(await failWith(async () => { throw new TypeError('Failed to fetch'); }))).toBe('网络或跨域');
        expect(decisionFailureReason(new DecisionApiError('请求超时', undefined, true))).toBe('请求超时');
        expect(decisionFailureReason(await failWith(async () => new Response('{}', { status: 200 })))).toBe('返回内容为空');
        expect(decisionFailureReason()).toBe('返回内容为空');
    });

    it('用时档位', () => {
        expect([0, 499, 500, 999, 1000, 2999, 3000].map(decisionElapsedBucket))
            .toEqual(['不到0.5秒', '不到0.5秒', '0.5到1秒', '0.5到1秒', '1到3秒', '1到3秒', '3秒以上']);
    });
});

describe('智能语境 · 会话档位', () => {
    /** 每个用例换一份新模块：计数和「已装监听」是模块级状态。 */
    async function freshSession() {
        vi.resetModules();
        const listeners: Array<() => void> = [];
        const doc = { visibilityState: 'visible', addEventListener: (type: string, fn: () => void) => { if (type === 'visibilitychange') listeners.push(fn); } };
        vi.stubGlobal('document', doc);
        const analytics = await import('./analytics');
        const spy = vi.spyOn(analytics, 'trackEvent').mockImplementation(() => {});
        const mod = await import('./decisionAnalytics');
        const goHidden = () => { doc.visibilityState = 'hidden'; listeners.forEach(fn => fn()); doc.visibilityState = 'visible'; };
        return { mod, spy, goHidden };
    }

    it('计数本身不发请求，切到后台才报一次档位；档位没变不重报', async () => {
        const { mod, spy, goHidden } = await freshSession();
        for (let i = 0; i < 12; i++) mod.noteSmartContextDecision({ elapsedMs: 600, failed: false });
        mod.noteSmartContextDecision({ elapsedMs: 1500, failed: true, error: new DecisionApiError('请求超时', undefined, true) });
        mod.noteSmartContextDecision({ elapsedMs: 300, failed: true, error: new DecisionApiError('HTTP 400', 400, false, true) });
        mod.noteSmartContextDecisionRevised();
        expect(spy).not.toHaveBeenCalled();
        goHidden();
        goHidden();
        expect(spy.mock.calls).toEqual([['本次会话决策模型判断语境', {
            次数: '11-50', 失败占比: '一成到一半', 内容被拦占失败: '一成到一半', 典型用时: '0.5到1秒', 有改判: '是',
        }]]);
    });

    it('一次都没问过的会话不产生事件', async () => {
        const { mod, spy, goHidden } = await freshSession();
        mod.noteSmartContextDecisionRevised();
        goHidden();
        expect(spy).not.toHaveBeenCalled();
    });

    it('比例档位边界', async () => {
        const { mod } = await freshSession();
        expect([[0, 5], [1, 20], [1, 10], [5, 10], [6, 10], [10, 10], [1, 0]].map(([part, total]) => mod.decisionShareBucket(part, total)))
            .toEqual(['0', '不到一成', '一成到一半', '一成到一半', '过半', '全部', '0']);
    });

    it('真实请求路径：对话原文、Key、地址、模型名一个字都不进上报', async () => {
        const { spy, goHidden } = await freshSession();
        const { startSmartContextDecisions } = await import('./memoryPalace/contextDecisions');
        localStorage.setItem('os_api_config', JSON.stringify({ baseUrl: 'https://chat.example.invalid/v1', decisionApi }));
        respond({ error: { code: 'safety', message: `${POISON.user} blocked` } }, 400);
        const result = await startSmartContextDecisions({
            messages: [{ id: 1, charId: 'c', role: 'user', type: 'text', content: POISON.user, timestamp: 1 }],
            charName: POISON.stem, userName: POISON.answer, engagement: true, localContext: true,
        });
        expect(result).toBeNull();
        goHidden();
        expect(spy.mock.calls).toEqual([['本次会话决策模型判断语境', {
            次数: '1-10', 失败占比: '全部', 内容被拦占失败: '全部', 典型用时: '不到0.5秒', 有改判: '否',
        }]]);
        const serialized = JSON.stringify(spy.mock.calls);
        for (const secret of Object.values(POISON)) expect(serialized).not.toContain(secret);
        localStorage.clear();
    });
});

describe('切换决策模型用途', () => {
    it('只带固定的用途和状态', async () => {
        trackDecisionUseToggle('study', false);
        trackDecisionUseToggle('smartContext', true);
        trackDecisionUseToggle('memoryLinks', false);
        trackDecisionUseToggle(POISON.key as never, true);
        expect(reported()).toEqual([
            ['切换决策模型用途', { 用途: '自习室填空题', 状态: '关' }],
            ['切换决策模型用途', { 用途: '聊天智能语境', 状态: '开' }],
            ['切换决策模型用途', { 用途: '记忆关联', 状态: '关' }],
        ]);
        expectNoLeak();
    });
});
