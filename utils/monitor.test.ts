import { afterEach, describe, expect, it, vi } from 'vitest';
import type { APIConfig, CharacterProfile, DailySchedule, MonitorRoom, MonitorSettings, UserProfile } from '../types';
import { setVoicePromptOverrides } from './ttsProvider';
import {
    buildEmptyImagePrompt,
    buildEmptyRoomMessages,
    buildMonitorCaptureMessages,
    buildMonitorTalkMessages,
    describeMonitorDaylight,
    formatMonitorCamLabel,
    buildMonitorSharePayload,
    findLastRoomScene,
    getMonitorEmptyPeriod,
    getMonitorSlotWindowAt,
    hasMonitorEmptyImage,
    isMonitorRecordInSlotWindow,
    isMonitorTheaterFresh,
    normalizeMonitorSettings,
    parseMonitorCaptureReply,
    parseMonitorVoiceReply,
    resolveMonitorEmptyImage,
    resolvePresenceForRooms,
    resolveTargetRoom,
    roomMatchesSlot,
} from './monitor';
import { getRawMonitorApiSlot, resolveMonitorAppApi, setMonitorApi } from './monitorApi';

const globalApi: APIConfig = { baseUrl: 'https://global.example/v1', apiKey: 'global-key', model: 'global-model' };
const charWithApi = { dialogueApi: { baseUrl: 'https://char.example/v1', apiKey: 'char-key', model: 'char-model' } };

const shanghaiChar = {
    id: 'char-1',
    name: '小夏',
    customTimezoneEnabled: true,
    customTimezone: 'Asia/Shanghai',
} as CharacterProfile;

const room = (id: string, name: string, keywords: string[], patch: Partial<MonitorRoom> = {}): MonitorRoom => ({
    id,
    locationId: 'loc-home',
    name,
    keywords,
    order: 0,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
});

const settings: MonitorSettings = {
    id: 'main',
    defaultRoomId: 'bedroom',
    referenceLimit: 'auto',
};

function stubStorage(initial: Record<string, string> = {}) {
    const values = new Map<string, string>(Object.entries(initial));
    const dispatchEvent = vi.fn();
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
    });
    vi.stubGlobal('window', { dispatchEvent });
    vi.stubGlobal('CustomEvent', class { constructor(public type: string) {} });
    return { values, dispatchEvent };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('监控出镜判定', () => {
    const rooms = [
        room('living', '客厅', ['客厅', '沙发'], { order: 0 }),
        room('bedroom', '卧室', ['卧室', '床'], { order: 1 }),
        room('kitchen', '厨房', ['厨房'], { order: 2 }),
    ];

    it('房间名或关键词命中日程地点 / 活动 / 描述', () => {
        expect(roomMatchesSlot(rooms[2], { activity: '做早餐', location: '厨房', description: '煎蛋' } as any)).toBe(true);
        expect(roomMatchesSlot(rooms[0], { activity: '做早餐', location: '厨房', description: '煎蛋' } as any)).toBe(false);
        expect(roomMatchesSlot(rooms[1], { activity: '发呆', description: '躺在床上' } as any)).toBe(true);
    });

    it('日程命中时只有匹配的房间出镜；没有日程时落到默认房间', () => {
        const schedule: DailySchedule = {
            id: 'char-1_2026-01-01',
            charId: 'char-1',
            date: '2026-01-01',
            generatedAt: 1,
            slots: [
                { startTime: '08:00', activity: '做早餐', location: '厨房', description: '煎蛋' },
                { startTime: '12:00', activity: '午睡', location: '卧室', description: '床上' },
            ],
        };
        const morning = new Date('2026-01-01T01:00:00Z'); // 上海 09:00
        const map = resolvePresenceForRooms(rooms, schedule, shanghaiChar, settings, morning);
        expect(map.kitchen.presence).toBe('char');
        expect(map.kitchen.source).toBe('schedule');
        expect(map.living.presence).toBe('empty');
        expect(map.bedroom.presence).toBe('empty');

        const noSchedule = resolvePresenceForRooms(rooms, null, shanghaiChar, settings, morning);
        expect(noSchedule.bedroom.presence).toBe('char');
        expect(noSchedule.bedroom.source).toBe('default');
        expect(noSchedule.living.presence).toBe('empty');
    });

    it('没有日程或日程没匹配到房间时落到默认房间；默认房间不存在时落到第一个房间', () => {
        const schedule: DailySchedule = {
            id: 'char-1_2026-01-01',
            charId: 'char-1',
            date: '2026-01-01',
            generatedAt: 1,
            slots: [{ startTime: '08:00', activity: '发呆', location: '阳台', description: '晒太阳' }],
        };
        const morning = new Date('2026-01-01T01:00:00Z');
        const unmatched = resolveTargetRoom(rooms, schedule, shanghaiChar, settings, morning);
        expect(unmatched).toMatchObject({ source: 'default' });
        expect(unmatched?.room.id).toBe('bedroom');

        const fallback = resolveTargetRoom(rooms, null, shanghaiChar, { ...settings, defaultRoomId: undefined }, morning);
        expect(fallback).toMatchObject({ source: 'fallback' });
        expect(fallback?.room.id).toBe('living');

        const map = resolvePresenceForRooms(rooms, schedule, shanghaiChar, settings, morning);
        expect(map.bedroom).toMatchObject({ presence: 'char', source: 'default' });
        expect(map.living.presence).toBe('empty');
        expect(map.kitchen.presence).toBe('empty');
    });

    it('设置归一化只接受合法参考图上限', () => {
        expect(normalizeMonitorSettings(null).referenceLimit).toBe('auto');
        expect(normalizeMonitorSettings({ referenceLimit: 2 }).referenceLimit).toBe(2);
        expect(normalizeMonitorSettings({ referenceLimit: 5 as any }).referenceLimit).toBe('auto');
    });
});

