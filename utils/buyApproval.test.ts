import { describe, it, expect } from 'vitest';
import type { CharacterProfile } from '../types';
import {
    BUY_APPROVAL_COMMENT_LIMIT,
    BUY_APPROVAL_IMAGE_LIMIT,
    BUY_APPROVAL_INSTRUCTIONS,
    buildBuyApprovalMessage,
    buildBuyApprovalText,
    formatCny,
    parseBuyApprovalReply,
    stripMemoriesForApproval,
} from './buyApproval';
import { isWorldbookSceneEnabled, worldbookSceneCategoryOf } from './worldbookScenes';

const base = { item: '降噪耳机', price: 1299, reasons: '通勤地铁上太吵，旧耳机左耳没声了。', alternative: '同款二手 700 左右' };

describe('formatCny', () => {
    it('整数不带小数，小数最多两位', () => {
        expect(formatCny(1299)).toBe('¥1299');
        expect(formatCny(9.5)).toBe('¥9.5');
        expect(formatCny(9.05)).toBe('¥9.05');
        expect(formatCny(0)).toBe('¥0');
    });

    it('脏数据按 0 处理', () => {
        expect(formatCny(Number.NaN)).toBe('¥0');
        expect(formatCny(-5)).toBe('¥0');
    });
});

describe('buildBuyApprovalText', () => {
    it('只写这一单的信息：东西、人民币价格、理由、替代品', () => {
        const text = buildBuyApprovalText(base);
        expect(text).toContain('想买的东西：降噪耳机');
        expect(text).toContain('价格：¥1299');
        expect(text).toContain('通勤地铁上太吵，旧耳机左耳没声了。');
        expect(text).toContain('同款二手 700 左右');
    });

    it('没写替代品时明确说明，不让模型自己猜', () => {
        const text = buildBuyApprovalText({ ...base, alternative: '  ' });
        expect(text).toContain('有没有更便宜的替代品：（我没找到）');
    });
});

describe('buildBuyApprovalMessage', () => {
    it('没有图片时是纯文本消息', () => {
        const message = buildBuyApprovalMessage({ ...base, images: [] });
        expect(message.role).toBe('user');
        expect(typeof message.content).toBe('string');
    });

    it('有图片时把图拼在同一轮里，最多 4 张', () => {
        const images = ['data:image/png;base64,AA', 'data:image/png;base64,BB', 'data:image/png;base64,CC', 'data:image/png;base64,DD', 'data:image/png;base64,EE'];
        const message = buildBuyApprovalMessage({ ...base, images });
        expect(Array.isArray(message.content)).toBe(true);
        const parts = message.content as Array<{ type: string }>;
        expect(parts[0].type).toBe('text');
        expect(parts.filter(part => part.type === 'image_url')).toHaveLength(BUY_APPROVAL_IMAGE_LIMIT);
    });
});

describe('BUY_APPROVAL_INSTRUCTIONS', () => {
    it('压住宠溺和「把用户当有钱人」两种跑偏', () => {
        expect(BUY_APPROVAL_INSTRUCTIONS).toContain('不要宠溺');
        expect(BUY_APPROVAL_INSTRUCTIONS).toContain('想要就买');
        expect(BUY_APPROVAL_INSTRUCTIONS).toContain('不要把他当有钱人');
        expect(BUY_APPROVAL_INSTRUCTIONS).toContain('这点钱还纠结');
    });

    it('结论必须落在用户写的理由上，并限定第一行只写结论', () => {
        expect(BUY_APPROVAL_INSTRUCTIONS).toContain('理由具体');
        expect(BUY_APPROVAL_INSTRUCTIONS).toContain('倾向于通过');
        expect(BUY_APPROVAL_INSTRUCTIONS).toContain('倾向于驳回');
        expect(BUY_APPROVAL_INSTRUCTIONS).toContain('单独写在第一行');
    });
});

