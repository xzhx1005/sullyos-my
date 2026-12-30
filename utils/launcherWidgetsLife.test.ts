// @vitest-environment jsdom
/**
 * 生活类桌面组件：纯计算、相册按小时只读一张的读法、每个尺寸的静态预览、私人数据只在文本节点里。
 */
import 'fake-indexeddb/auto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DiaryEntry, GalleryImage, RoomNote, Task } from '../types';
import {
    PREVIEW_GALLERY_REVIEW,
    hourlyPickIndex,
    latestDiary,
    latestRoomNote,
    pickHotNewsRows,
    roomDayKey,
    taskDateText,
    todayTasks,
    updatedAgoText,
} from './launcherWidgetData/life';

const state = vi.hoisted(() => ({ db: null as IDBDatabase | null }));

vi.mock('./db', async importOriginal => ({
    ...(await importOriginal<typeof import('./db')>()),
    openDB: async () => state.db,
}));

vi.mock('../context/OSContext', () => ({
    isPaperWallpaper: () => false,
    useOS: () => ({
        theme: {}, characters: [{ id: 'c1', name: '小明', avatar: '', description: '' }], activeCharacterId: null,
        unreadMessages: {}, lastMsgTimestamp: 0, isDataLoaded: true, virtualTime: { hours: 9, minutes: 0, day: 'Mon' },
        userProfile: { name: '小明' }, openApp: () => {}, setActiveCharacterId: () => {},
    }),
}));

// ---- 纯计算 ----

describe('latestDiary', () => {
    const diary = (id: string, date: string, timestamp: number, text: string, replied = false): DiaryEntry => ({
        id, charId: 'c1', date, timestamp, isArchived: false,
        userPage: { text, paperStyle: 'grid', stickers: [] },
        ...(replied ? { charPage: { text: '回信', paperStyle: 'grid', stickers: [] } } : {}),
    });
    it('按日期取最新，同一天取后写的；正文只留第一段', () => {
        const result = latestDiary([
            diary('a', '2026-11-30', 9, '旧的'),
            diary('b', '2026-12-01', 1, '早上写的'),
            diary('c', '2026-12-01', 2, '\n\n  第一段  \n第二段', true),
        ]);
        expect(result).toEqual({ date: '2026-12-01', opening: '第一段', replied: true });
    });
    it('一篇都没有返回 null', () => {
        expect(latestDiary([])).toBeNull();
    });
});

describe('todayTasks', () => {
    const task = (id: string, deadline: string | undefined, createdAt: number, isCompleted = false): Task =>
        ({ id, title: id, supervisorId: '', tone: 'gentle', deadline, isCompleted, createdAt });
    it('只留日期覆盖今天的个人待办：已完成的也列出，过期未完成的、未来才开始的、没日期的、角色约定的不列', () => {
        const rows = todayTasks([
            {...task('contract', undefined, 1),supervisorId:'c1'},
            task('future', '2026-12-05', 1),
            task('doneToday', '2026-12-01', 3, true),
            task('past', '2026-11-20T10:00', 1),
            task('pastDone', '2026-11-20', 1, true),
            task('bad', 'abc', 3),
            task('today', '2026-12-01', 1),
            task('noDate', undefined, 1),
            { ...task('range', '2026-12-03', 2), startDate: '2026-11-28' },
            { ...task('rangeDone', '2026-12-02', 5, true), startDate: '2026-11-30' },
            { ...task('futureRange', '2026-12-06', 2), startDate: '2026-12-04' },
            { ...task('startOnly', undefined, 2), startDate: '2026-12-01' },
            { ...task('startPastNoDeadline', undefined, 2), startDate: '2026-11-30' },
        ], '2026-12-01');
        expect(rows.map(row => row.id)).toEqual(['today', 'doneToday', 'rangeDone', 'range', 'startOnly']);
        expect(rows.map(row => row.done)).toEqual([false, true, true, false, false]);
        expect(rows[3].date).toBe('2026-12-03');
        expect(rows[4].date).toBe('');
    });
    it('同一天按创建时间', () => {
        const rows = todayTasks([
            task('sameDayNew', '2026-12-01', 9),
            task('sameDayOld', '2026-12-01', 2),
        ], '2026-12-01');
        expect(rows.map(row => row.id)).toEqual(['sameDayOld', 'sameDayNew']);
    });
    it('日期短写：今天、明天，其余 M/D', () => {
        expect(taskDateText('2026-12-01', '2026-12-01')).toBe('今天');
        expect(taskDateText('2026-12-02', '2026-12-01')).toBe('明天');
        expect(taskDateText('2027-01-05', '2026-12-01')).toBe('1/5');
        expect(taskDateText('', '2026-12-01')).toBe('');
    });
});