describe('监控文本解析', () => {
    it('解析抓拍回复的画面与摘要', () => {
        const parsed = parseMonitorCaptureReply('画面：小夏坐在厨房岛台边，手里拿着锅铲，晨光从窗户照进来。\n摘要：小夏在做早餐。');
        expect(parsed.scene).toContain('厨房岛台');
        expect(parsed.summary).toBe('小夏在做早餐。');
    });

    it('解析抓拍回复缺摘要时用画面兜底', () => {
        const parsed = parseMonitorCaptureReply('小夏站在客厅窗边看手机。');
        expect(parsed.scene).toBe('小夏站在客厅窗边看手机。');
        expect(parsed.summary.length).toBeGreaterThan(0);
    });

    it('解析对讲语音标签、字幕与情绪', () => {
        const parsed = parseMonitorVoiceReply('<语音 emotion="happy">Hello there!</语音><字幕>你好呀！</字幕>');
        expect(parsed).toMatchObject({ speechText: 'Hello there!', displayText: '你好呀！', emotion: 'happy' });
    });

    it('对讲回复没有语音标签时抛错', () => {
        expect(() => parseMonitorVoiceReply('好的')).toThrow();
    });

    it('对讲提示词带上语音配置里的自定义提示词与最近对讲记录', () => {
        setVoicePromptOverrides({ minimax: '自定义语音表演提示词：句尾带轻笑' });
        try {
            const messages = buildMonitorTalkMessages({
                char: shanghaiChar,
                userProfile: { id: 'user', name: '阿青', bio: '' } as unknown as UserProfile,
                room: room('living', '客厅', ['客厅']),
                presence: 'char',
                schedule: null,
                recentMessages: [],
                apiConfig: { ttsProvider: 'minimax' },
                userText: '你在干嘛',
                talkHistory: [
                    { userText: '刚才在做什么', reply: '我在看书呀' },
                ],
            });
            expect(messages[0].content).toContain('自定义语音表演提示词：句尾带轻笑');
            expect(messages[1].content).toContain('刚才在做什么');
            expect(messages[1].content).toContain('我在看书呀');
            expect(messages[1].content).toContain('你在干嘛');
        } finally {
            setVoicePromptOverrides(null);
        }
    });
});