describe('parseBuyApprovalReply', () => {
    it('第一行是结论，后面是理由', () => {
        const result = parseBuyApprovalReply('通过\n旧耳机都坏了，这笔是替换不是添置，买吧。');
        expect(result.verdict).toBe('approved');
        expect(result.comment).toBe('旧耳机都坏了，这笔是替换不是添置，买吧。');
    });

    it('驳回按否定优先解析，不会把「不通过」读成通过', () => {
        const result = parseBuyApprovalReply('驳回\n你只说了想换新款，旧的那个还能用。');
        expect(result.verdict).toBe('rejected');
        expect(parseBuyApprovalReply('不通过：\n理由：只是怕涨价，不成立。').verdict).toBe('rejected');
    });

    it('容忍加粗、引号和「理由：」前缀', () => {
        const result = parseBuyApprovalReply('**通过**\n\n理由：三个月的通勤都靠它，值。');
        expect(result.verdict).toBe('approved');
        expect(result.comment).toBe('三个月的通勤都靠它，值。');
    });

    it('结论不在第一行时，前几行里也能认出来', () => {
        const result = parseBuyApprovalReply('我的结论：驳回\n先说清楚：这已经是这个月第三副耳机了。');
        expect(result.verdict).toBe('rejected');
        expect(result.comment).toContain('这个月第三副耳机');
    });

    it('没有明确结论时抛错，不猜', () => {
        expect(() => parseBuyApprovalReply('这个东西嘛，你想清楚就好。')).toThrow(/通过|驳回/);
    });

    it('只有结论没有理由时抛错，不存一张空白单', () => {
        expect(() => parseBuyApprovalReply('通过')).toThrow(/理由/);
    });

    it('理由过长时截断', () => {
        const result = parseBuyApprovalReply('通过\n' + '字'.repeat(BUY_APPROVAL_COMMENT_LIMIT + 100));
        expect(result.comment).toHaveLength(BUY_APPROVAL_COMMENT_LIMIT);
    });
});

describe('stripMemoriesForApproval', () => {
    const char = {
        id: 'c1', name: '阿岚', description: '', systemPrompt: '说话简短。', worldview: '',
        memories: [{ date: '2026-12-01', summary: '一起去买过鞋', mood: 'rec' }],
        refinedMemories: { '2026-11': '十一月总结' },
        activeMemoryMonths: ['2026-11'],
        memoryPalaceEnabled: true,
        memoryPalaceInjection: '宫殿召回内容',
        roomPlatesInjection: '门牌内容',
        impression: { personality_core: { summary: 'x', interaction_style: 'y', observed_traits: [] } },
        selfInsights: ['我发现自己不喜欢逛街'],
    } as unknown as CharacterProfile;

    it('清掉全部记忆来源，人设字段保持原样', () => {
        const stripped = stripMemoriesForApproval(char);
        expect(stripped.memories).toEqual([]);
        expect(stripped.refinedMemories).toEqual({});
        expect(stripped.activeMemoryMonths).toEqual([]);
        expect(stripped.memoryPalaceEnabled).toBe(false);
        expect(stripped.memoryPalaceInjection).toBe('');
        expect(stripped.roomPlatesInjection).toBe('');
        expect(stripped.impression).toBeUndefined();
        expect(stripped.selfInsights).toEqual([]);
        expect(stripped.systemPrompt).toBe('说话简短。');
        // 原对象不动，避免把缓存里的角色档案改坏
        expect(char.refinedMemories).toEqual({ '2026-11': '十一月总结' });
    });
});

describe('世界书场景', () => {
    it('买了吗登记在 apps 分类下，勾选分类也能覆盖它', () => {
        expect(worldbookSceneCategoryOf('apps.buyApproval')).toBe('apps');
        expect(isWorldbookSceneEnabled(['apps'], 'apps.buyApproval')).toBe(true);
        expect(isWorldbookSceneEnabled(['apps.buyApproval'], 'apps.buyApproval')).toBe(true);
        expect(isWorldbookSceneEnabled(['apps.checkPhone'], 'apps.buyApproval')).toBe(false);
        expect(isWorldbookSceneEnabled(undefined, 'apps.buyApproval')).toBe(true);
    });
});
