// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoryTheaterEntry } from '../types';
import ExtrasApp from '../apps/ExtrasApp';
import { DB } from './db';
import { deleteStoryTheaterData } from './storyTheaterDeletion';
import { createStoryTheaterDraft } from './storyTheater';

const mocks = vi.hoisted(() => ({ addToast: vi.fn(), closeApp: vi.fn() }));

vi.mock('@phosphor-icons/react', () => ({
    ArrowLeft: () => null, BookmarkSimple: () => null, BookOpen: () => null, Books: () => null, CaretLeft: () => null,
    CaretRight: () => null, ChatCircleDots: () => null, GearSix: () => null, ListBullets: () => null,
    PaperPlaneTilt: () => null, SpinnerGap: () => null, Trash: () => null, X: () => null,
}));
vi.mock('../context/OSContext', () => ({
    useOS: () => ({
        closeApp: mocks.closeApp,
        characters: [{ id: 'actor', name: '测试角色', avatar: '' }],
        userProfile: { name: '测试用户' },
        remoteVectorConfig: { enabled: false },
        addToast: mocks.addToast,
        theme: { storyAppearance: undefined, dateFontSize: 17 },
    }),
}));
vi.mock('../components/date/story/StoryTheaterSession', () => ({
    StoryOutput: (props: any) => React.createElement('div', {
        className: 'meeting-prose',
        'data-force-reading': String(props.forceReading),
    }, props.renderStoryBlock ? props.renderStoryBlock({ type: 'story', text: '雨落在旧站台上。' }, 0) : props.content),
    affinityInputsFromMessage: () => [],
}));
vi.mock('./db', () => ({
    DB: { getStoryTheaters: vi.fn(), getStoryTheaterMasks: vi.fn(), getMessagesByCharId: vi.fn(), saveStoryTheater: vi.fn() },
}));
vi.mock('./storyTheaterDeletion', () => ({ deleteStoryTheaterData: vi.fn() }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const entry: StoryTheaterEntry = {
    ...createStoryTheaterDraft(),
    id: 'extras-story', title: '车站来信', premise: '', characterIds: ['actor'], mask: { type: 'user' },
    writesToCharacterMemory: false, archives: [], completedAt: 100, createdAt: 1, updatedAt: 100,
};

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;

const mount = async () => {
    await act(async () => { root.render(React.createElement(ExtrasApp)); });
};
const dialogButton = (text: string) => Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
    .find(button => button.textContent?.trim() === text)!;

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(DB.getStoryTheaters).mockResolvedValue([entry]);
    vi.mocked(DB.getStoryTheaterMasks).mockResolvedValue([]);
    vi.mocked(DB.getMessagesByCharId).mockResolvedValue([
        { id: 1, charId: 'story-theater:extras-story', role: 'user', type: 'text', content: '走进车站。', timestamp: 1, metadata: { source: 'story_theater' } },
        { id: 2, charId: 'story-theater:extras-story', role: 'assistant', type: 'text', content: '<story_text>雨落在旧站台上。</story_text>', timestamp: 2, metadata: { source: 'story_theater' } },
    ]);
    vi.mocked(deleteStoryTheaterData).mockResolvedValue({ deletedMessageCount: 2, deletedVectorCount: 0, remoteVectorDeleteFailures: 0 });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('番外列表删除', () => {
    it('取消不删除，确认后复用整册清理并移除列表项', async () => {
        await mount();
        const deleteButton = host.querySelector<HTMLButtonElement>('[aria-label="删除番外 车站来信"]')!;
        await act(async () => { deleteButton.click(); });
        expect(document.body.textContent).toContain('删除番外「车站来信」？');
        await act(async () => { dialogButton('取消').click(); });
        expect(deleteStoryTheaterData).not.toHaveBeenCalled();
        expect(host.textContent).toContain('车站来信');

        await act(async () => { deleteButton.click(); });
        await act(async () => { dialogButton('删除番外').click(); });
        expect(deleteStoryTheaterData).toHaveBeenCalledWith(expect.objectContaining({ id: entry.id }), { enabled: false });
        expect(host.textContent).toContain('还没有完结的故事');
        expect(mocks.addToast).toHaveBeenCalledWith('番外「车站来信」已删除', 'success');
    });
});

describe('番外旧书纸页阅读', () => {
    it('强制 paper 阅读模式与 20px 字号变量，并展示相邻推进和正文', async () => {
        await mount();
        const openButton = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('车站来信'))!;
        await act(async () => { openButton.click(); });

        const reader = host.querySelector<HTMLElement>('[data-reading-preset="paper"]')!;
        expect(reader.style.getPropertyValue('--meeting-font-size')).toBe('20px');
        expect(host.querySelector('main')?.classList.contains('meeting-reading-page')).toBe(true);
        expect(host.querySelector('[data-force-reading="true"]')?.textContent).toContain('雨落在旧站台上。');
        expect(host.textContent).toContain('走进车站。');
        expect(host.querySelector('.meeting-user-turn p')?.classList.contains('italic')).toBe(true);
    });

    it('阅读设置可调字号行距并切换真实/架空，整篇评论入口可打开', async () => {
        vi.mocked(DB.saveStoryTheater).mockResolvedValue(undefined);
        await mount();
        expect(host.textContent).toContain('架空');
        const openButton = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('车站来信'))!;
        await act(async () => { openButton.click(); });

        expect(host.querySelector('[aria-label="打开节目录"]')).toBeNull();
        const settingsButton = host.querySelector<HTMLButtonElement>('[aria-label="打开阅读设置"]')!;
        await act(async () => { settingsButton.click(); });

        const realButton = dialogButton('真实');
        await act(async () => { realButton.click(); });
        expect(DB.saveStoryTheater).toHaveBeenCalledWith(expect.objectContaining({ id: entry.id, extrasReality: 'real' }));
        expect(dialogButton('真实').getAttribute('aria-pressed')).toBe('true');

        const reader = host.querySelector<HTMLElement>('[data-reading-preset="paper"]')!;
        await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="增大字号"]')!.click(); });
        expect(reader.style.getPropertyValue('--meeting-font-size')).toBe('21px');
        await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="增大行距"]')!.click(); });
        expect(reader.style.getPropertyValue('--meeting-line-height')).toBe('2.1');
        expect(localStorage.getItem('sully_extras_reader_settings')).toContain('"fontSize":21');

        await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="关闭阅读设置"]')!.click(); });
        const reviewButton = host.querySelector<HTMLButtonElement>('[aria-label="打开整篇评论"]')!;
        await act(async () => { reviewButton.click(); });
        expect(host.textContent).toContain('还没有整篇评论');
        expect(host.textContent).toContain('请测试角色写整篇评论');
    });

    it('共读抽屉挂在阅读页外层，包含可输入的输入框和发送按钮', async () => {
        vi.mocked(DB.saveStoryTheater).mockResolvedValue(undefined);
        await mount();
        const openButton = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('车站来信'))!;
        await act(async () => { openButton.click(); });

        const sentence = host.querySelector<HTMLElement>('span[role="button"]')!;
        await act(async () => { sentence.click(); });
        expect(host.textContent).toContain('已选 1 句');
        const showButton = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.trim() === '给TA看')!;
        await act(async () => { showButton.click(); await new Promise(resolve => setTimeout(resolve, 0)); });

        const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
        expect(dialog).toBeTruthy();
        expect(dialog.closest('main')).toBeNull();
        expect(dialog.querySelector<HTMLInputElement>('input[placeholder^="写一句"]')).toBeTruthy();
        expect(dialog.querySelector('[aria-label="发送"]')).toBeTruthy();
    });

    it('右上角书签列出已划线的句子，点击关闭面板并跳到原句', async () => {
        const scroll = vi.fn();
        const originalScroll = HTMLElement.prototype.scrollIntoView;
        const originalRaf = globalThis.requestAnimationFrame;
        HTMLElement.prototype.scrollIntoView = scroll;
        globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => { callback(0); return 1; }) as typeof requestAnimationFrame;
        try {
            vi.mocked(DB.getStoryTheaters).mockResolvedValue([{
                ...entry,
                extrasLineNotes: [{ id: 'n1', sectionId: 2, blockIndex: 0, start: 0, end: 4, quote: '雨落在旧', context: '雨落在旧站台上。', thread: [], createdAt: 1, updatedAt: 1 }],
            }]);
            await mount();
            const openButton = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('车站来信'))!;
            await act(async () => { openButton.click(); });
            const bookmarkButton = host.querySelector<HTMLButtonElement>('[aria-label="打开书签"]')!;
            await act(async () => { bookmarkButton.click(); });
            const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
            expect(dialog.textContent).toContain('第 1 节');
            expect(dialog.textContent).toContain('雨落在旧');
            const item = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button')).find(button => button.textContent?.includes('雨落在旧'))!;
            await act(async () => { item.click(); });
            expect(document.body.querySelector('[role="dialog"]')).toBeNull();
            expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
        } finally {
            HTMLElement.prototype.scrollIntoView = originalScroll;
            globalThis.requestAnimationFrame = originalRaf;
        }
    });
});