describe('热点榜', () => {
    it('跳过空标题，取前 count 条，前三条带「热」', () => {
        const rows = pickHotNewsRows([
            { title: ' 一 ', source: '微博' }, { title: '' }, { title: '二' }, { title: '三', source: '知乎' }, { title: '四' }, { title: '五' },
        ], 4);
        expect(rows).toEqual([
            { title: '一', source: '微博', hot: true },
            { title: '二', source: '', hot: true },
            { title: '三', source: '知乎', hot: true },
            { title: '四', source: '', hot: false },
        ]);
    });
    it('多久前更新', () => {
        const now = 10 * 86_400_000;
        expect(updatedAgoText(now - 30_000, now)).toBe('刚刚更新');
        expect(updatedAgoText(now - 5 * 60_000, now)).toBe('5 分钟前更新');
        expect(updatedAgoText(now - 3 * 3_600_000 - 1, now)).toBe('3 小时前更新');
        expect(updatedAgoText(now - 2 * 86_400_000, now)).toBe('2 天前更新');
        expect(updatedAgoText(now + 60_000, now)).toBe('刚刚更新');
    });
});

describe('小屋', () => {
    it('小屋的一天按角色时区、凌晨 6 点分界', () => {
        expect(roomDayKey(null, new Date(2026, 11, 2, 5, 30))).toBe('2026-12-01');
        expect(roomDayKey(null, new Date(2026, 11, 2, 6, 0))).toBe('2026-12-02');
        const tokyo = { customTimezoneEnabled: true, customTimezone: 'Asia/Tokyo' };
        // 东京 12-02 05:00 和 06:30
        expect(roomDayKey(tokyo, new Date(Date.UTC(2026, 11, 1, 20, 0)))).toBe('2026-12-01');
        expect(roomDayKey(tokyo, new Date(Date.UTC(2026, 11, 1, 21, 30)))).toBe('2026-12-02');
    });
    it('最新纸条按时间取，只留展示用的字段', () => {
        const note = (id: string, timestamp: number): RoomNote => ({ id, charId: 'c1', timestamp, content: id, type: 'lyric', relatedMessageId: 1 });
        expect(latestRoomNote([note('a', 1), note('b', 3), note('c', 2)])).toEqual({ content: 'b', type: 'lyric', timestamp: 3 });
        expect(latestRoomNote([])).toBeNull();
    });
});

describe('相册按小时挑图', () => {
    it('同一小时不变，下一小时换下一张，轮完一圈回来；没有照片是 -1', () => {
        const at = new Date(2026, 11, 1, 9, 5);
        const index = hourlyPickIndex(5, at);
        expect(hourlyPickIndex(5, new Date(2026, 11, 1, 9, 59))).toBe(index);
        expect(hourlyPickIndex(5, new Date(2026, 11, 1, 10, 0))).toBe((index + 1) % 5);
        expect(hourlyPickIndex(5, new Date(2026, 11, 1, 14, 0))).toBe(index);
        expect(hourlyPickIndex(0, at)).toBe(-1);
    });

    it('读法只按索引取主键，挑中的那条才整条读出来', async () => {
        state.db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('launcher-widgets-life-test', 1);
            request.onupgradeneeded = () => request.result.createObjectStore('gallery', { keyPath: 'id' }).createIndex('charId', 'charId');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
        const { getHourlyGalleryImage } = await import('./launcherWidgetReads/life');
        const at = new Date(2026, 11, 1, 9, 5);
        expect(await getHourlyGalleryImage('c1', at)).toBeNull();

        const images: GalleryImage[] = ['img-c', 'img-a', 'img-b'].map(id => ({ id, charId: 'c1', url: `data:${id}`, timestamp: 0 }));
        images.push({ id: 'img-0', charId: 'c2', url: 'data:other', timestamp: 0 });
        await new Promise<void>((resolve, reject) => {
            const transaction = state.db!.transaction('gallery', 'readwrite');
            for (const image of images) transaction.objectStore('gallery').put(image);
            transaction.oncomplete = () => resolve();
            transaction.onerror = () => reject(transaction.error);
        });
        const picked = await getHourlyGalleryImage('c1', at);
        expect(picked?.charId).toBe('c1');
        expect(picked?.id).toBe(['img-a', 'img-b', 'img-c'][hourlyPickIndex(3, at)]);
        state.db.close();
        state.db = null;
    });
});

// ---- 组件 ----

