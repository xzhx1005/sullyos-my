// @vitest-environment jsdom
/**
 * 桌面组件的角色名跟随「聊天显示备注」：开了备注的组件显示备注，关掉就回到角色名。
 * 备注是用户内容，只能出现在文本节点里，不能进卡片的 aria-label 这类属性。
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const NAME = '真实名称';
const REMARK = '备注毒药POISONREMARK';
const state = vi.hoisted(() => ({
    char: { id: 'c1', name: '真实名称', avatar: '', description: '备注毒药POISONREMARK', chatShowRemark: true },
}));

vi.mock('../context/OSContext', () => ({
    isPaperWallpaper: () => false,
    useOS: () => ({
        theme: {}, characters: [state.char], activeCharacterId: null, unreadMessages: { c1: 2 }, lastMsgTimestamp: 0,
        isDataLoaded: true, virtualTime: { hours: 9, minutes: 0 }, userProfile: { name: '我' },
        openApp: () => {}, setActiveCharacterId: () => {}, updateTheme: async () => {},
    }),
}));
vi.mock('../components/launcher/widgetData', () => ({
    useWidgetCharacter: () => state.char,
    useOpenCharacterChat: () => () => {},
    useWidgetUnread: () => 0,
    useLastChatMessage: () => null,
}));
vi.mock('../components/launcher/widgetData/archive', () => ({
    useMemoryNote: () => ({ status: 'ready', note: { content: '一条记忆', pinned: false, pinnedDaysLeft: 0, createdAt: Date.now() } }),
}));
vi.mock('./blobRef', () => ({ isBlobRef: () => false, useBlobRefUrl: () => undefined }));

const props = (kind: string, size: { w: number; h: number }) => ({ id: `widget:${kind}#a1b2c`, size, config: {}, editing: false, staticPreview: true });
const textOf = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.textContent || '';
const attributesOf = (html: string) => {
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    return [...body.querySelectorAll('*')].flatMap(element => [...element.attributes].map(attr => attr.value));
};

describe('桌面组件显示角色备注', () => {
    it('角色卡、聊天快捷入口、记忆便利贴显示备注；关掉开关回到角色名', async () => {
        const { CharacterCardWidget } = await import('../components/launcher/builtin/CharacterCardWidget');
        const ChatShortcut = (await import('../components/launcher/widgets/ChatShortcutWidget')).default;
        const MemoryNote = (await import('../components/launcher/widgets/MemoryNoteWidget')).default;
        const render = () => [
            renderToStaticMarkup(React.createElement(CharacterCardWidget, props('character', { w: 4, h: 1 }))),
            renderToStaticMarkup(React.createElement(ChatShortcut, props('chatShortcut', { w: 1, h: 1 }))),
            renderToStaticMarkup(React.createElement(MemoryNote, props('memoryNote', { w: 2, h: 2 }))),
        ];

        for (const html of render()) {
            expect(textOf(html)).toContain(REMARK);
            for (const value of attributesOf(html)) expect(value).not.toContain(REMARK);
        }

        state.char = { ...state.char, chatShowRemark: false };
        for (const html of render()) {
            expect(textOf(html)).toContain(NAME);
            expect(textOf(html)).not.toContain(REMARK);
        }
    }, 20_000);
});