describe('监控提示词与分享', () => {
    const userProfile = { id: 'user', name: '阿青', bio: '喜欢摄影', imageGenReference: 'blobref:user' } as unknown as UserProfile;

    it('抓拍提示词包含人设、日程、窥视小剧场、最近聊天、上次画面和机位', () => {
        const schedule: DailySchedule = {
            id: 'char-1_2026-01-01',
            charId: 'char-1',
            date: '2026-01-01',
            generatedAt: 1,
            slots: [
                { startTime: '08:00', activity: '做早餐', location: '厨房', description: '煎蛋' },
                { startTime: '09:00', activity: '看书', location: '客厅', description: '沙发上看书', theater: { generatedAt: 1, anchorTime: '09:50', anchorMinute: 50, lines: [{ text: '她翻了一页书' }] } },
            ],
        };
        const messages = buildMonitorCaptureMessages({
            char: { ...shanghaiChar, description: '温柔的插画师', systemPrompt: '慢热但很细腻', worldview: '现代都市' },
            userProfile,
            room: { ...room('living', '客厅', ['客厅']), installDescription: '墙角高处俯拍沙发', camLabel: 'CAM-01' },
            location: { id: 'loc-home', name: '家', order: 0, createdAt: 1 },
            presence: 'both',
            schedule,
            recentMessages: [{ id: 1, charId: 'char-1', role: 'user', type: 'text', content: '晚上吃什么', timestamp: 1 }],
            lastScene: '上次她蜷在沙发里',
            base: new Date('2026-01-01T02:00:00Z'),
        });
        const userText = messages[1].content;
        expect(userText).toContain('小夏');
        expect(userText).toContain('阿青');
        expect(userText).toContain('刚刚窥视到的此刻片段');
        expect(userText).toContain('她翻了一页书');
        expect(userText).toContain('晚上吃什么');
        expect(userText).toContain('上次她蜷在沙发里');
        expect(userText).toContain('墙角高处俯拍沙发');
        expect(userText).toContain('小夏 和 阿青 都在画面里');
        expect(messages[0].content).toContain('固定监控摄像头机位');
        expect(messages[0].content).toContain('不要电影感特写');
        expect(userText).toContain('安装位置与视角');
        expect(userText).toContain('光线与天色要求');
    });

    it('按角色当地时间为抓拍限定白天/夜晚光线，并自动生成 CAM 编号', () => {
        const night = new Date('2026-01-01T15:30:00Z'); // 上海 23:30
        const nightInfo = describeMonitorDaylight(shanghaiChar, night);
        expect(nightInfo.label).toBe('深夜');
        expect(nightInfo.guidance).toContain('窗外漆黑');
        const dayInfo = describeMonitorDaylight(shanghaiChar, new Date('2026-01-01T02:00:00Z')); // 上海 10:00
        expect(dayInfo.label).toBe('上午');
        expect(dayInfo.guidance).toContain('自然日光');

        const messages = buildMonitorCaptureMessages({
            char: shanghaiChar,
            userProfile,
            room: room('living', '客厅', ['客厅']),
            presence: 'char',
            schedule: null,
            recentMessages: [],
            base: night,
        });
        expect(messages[0].content).toContain('不要出现时间错乱');
        expect(messages[1].content).toContain('深夜');
        expect(messages[1].content).toContain('不要出现与当前时间不符的白天或夜晚光线');

        expect(formatMonitorCamLabel(0)).toBe('CAM-01');
        expect(formatMonitorCamLabel(2)).toBe('CAM-03');
    });

    it('空房画面会读取角色人设，并要求按经济状况决定面积与装潢', () => {
        const messages = buildEmptyRoomMessages({
            room: { ...room('living', '客厅', ['客厅']), installDescription: '墙角高处俯拍沙发' },
            location: { id: 'loc-home', name: '家', order: 0, createdAt: 1 },
            char: {
                ...shanghaiChar,
                name: '顾总',
                description: '身价过亿的集团继承人',
                systemPrompt: '住豪宅，讲究生活品质',
                worldview: '现代都市',
            } as CharacterProfile,
        });
        expect(messages[0].content).toContain('房间面积');
        expect(messages[0].content).toContain('装修档次');
        expect(messages[0].content).toContain('经济状况');
        expect(messages[0].content).toContain('固定布景');
        const userText = messages[1].content;
        expect(userText).toContain('顾总');
        expect(userText).toContain('身价过亿的集团继承人');
        expect(userText).toContain('住豪宅，讲究生活品质');
        expect(userText).toContain('现代都市');
        expect(userText).toContain('不要画出人物');
        // 固定布景不注入当前时间或光线时段，光线交给后续昼夜生图分别指定。
        expect(userText).not.toContain('此刻时间');
        expect(userText).not.toContain('窗外');
        expect(messages[0].content).not.toContain('当前时间');
    });

    it('空房图按角色当地昼夜分界切换，缺图时依次回退旧单图和另一张', () => {
        const shanghaiAt = (hour: number, minute = 0) =>
            new Date(Date.UTC(2026, 0, 1, hour - 8, minute));
        expect(getMonitorEmptyPeriod(shanghaiChar, shanghaiAt(5, 59))).toBe('night');
        expect(getMonitorEmptyPeriod(shanghaiChar, shanghaiAt(6, 0))).toBe('day');
        expect(getMonitorEmptyPeriod(shanghaiChar, shanghaiAt(17, 59))).toBe('day');
        expect(getMonitorEmptyPeriod(shanghaiChar, shanghaiAt(18, 0))).toBe('night');

        const both = { emptyImageDay: 'day-token', emptyImageNight: 'night-token' };
        expect(resolveMonitorEmptyImage(both, 'day')).toBe('day-token');
        expect(resolveMonitorEmptyImage(both, 'night')).toBe('night-token');

        const legacy = { emptyImage: 'legacy-token' };
        expect(resolveMonitorEmptyImage(legacy, 'day')).toBe('legacy-token');
        expect(resolveMonitorEmptyImage(legacy, 'night')).toBe('legacy-token');
        expect(hasMonitorEmptyImage(legacy)).toBe(true);

        expect(resolveMonitorEmptyImage({ emptyImageDay: 'day-token' }, 'night')).toBe('day-token');
        expect(resolveMonitorEmptyImage({ emptyImageNight: 'night-token' }, 'day')).toBe('night-token');
        expect(hasMonitorEmptyImage({})).toBe(false);
    });

    it('昼夜空房生图提示词分别限定光线，参考图要求保持布局家具机位一致', () => {
        const day = buildEmptyImagePrompt('客厅有灰色布艺沙发和落地窗', 'day');
        expect(day).toContain('客厅有灰色布艺沙发和落地窗');
        expect(day).toContain('白天');
        expect(day).toContain('自然日光');

        const night = buildEmptyImagePrompt('客厅有灰色布艺沙发和落地窗', 'night');
        expect(night).toContain('夜晚');
        expect(night).toContain('暖色灯光');

        const nightFromDay = buildEmptyImagePrompt('', 'night', 'day');
        expect(nightFromDay).toContain('参考图是同一间房间的白天画面');
        expect(nightFromDay).toContain('严格保持参考图中的房间布局、面积、家具、陈设、材质、物品摆放、窗户位置、监控机位和镜头视角完全一致');
        expect(nightFromDay).toContain('只改变光线、明暗、窗外天色和室内灯光');
        expect(nightFromDay).toContain('夜晚');
    });

    it('重拍提示词会把额外要求带进画面描述，且固定为单张抓拍', () => {
        const messages = buildMonitorCaptureMessages({
            char: { ...shanghaiChar, description: '温柔的插画师' },
            userProfile,
            room: { ...room('living', '客厅', ['客厅']), installDescription: '墙角高处俯拍沙发' },
            location: { id: 'loc-home', name: '家', order: 0, createdAt: 1 },
            presence: 'char',
            schedule: null,
            recentMessages: [],
            extraRequirement: '坐在沙发上玩手机',
        });
        expect(messages[0].content).toContain('监控摄像头抓拍');
        expect(messages[0].content).not.toContain('连拍');
        expect(messages[1].content).toContain('坐在沙发上玩手机');
        expect(messages[1].content).toContain('请写这一幕监控抓拍');
    });

    it('分享到聊天的 metadata 带上房间、类型、画面与 exposed', () => {
        const payload = buildMonitorSharePayload({
            id: 'r1',
            charId: 'char-1',
            roomId: 'living',
            roomName: '客厅',
            locationId: 'loc-home',
            locationName: '家',
            kind: 'shot',
            capturedAt: 1000,
            dateKey: '2026-01-01',
            imageRef: 'blobref:shot',
            scene: '画面描述',
            text: '摘要',
        }, true);
        expect(payload.content).toBe('家 · 客厅 · 抓拍');
        expect(payload.metadata).toMatchObject({
            roomName: '客厅',
            locationName: '家',
            kind: 'shot',
            capturedAt: 1000,
            blobRefs: ['blobref:shot'],
            text: '摘要',
            exposed: true,
        });
    });

    it('过期窥视不注入监控，只注入 30 分钟内锚定的此刻片段', () => {
        const base = new Date('2026-01-01T02:00:00Z'); // 上海 10:00
        const scheduleWith = (theater: any, date = '2026-01-01'): DailySchedule => ({
            id: 'char-1_2026-01-01',
            charId: 'char-1',
            date,
            generatedAt: 1,
            slots: [
                { startTime: '08:00', activity: '做早餐', location: '厨房' },
                { startTime: '09:00', activity: '看书', location: '客厅', description: '沙发上看书', theater },
            ],
        });
        const slot = scheduleWith(undefined).slots[1];
        const fresh = { generatedAt: 1, anchorTime: '09:45', anchorMinute: 45, lines: [{ text: '此刻她正翻书' }] };
        const expired = { generatedAt: 1, anchorTime: '09:00', anchorMinute: 0, lines: [{ text: '开场她刚坐下' }] };
        const legacy = { generatedAt: 1, lines: [{ text: '旧缓存片段' }] };

        expect(isMonitorTheaterFresh(fresh, slot, scheduleWith(fresh), shanghaiChar, base)).toBe(true);
        expect(isMonitorTheaterFresh(expired, slot, scheduleWith(expired), shanghaiChar, base)).toBe(false);
        expect(isMonitorTheaterFresh(legacy, slot, scheduleWith(legacy), shanghaiChar, base)).toBe(false);
        expect(isMonitorTheaterFresh(fresh, slot, scheduleWith(fresh, '2025-12-31'), shanghaiChar, base)).toBe(false);

        const expiredMessages = buildMonitorCaptureMessages({
            char: shanghaiChar,
            userProfile,
            room: room('living', '客厅', ['客厅']),
            presence: 'char',
            schedule: scheduleWith(expired),
            recentMessages: [],
            base,
        });
        expect(expiredMessages[1].content).not.toContain('开场她刚坐下');
        expect(expiredMessages[1].content).not.toContain('窥视小剧场');
        expect(expiredMessages[1].content).not.toContain('刚刚窥视到的此刻片段');
    });

    it('找到该房间最近一次抓拍的画面描述', () => {
        const records = [
            { id: 'a', roomId: 'living', kind: 'shot' as const, scene: '旧的', capturedAt: 1 },
            { id: 'b', roomId: 'living', kind: 'shot' as const, scene: '新的', capturedAt: 5 },
            { id: 'c', roomId: 'bedroom', kind: 'shot' as const, scene: '别处', capturedAt: 9 },
        ] as any;
        expect(findLastRoomScene(records, 'living')).toBe('新的');
    });

    it('监控按时段切分实时窗口，跨过时段后旧画面与对讲不再属于当前窗口', () => {
        const shanghaiAt = (hour: number, minute = 0) => new Date(Date.UTC(2026, 0, 1, hour - 8, minute));
        const slots = [
            { startTime: '08:00', activity: '早餐' },
            { startTime: '12:00', activity: '午饭' },
            { startTime: '20:00', activity: '休息' },
        ];
        const morning = getMonitorSlotWindowAt(slots, shanghaiChar, shanghaiAt(9, 30).getTime());
        expect(morning.key).toBe('2026-01-01|08:00');
        expect(morning.startAt).toBe(shanghaiAt(8, 0).getTime());
        expect(morning.endAt).toBe(shanghaiAt(12, 0).getTime());

        const preSlot = getMonitorSlotWindowAt(slots, shanghaiChar, shanghaiAt(7, 30).getTime());
        expect(preSlot.key).toBe('2026-01-01|pre');
        expect(preSlot.startAt).toBe(shanghaiAt(0, 0).getTime());
        expect(preSlot.endAt).toBe(shanghaiAt(8, 0).getTime());

        const evening = getMonitorSlotWindowAt(slots, shanghaiChar, shanghaiAt(23, 30).getTime());
        expect(evening.key).toBe('2026-01-01|20:00');
        expect(evening.endAt).toBe(new Date(Date.UTC(2026, 0, 1, 16, 0)).getTime());

        const oldShot = { capturedAt: shanghaiAt(9, 30).getTime() };
        const newShot = { capturedAt: shanghaiAt(12, 10).getTime() };
        expect(isMonitorRecordInSlotWindow(oldShot, morning)).toBe(true);
        expect(isMonitorRecordInSlotWindow(newShot, morning)).toBe(false);
    });
});

