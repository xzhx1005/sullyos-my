import { describe, expect, it } from 'vitest';
import type { CharacterProfile, ScheduleSlot, UserProfile } from '../types';
import { buildTheaterPrompt, resolveTheaterTimeAnchor } from './theaterGenerator';

const char = {
    id: 'char-1',
    name: '小夏',
    customTimezoneEnabled: true,
    customTimezone: 'Asia/Shanghai',
} as CharacterProfile;

const user = { id: 'user', name: '阿青' } as unknown as UserProfile;

const slot: ScheduleSlot = {
    startTime: '08:00',
    activity: '看书',
    location: '客厅',
    description: '窝在沙发上看小说',
};

describe('窥视时间锚点', () => {
    it('按角色当地当前时间锚定，而不是时段开始时间', () => {
        const base = new Date('2026-01-01T03:05:00Z'); // 上海 11:05
        const anchor = resolveTheaterTimeAnchor(char, slot, base);
        expect(anchor.time).toBe('11:05');
        expect(anchor.minute).toBe(185);
        expect(anchor.daylight).toContain('上午');

        const prompt = buildTheaterPrompt('', char, user, slot, '', '电影感', anchor);
        expect(prompt).toContain('角色当地现在是 11:05');
        expect(prompt).toContain('已经进行了 3 小时 5 分钟');
        expect(prompt).toContain('这段戏演的是「现在（11:05）」正在进行的 2～3 分钟');
        expect(prompt).toContain('不要写刚进门、刚起床、刚开始、晨光初现');
        expect(prompt).not.toContain('**时间点**：08:00');
    });

    it('时段刚开始时可以承接开场状态，夜晚光线按当前时间给出', () => {
        const base = new Date('2026-01-01T14:10:00Z'); // 上海 22:10
        const nightSlot: ScheduleSlot = { startTime: '22:00', activity: '泡澡' };
        const anchor = resolveTheaterTimeAnchor(char, nightSlot, base);
        expect(anchor.time).toBe('22:10');
        expect(anchor.minute).toBe(10);
        expect(anchor.daylight).toContain('晚上');
        expect(anchor.daylight).toContain('窗外漆黑');

        const prompt = buildTheaterPrompt('', char, user, nightSlot, '', '电影感', anchor);
        expect(prompt).toContain('可以自然承接开场的状态');
        expect(prompt).toContain('光线与环境必须符合当前时刻（晚上，窗外漆黑或夜景，室内靠灯光）');
    });
});
