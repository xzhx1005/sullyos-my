import { describe, expect, it } from 'vitest';
import {
    buildExtrasLineMessages,
    buildExtrasReviewMessages,
    cleanExtrasReply,
    extractExtrasStoryBlocks,
    findExtrasNoteInRange,
    makeExtrasNoteId,
    resolveExtrasNoteRange,
    resolveExtrasReality,
    splitExtrasSentences,
} from './extrasReading';
import type { StoryExtrasLineNote, StoryExtrasThreadMessage } from '../types';

describe('番外共读标签', () => {
    it('缺省跟随原剧情的真实/虚构设置，允许番外单独切换', () => {
        expect(resolveExtrasReality({ writesToCharacterMemory: true })).toBe('real');
        expect(resolveExtrasReality({ writesToCharacterMemory: false })).toBe('fiction');
        expect(resolveExtrasReality({ writesToCharacterMemory: true, extrasReality: 'fiction' })).toBe('fiction');
        expect(resolveExtrasReality({ writesToCharacterMemory: false, extrasReality: 'real' })).toBe('real');
    });
});

describe('番外分句', () => {
    it('按句末标点和换行切分，句内省略号不拆句，并保留原文字符偏移', () => {
        const text = '“这本书也要带走吗？”她没有回答。我……算了。\n第二行';
        const sentences = splitExtrasSentences(text);
        expect(sentences.map(sentence => sentence.text)).toEqual([
            '“这本书也要带走吗？”',
            '她没有回答。',
            '我……算了。',
            '第二行',
        ]);
        sentences.forEach(sentence => {
            expect(text.slice(sentence.start, sentence.end)).toBe(sentence.text);
        });
    });

    it('没有句末标点时整段作为一句，空文本不产生句子', () => {
        expect(splitExtrasSentences('  只有一段文字  ')).toEqual([{ start: 2, end: 8, text: '只有一段文字' }]);
        expect(splitExtrasSentences('  \n ')).toEqual([]);
    });
});

describe('番外锚点与正文提取', () => {
    it('优先使用原偏移，偏移不符时按引文重新定位', () => {
        const block = '第一句。第二句。第一句。';
        expect(resolveExtrasNoteRange(block, { start: 0, end: 4, quote: '第一句。' })).toEqual({ start: 0, end: 4 });
        expect(resolveExtrasNoteRange(block, { start: 9, end: 13, quote: '第一句。' })).toEqual({ start: 8, end: 12 });
        expect(resolveExtrasNoteRange(block, { start: 0, end: 3, quote: '不存在。' })).toBeNull();
    });

    it('只提取正文 story 段落，忽略场景与选项标签', () => {
        const content = '<scene_header>车站</scene_header><story_text>雨落在旧站台上。她没有回头。</story_text><reply_choices>1. 追上去</reply_choices>';
        const blocks = extractExtrasStoryBlocks(content);
        expect(blocks).toHaveLength(1);
        expect(blocks[0]).toContain('雨落在旧站台上。她没有回头。');
        expect(blocks[0]).not.toContain('追上去');
    });

    it('同一句生成稳定 ID', () => {
        expect(makeExtrasNoteId('s1', 2, 0, 3, 8)).toBe('s1:2:0:3:8');
    });

    it('多句区间记录覆盖区间内每句，不覆盖相邻句', () => {
        const block = '第一句。第二句。第三句。';
        const rangeNote: StoryExtrasLineNote = {
            id: 'range',
            sectionId: 2,
            blockIndex: 0,
            start: 0,
            end: 8,
            quote: '第一句。第二句。',
            context: block,
            thread: [],
            createdAt: 1,
            updatedAt: 1,
        };
        const notes = [rangeNote];
        expect(findExtrasNoteInRange(block, notes, 2, 0, 0, 4)?.id).toBe('range');
        expect(findExtrasNoteInRange(block, notes, 2, 0, 4, 8)?.id).toBe('range');
        expect(findExtrasNoteInRange(block, notes, 2, 0, 8, 12)).toBeUndefined();
        expect(findExtrasNoteInRange(block, notes, 3, 0, 0, 4)).toBeUndefined();
        expect(findExtrasNoteInRange(block, notes, 2, 1, 0, 4)).toBeUndefined();
    });
});

describe('番外共读提示词', () => {
    const entry = { title: '车站来信', premise: '雨天的站台' };
    const history: StoryExtrasThreadMessage[] = Array.from({ length: 8 }, (_, index) => ({
        id: `h${index}`,
        role: index % 2 === 0 ? 'companion' : 'reader',
        text: `消息${index}`,
        createdAt: index,
    }));

    it('单句提示词按真实/架空给出不同规则，并只带最近 6 条历史与最新回复', () => {
        const real = buildExtrasLineMessages({
            entry,
            actorName: '阿澈',
            identityName: '小满',
            reality: 'real',
            sectionNumber: 2,
            sectionCount: 4,
        }, {
            note: { quote: '她把书递给他。', context: '雨停在窗外。她把书递给他。' },
            history,
            latestReaderText: '你当时在想什么？',
        });
        const realSystem = real[0].content;
        expect(realSystem).toContain('真实');
        expect(realSystem).toContain('不得编造');
        expect(realSystem).not.toContain('架空');
        const realUser = real[1].content;
        expect(realUser).toContain('【划线原文】\n她把书递给他。');
        expect(realUser).toContain('【所在段落】\n雨停在窗外。她把书递给他。');
        expect(realUser).toContain('【读者这次的话】\n你当时在想什么？');
        expect(realUser).toContain('消息7');
        expect(realUser).not.toContain('消息1');
        expect(realUser).toContain('第 2 节 / 共 4 节');

        const fiction = buildExtrasLineMessages({
            entry,
            actorName: '阿澈',
            identityName: '小满',
            reality: 'fiction',
            sectionNumber: 1,
            sectionCount: 4,
        }, { note: { quote: '她把书递给他。', context: '雨停在窗外。她把书递给他。' }, history: [] });
        expect(fiction[0].content).toContain('架空');
        expect(fiction[0].content).not.toContain('真实经历过的共同记忆');
        expect(fiction[1].content).toContain('没有附言');
    });

    it('整篇评论提示词带全篇正文与标签', () => {
        const messages = buildExtrasReviewMessages({
            entry,
            actorName: '阿澈',
            identityName: '小满',
            reality: 'fiction',
            sections: [{ number: 1, text: '雨落在旧站台上。' }, { number: 2, text: '她把书递给他。' }],
        });
        expect(messages[0].content).toContain('整篇评论');
        expect(messages[0].content).toContain('架空');
        expect(messages[1].content).toContain('第 1 节\n雨落在旧站台上。');
        expect(messages[1].content).toContain('第 2 节\n她把书递给他。');
        expect(messages[1].content).toContain('共 2 节');
    });

    it('清理模型回复里的 Markdown 强调符号', () => {
        expect(cleanExtrasReply('**这句**写得很好__。__')).toBe('这句写得很好。');
    });
});
