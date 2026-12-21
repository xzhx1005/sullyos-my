/**
 * 世界书「总览」：按场景统计一个角色挂载的世界书会带进多少字 / 多少个估算 token。
 *
 * 口径与生成管线一致：
 * - 整本暂停（`bookDisabled`）的书不算；
 * - 单条停用（`disable`）的条目不算；
 * - 场景按 utils/worldbookScenes.ts 的判定（分类令牌覆盖整个分类，undefined / null 代表全部场景）；
 * - 见面的剧情剧场由 App 自己挑书（`appManaged`），场景开关对它不生效，所以不列；
 * - 已下线玩法和界面上不单列的场景同样不列，和世界书的场景编辑面板保持一致。
 *
 * 关键词触发的条目不一定每轮都进正文，这里按「已挂载」全算，并在界面上标出触发方式。
 * 字数与 token 都是本地估算（见 utils/characterStats.ts），不是供应商的计费口径。
 */
import type { MountedWorldbook } from '../types';
import { countContextCharacters, estimateContextTokens } from './characterStats';
import {
    WORLDBOOK_SCENE_CATEGORIES,
    isWorldbookSceneEnabled,
    type WorldbookSceneId,
    type WorldbookSceneSub,
} from './worldbookScenes';

export interface WorldbookSceneEntryUsage {
    id: string;
    title: string;
    characters: number;
    tokens: number;
    /** 常驻（不用关键词就进正文）；false 表示要命中关键词。 */
    constant: boolean;
}

export interface WorldbookSceneUsage {
    sceneId: string;
    label: string;
    categoryLabel: string;
    characters: number;
    tokens: number;
    entries: WorldbookSceneEntryUsage[];
}

export interface OverviewSceneRef {
    id: string;
    label: string;
    categoryLabel: string;
}

/** 总览里要列的场景（顺序与场景编辑面板一致）。 */
export const listOverviewScenes = (): OverviewSceneRef[] => WORLDBOOK_SCENE_CATEGORIES.flatMap(category =>
    (category.subs as readonly WorldbookSceneSub[])
        .filter(sub => !sub.retired && !sub.appManaged && !sub.hidden)
        .map(sub => ({ id: sub.id as string, label: sub.label, categoryLabel: category.label })));

const constantOf = (book: MountedWorldbook): boolean => book.constant !== false;

/** 按场景汇总一个角色挂载的世界书；没内容的场景不返回，结果从多到少排序。 */
export function buildWorldbookSceneUsage(books: readonly MountedWorldbook[]): WorldbookSceneUsage[] {
    const usable = (books || []).filter(book => (
        book
        && !book.bookDisabled
        && !book.disable
        && typeof book.content === 'string'
        && book.content.trim() !== ''
    ));
    if (usable.length === 0) return [];

    return listOverviewScenes()
        .map(scene => {
            const entries = usable
                .filter(book => isWorldbookSceneEnabled(book.scenes, scene.id as WorldbookSceneId))
                .map(book => ({
                    id: book.id,
                    title: book.title || '未命名词条',
                    characters: countContextCharacters(book.content),
                    tokens: estimateContextTokens(book.content),
                    constant: constantOf(book),
                }))
                .sort((a, b) => b.characters - a.characters);
            return {
                sceneId: scene.id,
                label: scene.label,
                categoryLabel: scene.categoryLabel,
                characters: entries.reduce((sum, entry) => sum + entry.characters, 0),
                tokens: entries.reduce((sum, entry) => sum + entry.tokens, 0),
                entries,
            };
        })
        .filter(row => row.characters > 0)
        .sort((a, b) => b.characters - a.characters);
}