const WIDGETS = {
    journalLatest: ['JournalLatestWidget', ['2x1', '2x2']],
    taskList: ['TaskListWidget', ['2x2', '4x2']],
    charListening: ['CharListeningWidget', ['2x1', '2x2']],
    charGallery: ['CharGalleryWidget', ['2x2', '4x2', '4x4']],
} as const;
type Kind = keyof typeof WIDGETS;

const sizeOf = (text: string) => {
    const [w, h] = text.split('x').map(Number);
    return { w, h };
};
const loadWidget = async (kind: Kind) =>
    (await import(`../components/launcher/widgets/${WIDGETS[kind][0]}.tsx`)).default as React.FC<Record<string, unknown>>;
const render = (Widget: React.FC<Record<string, unknown>>, kind: string, size: string, staticPreview: boolean) =>
    renderToStaticMarkup(React.createElement(Widget, { id: `widget:${kind}#a1b2c`, size: sizeOf(size), config: {}, editing: false, staticPreview }));

describe('生活类组件的静态预览', () => {
    const expected: Record<Kind, string | ((size: string) => string)> = {
        journalLatest: '今天下了一整天的雨',
        taskList: '交读书笔记',
        charListening: '晴天',
        charGallery: size => size === '2x2' ? '小明' : PREVIEW_GALLERY_REVIEW,
    };
    it.each(Object.keys(WIDGETS) as Kind[])('%s 每个尺寸都同步渲染出示例内容', async kind => {
        const Widget = await loadWidget(kind);
        for (const size of WIDGETS[kind][1]) {
            const html = render(Widget, kind, size, true);
            const text = expected[kind];
            expect(html, `${kind} ${size}`).toContain(typeof text === 'function' ? text(size) : text);
            expect(html).toContain(`data-widget-kind="${kind}"`);
            expect(html).toMatch(/^<button[^>]*class="sully-widget-card/);
        }
    });
});

// 私人金额只放进文本节点：属性里出现这些数字就说明数据漏进了 SVG 属性或内联宽度
const POISON = {
    spent: 13579.24, budget: 18601.7, remaining: 5022.46,
    diary: '毒药日记POISONDIARY', task: '毒药待办POISONTASK',
    hot: '毒药热点POISONHOT', source: '毒药平台POISONSRC', song: '毒药歌POISONSONG', artist: '毒药歌手POISONART',
    vibe: '毒药心境POISONVIBE', review: '毒药点评POISONREVIEW',
} as const;
const FORBIDDEN_IN_ATTRIBUTES = ['POISON', String(POISON.spent), String(POISON.budget), String(POISON.remaining)];

describe('生活类组件：私人数据只在文本节点里', () => {
    const shown: Record<Kind, string[]> = {
        journalLatest: [POISON.diary],
        taskList: [POISON.task],
        charListening: [POISON.song],
        charGallery: [],
    };
    it.each(Object.keys(WIDGETS) as Kind[])('%s', async kind => {
        vi.resetModules();
        vi.doMock('../components/launcher/widgetData', () => ({
            useWidgetCharacter: () => ({ id: 'c1', name: '小明', avatar: '', description: '' }),
        }));
        vi.doMock('../components/launcher/widgetData/life', () => ({
            useOpenCharacterApp: () => () => {},
            useLatestDiary: () => ({ date: '2026-12-01', opening: POISON.diary, replied: true }),
            useTodayTasks: () => [{ id: 't1', title: POISON.task, supervisorId: 'c1', date: '2026-12-01', done: false }],
            useHotNews: () => ({ fetchedAt: Date.now(), rows: [{ title: POISON.hot, source: POISON.source, hot: true }] }),
            useCharListening: () => ({ songName: POISON.song, artists: POISON.artist, vibe: POISON.vibe }),
            useHourlyGalleryPhoto: () => ({ url: 'data:image/png;base64,AAAA', review: POISON.review }),
        }));
        const Widget = await loadWidget(kind);
        for (const size of WIDGETS[kind][1]) {
            const root = document.createElement('div');
            root.innerHTML = render(Widget, kind, size, false);
            const text = root.textContent || '';
            for (const value of shown[kind]) expect(text, `${kind} ${size}`).toContain(value);
            if (kind === 'charGallery' && size !== '2x2') expect(text).toContain(POISON.review);
            const attributes = [...root.querySelectorAll('*')].flatMap(element => [...element.attributes].map(attr => `${element.tagName.toLowerCase()} ${attr.name}="${attr.value}"`));
            for (const attribute of attributes) {
                for (const forbidden of FORBIDDEN_IN_ATTRIBUTES) expect(attribute, `${kind} ${size}`).not.toContain(forbidden);
            }
        }
        vi.doUnmock('../components/launcher/widgetData');
        vi.doUnmock('../components/launcher/widgetData/life');
    });
});
