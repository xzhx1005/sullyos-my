import { describe, expect, it } from 'vitest';
import type { MountedWorldbook } from '../types';
import { buildWorldbookSceneUsage, listOverviewScenes } from './worldbookSceneUsage';

const book = (patch: Partial<MountedWorldbook> & { id: string }): MountedWorldbook => ({
    title: patch.id,
    content: '字',
    ...patch,
} as MountedWorldbook);

describe('listOverviewScenes', () => {
    it('不列出已下线、由 App 自己挑书和界面上不单列的场景', () => {
        const ids = listOverviewScenes().map(scene => scene.id);
        expect(ids).toContain('chat.private');
        expect(ids).toContain('apps.checkPhone');
        expect(ids).not.toContain('apps.trpg');
        expect(ids).not.toContain('apps.storyTheater');
        expect(ids).not.toContain('apps.qqBridge');
    });
});

describe('buildWorldbookSceneUsage', () => {
    it('按场景汇总：整本暂停、单条停用、哪里都不生效的都不算', () => {
        const rows = buildWorldbookSceneUsage([
            book({ id: 'all', content: '字'.repeat(100) }),
            book({ id: 'private', content: '字'.repeat(50), scenes: ['chat.private'] }),
            book({ id: 'off', content: '字'.repeat(10), bookDisabled: true }),
            book({ id: 'entryOff', content: '字'.repeat(10), disable: true }),
            book({ id: 'nowhere', content: '字'.repeat(10), scenes: [] }),
            book({ id: 'blank', content: '   ' }),
        ]);
        const byScene = new Map(rows.map(row => [row.sceneId, row]));
        // 私聊：通用 100 + 只给私聊的 50
        expect(byScene.get('chat.private')?.characters).toBe(150);
        expect(byScene.get('chat.private')?.entries.map(entry => entry.id)).toEqual(['all', 'private']);
        // 其他场景只有通用那本
        expect(byScene.get('offline.date')?.characters).toBe(100);
        // 没有内容的场景不出现
        expect(rows.every(row => row.characters > 0)).toBe(true);
    });

    it('从多到少排序，条目也按字数排，并标出常驻 / 关键词', () => {
        const rows = buildWorldbookSceneUsage([
            book({ id: 'small', content: '字'.repeat(20), constant: false }),
            book({ id: 'big', content: '字'.repeat(300), constant: true }),
        ]);
        expect(rows[0].characters).toBeGreaterThanOrEqual(rows[rows.length - 1].characters);
        const privateRow = rows.find(row => row.sceneId === 'chat.private')!;
        expect(privateRow.entries.map(entry => entry.id)).toEqual(['big', 'small']);
        expect(privateRow.entries[0].constant).toBe(true);
        expect(privateRow.entries[1].constant).toBe(false);
        // token 是本地估算：全中文按一字一 tok
        expect(privateRow.tokens).toBe(320);
    });

    it('分类令牌覆盖整个分类下的场景', () => {
        const rows = buildWorldbookSceneUsage([book({ id: 'appsOnly', content: '字'.repeat(30), scenes: ['apps'] })]);
        const ids = rows.map(row => row.sceneId);
        expect(ids).toContain('apps.checkPhone');
        expect(ids).toContain('apps.journal');
        expect(ids).not.toContain('chat.private');
    });

    it('没挂载任何世界书时返回空', () => {
        expect(buildWorldbookSceneUsage([])).toEqual([]);
    });
});
