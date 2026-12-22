import { describe, expect, it } from 'vitest';
import { buildTtsRewritePrompt, containsChinese, isUsableTtsRewrite, normalizeTtsRewrite, usableTtsRewrite } from './ttsRewrite';

describe('口播改写提示词', () => {
    it('带上角色名和最近对话，明确只输出中文台词、保留数字和专名', () => {
        const { system, user } = buildTtsRewritePrompt({
            text: '明天 9 点老地方见，别迟到。',
            charName: '小雨',
            recent: [{ speaker: '我', text: '你明天有空吗？' }, { speaker: '小雨', text: '有空呀。' }],
        });
        expect(user).toBe('明天 9 点老地方见，别迟到。');
        expect(system).toContain('只用中文');
        expect(system).toContain('这是小雨要说的话');
        expect(system).toContain('我：你明天有空吗？');
        expect(system).toContain('小雨：有空呀。');
    });
    it('没有上下文和角色名时不带这两段', () => {
        const { system } = buildTtsRewritePrompt({ text: '在吗' });
        expect(system).not.toContain('最近的对话');
        expect(system).not.toContain('要说的话');
    });
});

describe('改写结果校验', () => {
    const original = '明天 9 点老地方见，别迟到。iPhone 记得带上。';
    it('只认中文、长度接近、数字和专名都还在的版本', () => {
        expect(isUsableTtsRewrite(original, '明天 9 点老地方见，别迟到啊，iPhone 记得带上。')).toBe(true);
        expect(usableTtsRewrite(original, '“明天 9 点老地方见，别迟到啊，iPhone 记得带上。”')).toBe('明天 9 点老地方见，别迟到啊，iPhone 记得带上。');
    });
    it('丢掉数字或专名、混进新的英文、带标签括号前言、长度跑偏、空结果都不采用', () => {
        for (const rewritten of [
            '明天点老地方见，别迟到啊，iPhone 记得带上。',
            '明天 9 点老地方见，别迟到啊，手机记得带上。',
            '明天 9 点老地方见，别迟到啊，iPhone 记得带上，OK？',
            '<语音>明天 9 点老地方见，别迟到啊，iPhone 记得带上。</语音>',
            '（叹气）明天 9 点老地方见，别迟到啊，iPhone 记得带上。',
            '改写如下：明天 9 点老地方见，别迟到啊，iPhone 记得带上。',
            '好。',
            '明天 9 点老地方见，别迟到啊，iPhone 记得带上。今天天气不错，我们还可以顺便去吃个饭，再去公园走走，晚上看场电影。',
            '',
        ]) {
            expect(isUsableTtsRewrite(original, rewritten), rewritten).toBe(false);
        }
        expect(containsChinese('iPhone only')).toBe(false);
        expect(containsChinese('带上 iPhone')).toBe(true);
        expect(normalizeTtsRewrite('  “在吗”  ')).toBe('在吗');
    });
});