describe('监控独立 API', () => {
    it('未设置时跟随角色独立 API，再退到全局主对话 API', () => {
        stubStorage();
        expect(getRawMonitorApiSlot()).toBeNull();
        expect(resolveMonitorAppApi(globalApi, charWithApi).model).toBe('char-model');
        expect(resolveMonitorAppApi(globalApi).model).toBe('global-model');
    });

    it('保存独立配置后优先使用它，切回跟随会清空槽位', () => {
        const { dispatchEvent } = stubStorage();
        setMonitorApi({ baseUrl: ' https://monitor.example/v1/ ', apiKey: ' monitor-key ', model: ' monitor-model ' });
        expect(getRawMonitorApiSlot()).toMatchObject({ baseUrl: 'https://monitor.example/v1', apiKey: 'monitor-key', model: 'monitor-model' });
        expect(resolveMonitorAppApi(globalApi, charWithApi)).toMatchObject({
            baseUrl: 'https://monitor.example/v1',
            apiKey: 'monitor-key',
            model: 'monitor-model',
        });
        expect(dispatchEvent).toHaveBeenCalled();

        setMonitorApi(null);
        expect(getRawMonitorApiSlot()).toBeNull();
        expect(resolveMonitorAppApi(globalApi, charWithApi).model).toBe('char-model');
    });
});
