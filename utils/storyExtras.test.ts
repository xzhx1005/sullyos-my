import { describe, expect, it } from 'vitest';
import type { Message, StoryTheaterEntry } from '../types';
import { buildStoryExtrasSections, canCompleteStoryTheater, isStoryInExtras } from './storyExtras';

const row = (id: number, role: Message['role'], content = `内容 ${id}`, metadata?: any): Message => ({
    id,
    charId: 'story-theater:test',
    role,
    type: 'text',
    content,
    timestamp: id,
    metadata: { source: 'story_theater', ...metadata },
});

describe('番外完结标记', () => {
    it('旧剧情与无效时间仍留在剧情列表，有效完结时间进入番外', () => {
        expect(isStoryInExtras({} as StoryTheaterEntry)).toBe(false);
        expect(isStoryInExtras({ completedAt: 0 } as StoryTheaterEntry)).toBe(false);
        expect(isStoryInExtras({ completedAt: Number.NaN } as StoryTheaterEntry)).toBe(false);
        expect(isStoryInExtras({ completedAt: 123 } as StoryTheaterEntry)).toBe(true);
    });

    it('只允许至少有一条正文且最后一条为正文时完结', () => {
        expect(canCompleteStoryTheater([])).toBe(false);
        expect(canCompleteStoryTheater([row(1, 'user')])).toBe(false);
        expect(canCompleteStoryTheater([row(1, 'assistant')])).toBe(true);
        expect(canCompleteStoryTheater([row(1, 'assistant'), row(2, 'user')])).toBe(false);
    });
});

describe('番外逐节阅读', () => {
    it('按正文分节，只吸收紧邻推进，并保留事件盒中的归档原文', () => {
        const sections = buildStoryExtrasSections([
            row(6, 'assistant', '连续正文'),
            row(2, 'assistant', '归档正文', { theaterArchived: true }),
            row(1, 'user', '归档推进', { theaterArchived: true }),
            row(5, 'assistant', '第二节'),
            row(4, 'system'),
            row(3, 'user', '不会跨系统消息归入下一节'),
        ]);

        expect(sections.map(section => section.id)).toEqual([2, 5, 6]);
        expect(sections[0].userMessage?.content).toBe('归档推进');
        expect(sections[0].message.metadata.theaterArchived).toBe(true);
        expect(sections[1].userMessage).toBeUndefined();
        expect(sections[2].userMessage).toBeUndefined();
    });
});
