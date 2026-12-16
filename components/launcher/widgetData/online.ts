/**
 * 「天气」桌面组件的取数 Hook。
 *
 * 实时感知里开了天气、填了城市才联网。挂载或回到前台时先显示本机缓存，缓存满 30 分钟、页面可见时才发新请求，
 * 失败后同样至少隔 30 分钟再试；多个天气组件同一时间只发一个请求。城市名只发给天气服务，不经过 Worker 或代理，
 * 和聊天取天气走同一条路径（realtimeWorldCore 的直连 fetch，经全局拦截器）。
 *
 * staticPreview 时不读库、不联网，直接返回示例数据。
 */
import { useEffect, useMemo, useState } from 'react';
import { useOS } from '../../../context/OSContext';
import { fetchWeatherForecast, normalizeFreeWeatherSource, type WeatherForecast } from '../../../utils/realtimeWorldCore';
import {
    WEATHER_WIDGET_CACHE_KEY,
    WEATHER_WIDGET_MAX_AGE_MS,
    isWeatherCacheStale,
    parseWeatherCache,
    previewWeather,
    type WeatherWidgetCache,
} from '../../../utils/launcherWidgetData/online';

export type WidgetWeatherState =
    | { status: 'off' }
    | { status: 'loading' }
    | { status: 'empty' }
    | { status: 'ready'; data: WeatherForecast; fetchedAt: number; stale: boolean; now: number };

function readWeatherCache(city: string): WeatherWidgetCache | null {
    try { return parseWeatherCache(localStorage.getItem(WEATHER_WIDGET_CACHE_KEY), city); } catch { return null; }
}

// 模块级去重：同一组设置同一时间只有一个请求，上次尝试（不论成败）不满 30 分钟不再发
const weatherInFlight = new Map<string, Promise<void>>();
const weatherLastAttempt = new Map<string, number>();

function refreshWeather(city: string, apiKey: string, freeSource: string | undefined): Promise<void> {
    const key = JSON.stringify([city, apiKey, normalizeFreeWeatherSource(freeSource)]);
    const pending = weatherInFlight.get(key);
    if (pending) return pending;
    if (Date.now() - (weatherLastAttempt.get(key) ?? 0) < WEATHER_WIDGET_MAX_AGE_MS) return Promise.resolve();
    weatherLastAttempt.set(key, Date.now());
    const job = fetchWeatherForecast(city, apiKey, normalizeFreeWeatherSource(freeSource))
        .then(data => {
            const cache: WeatherWidgetCache = { query: city, fetchedAt: Date.now(), data };
            try { localStorage.setItem(WEATHER_WIDGET_CACHE_KEY, JSON.stringify(cache)); } catch { /* 存不进就只少一份缓存 */ }
        })
        .catch(error => console.warn('Weather widget could not refresh', error))
        .finally(() => { weatherInFlight.delete(key); });
    weatherInFlight.set(key, job);
    return job;
}

/** 天气组件的数据。没开天气或没填城市时是 off，不联网。 */
export function useWidgetWeather(staticPreview: boolean): WidgetWeatherState {
    const { realtimeConfig } = useOS();
    const city = realtimeConfig.weatherEnabled ? realtimeConfig.weatherCity?.trim() || '' : '';
    const apiKey = realtimeConfig.weatherApiKey?.trim() || '';
    const freeSource = realtimeConfig.weatherFreeSource;
    const [cache, setCache] = useState<WeatherWidgetCache | null>(null);
    // 这次挂载里有没有一次「该请求的请求过了（成功、失败或被频率上限挡下）」；没缓存又没结果时显示加载中
    const [settled, setSettled] = useState(false);
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        if (staticPreview || !city) return;
        let cancelled = false;
        setSettled(false);
        const sync = () => {
            if (cancelled) return;
            const current = readWeatherCache(city);
            setCache(current);
            setNow(Date.now());
            if (current && !isWeatherCacheStale(current.fetchedAt, Date.now())) { setSettled(true); return; }
            // 页面不可见时不请求，回到前台再说
            if (document.visibilityState !== 'visible') return;
            void refreshWeather(city, apiKey, freeSource).then(() => {
                if (cancelled) return;
                setCache(readWeatherCache(city));
                setNow(Date.now());
                setSettled(true);
            });
        };
        sync();
        const onVisible = () => { if (document.visibilityState === 'visible') sync(); };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', sync);
        return () => {
            cancelled = true;
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('focus', sync);
        };
    }, [city, apiKey, freeSource, staticPreview]);

    const preview = useMemo(() => staticPreview ? previewWeather(Date.now()) : null, [staticPreview]);
    if (preview) return { status: 'ready', data: preview, fetchedAt: Date.now(), stale: false, now: Date.now() };
    if (!city) return { status: 'off' };
    if (cache && cache.query === city) return { status: 'ready', data: cache.data, fetchedAt: cache.fetchedAt, stale: isWeatherCacheStale(cache.fetchedAt, now), now };
    return settled ? { status: 'empty' } : { status: 'loading' };
}
