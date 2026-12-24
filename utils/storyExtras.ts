import type { Message, StoryTheaterEntry } from '../types';

export interface StoryExtrasSection {
    id: number;
    message: Message;
    userMessage?: Message;
}

export const isStoryInExtras = (entry: Pick<StoryTheaterEntry, 'completedAt'>): boolean => (
    typeof entry.completedAt === 'number' && Number.isFinite(entry.completedAt) && entry.completedAt > 0
);

/** 只有完整回复收尾的剧情才能完结，避免把尚未回复的推进藏进只读番外。 */
export const canCompleteStoryTheater = (messages: Message[]): boolean => (
    messages.some(message => message.role === 'assistant') && messages[messages.length - 1]?.role === 'assistant'
);

/** 每条正文一节，仅把紧邻其前的用户推进归入同一节；已归档原文也按原顺序保留。 */
export const buildStoryExtrasSections = (messages: Message[]): StoryExtrasSection[] => {
    const ordered = [...messages].sort((a, b) => a.id - b.id);
    const sections: StoryExtrasSection[] = [];
    ordered.forEach((message, index) => {
        if (message.role !== 'assistant') return;
        const previous = ordered[index - 1];
        sections.push({
            id: message.id,
            message,
            userMessage: previous?.role === 'user' ? previous : undefined,
        });
    });
    return sections;
};
