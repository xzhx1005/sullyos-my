/**
 * 桌面组件 extra 分区的取数 Hook：笔友会、存储空间、电量。
 * 规矩同 components/launcher/widgetData.ts：只读用得到的那一点，effect 只依赖原始值；
 * staticPreview 时不跑 effect，直接同步返回 utils/launcherWidgetData/extra.ts 里的示例数据。
 */
import { useEffect, useMemo, useState } from 'react';
import { useOS } from '../../../context/OSContext';
import type { CharacterProfile } from '../../../types';
import { readStorageOverview } from '../../../utils/storageStats';
import { subscribeBattery } from '../../../utils/launcherWidgetReads/extra';
import {
    PREVIEW_BATTERY,
    PREVIEW_NOVEL,
    PREVIEW_STORAGE,
    novelExcerpt,
    pickLatestByActivity,
    storageView,
    type WidgetBatteryReading,
    type WidgetStorageView,
} from '../../../utils/launcherWidgetData/extra';

type Collaborator = Pick<CharacterProfile, 'name' | 'avatar'>;

/**
 * 挂载时读一次，窗口回到前台、或收到 events 里的任一事件时再读。key 变了重读，返回值带着 key，换 key 那一瞬间不闪旧值；
 * trigger 变了也重读，但期间照旧显示上一次的结果。返回 undefined = 还在读。
 */
function useRefreshingRead<T>(key: string | null, read: () => Promise<T>, events: readonly string[] = [], trigger?: unknown): T | undefined {
    const { isDataLoaded } = useOS();
    const [loaded, setLoaded] = useState<{ key: string; value: T } | null>(null);
    const eventsKey = events.join('|');
    useEffect(() => {
        if (key === null || !isDataLoaded) return;
        let cancelled = false;
        const refresh = () => {
            read().then(value => { if (!cancelled) setLoaded({ key, value }); })
                .catch(error => console.warn('Widget data could not load', error));
        };
        const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
        refresh();
        window.addEventListener('focus', refresh);
        document.addEventListener('visibilitychange', onVisible);
        for (const name of events) window.addEventListener(name, refresh);
        return () => {
            cancelled = true;
            window.removeEventListener('focus', refresh);
            document.removeEventListener('visibilitychange', onVisible);
            for (const name of events) window.removeEventListener(name, refresh);
        };
        // read 每次渲染都是新函数，读什么完全由 key 决定
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, isDataLoaded, eventsKey, trigger]);
    return loaded && key !== null && loaded.key === key ? loaded.value : undefined;
}

export interface WidgetNovel { title: string; excerpt: string; collaborators: Collaborator[] }

/** 最近动过的那本书（OSContext 里已经在内存）。没有书返回 null。 */
export function useLatestNovel(staticPreview: boolean): WidgetNovel | null {
    const { novels, characters } = useOS();
    return useMemo(() => {
        if (staticPreview) return PREVIEW_NOVEL;
        const book = pickLatestByActivity(novels || []);
        if (!book) return null;
        const collaborators = (book.collaboratorIds || [])
            .map(id => characters.find(char => char.id === id))
            .filter((char): char is CharacterProfile => !!char)
            .map(({ name, avatar }) => ({ name, avatar }));
        return { title: book.title, excerpt: novelExcerpt(book), collaborators };
    }, [staticPreview, novels, characters]);
}

/**
 * 存储空间：只问浏览器的估算（navigator.storage.estimate），不逐表统计。
 * 返回 undefined = 还在读，null = 这台设备读不到。
 */
export function useStorageView(staticPreview: boolean): WidgetStorageView | null | undefined {
    const value = useRefreshingRead(staticPreview ? null : 'storage', async () => storageView(await readStorageOverview()));
    return staticPreview ? PREVIEW_STORAGE : value;
}

/** 设备电量。返回 undefined = 还在读，null = 这台设备读不到。 */
export function useBattery(staticPreview: boolean): WidgetBatteryReading | null | undefined {
    const [reading, setReading] = useState<WidgetBatteryReading | null | undefined>(undefined);
    useEffect(() => {
        if (staticPreview) return;
        return subscribeBattery(setReading);
    }, [staticPreview]);
    return staticPreview ? PREVIEW_BATTERY : reading;
}
