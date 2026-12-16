// @vitest-environment jsdom
/**
 * 「天气」桌面组件：纯计算、取预报的选源与解析、联网条件（不开不请求、缓存没过期不请求、多实例只请求一次）、
 * 静态预览和属性里不放私人数据。
 */
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { weatherSourceOrder } from './weatherSources';
import {
    WEATHER_WIDGET_CACHE_KEY,
    isWeatherCacheStale,
    parseWeatherCache,
    pickDaily,
    pickHourly,
    weatherAgeLabel,
    weatherIconKind,
} from './launcherWidgetData/online';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOUR = 3_600_000;

describe('天气：纯计算', () => {
    it('选源顺序：有 Key 先 OWM，再所选免费源，最后另一个', () => {
        expect(weatherSourceOrder(' k ', 'open-meteo')).toEqual(['owm', 'open-meteo', 'wttr']);
        expect(weatherSourceOrder('', 'wttr')).toEqual(['wttr', 'open-meteo']);
        expect(weatherSourceOrder(undefined, undefined)).toEqual(['wttr', 'open-meteo']);
    });

    it('缓存：换了城市或格式不对都当没有；满 30 分钟算过期', () => {
        const cache = { query: '北京', fetchedAt: 1000, data: { temp: 3, hourly: [], daily: [] } };
        expect(parseWeatherCache(JSON.stringify(cache), ' 北京 ')?.fetchedAt).toBe(1000);
        expect(parseWeatherCache(JSON.stringify(cache), '上海')).toBeNull();
        expect(parseWeatherCache('{bad', '北京')).toBeNull();
        expect(parseWeatherCache(null, '北京')).toBeNull();
        expect(isWeatherCacheStale(0, 30 * 60_000 - 1)).toBe(false);
        expect(isWeatherCacheStale(0, 30 * 60_000)).toBe(true);
        expect(weatherAgeLabel(0, 45 * 60_000)).toBe('45 分钟前');
        expect(weatherAgeLabel(0, 3 * HOUR)).toBe('3 小时前');
    });

    it('逐时只取此刻之后的，按城市时区标几时', () => {
        const now = Date.UTC(2026, 11, 1, 12, 30);
        const hourly = [0, 1, 2, 3, 4, 5, 6, 7].map(i => ({ time: Date.UTC(2026, 11, 1, 12 + i), temp: i, icon: '01d' }));
        const picked = pickHourly({ hourly, utcOffsetSec: 8 * 3600 }, now, 6);
        expect(picked.map(slot => slot.label)).toEqual(['21时', '22时', '23时', '0时', '1时', '2时']);
    });

    it('逐日从城市当地的今天起，温度条按整段范围定位', () => {
        const now = Date.UTC(2026, 11, 1, 20); // 北京时间 12-02 04:00
        const daily = [
            { date: '2026-12-01', low: 0, high: 5, icon: '01d' },
            { date: '2026-12-02', low: 0, high: 10, icon: '01d' },
            { date: '2026-12-03', low: 5, high: 20, icon: '10d' },
        ];
        const days = pickDaily({ daily, utcOffsetSec: 8 * 3600 }, now, 5);
        expect(days.map(day => day.label)).toEqual(['今天', '周四']);
        expect(days[0]).toMatchObject({ left: 0, width: 50 });
        expect(days[1]).toMatchObject({ left: 25, width: 75 });
    });

    it('图标码归类', () => {
        expect(weatherIconKind('01d')).toBe('sun');
        expect(weatherIconKind('01n')).toBe('moon');
        expect(weatherIconKind('10d')).toBe('rain');
        expect(weatherIconKind('13d')).toBe('snow');
        expect(weatherIconKind('zz')).toBe('cloud');
    });
});

describe('天气预报的取数', () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    it('OWM 失败回落到所选免费源；只把城市名发给天气服务，Open-Meteo 的逐时按 UTC 解析', async () => {
        const urls: string[] = [];
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            urls.push(url);
            if (url.includes('openweathermap')) return new Response('nope', { status: 401 });
            if (url.includes('geocoding-api')) return new Response(JSON.stringify({ results: [{ latitude: 39.9, longitude: 116.4, name: '北京' }] }));
            return new Response(JSON.stringify({
                utc_offset_seconds: 28800,
                current: { temperature_2m: 4.6, weather_code: 3, is_day: 1 },
                hourly: { time: ['2026-12-01T21:00'], temperature_2m: [3.2], weather_code: [61], is_day: [0] },
                daily: { time: ['2026-12-01'], weather_code: [3], temperature_2m_max: [8.7], temperature_2m_min: [1.1] },
            }));
        }));
        const { fetchWeatherForecast } = await import('./realtimeWorldCore');
        const forecast = await fetchWeatherForecast('北京测试', 'key', 'open-meteo');
        expect(forecast).toMatchObject({ source: 'open-meteo', city: '北京', temp: 5, high: 9, low: 1, utcOffsetSec: 28800 });
        expect(forecast.hourly).toEqual([{ time: Date.UTC(2026, 11, 1, 13), temp: 3, icon: '10n' }]);
        expect(urls.some(url => url.startsWith('https://api.openweathermap.org/data/2.5/forecast?q='))).toBe(true);
        expect(urls.every(url => /^https:\/\/(api\.openweathermap\.org|geocoding-api\.open-meteo\.com|api\.open-meteo\.com)\//.test(url))).toBe(true);
    });

    it('wttr 的 j1 取 3 天、3 小时一档', async () => {
        const hourly = [0, 300, 600, 900, 1200, 1500, 1800, 2100].map(time => ({ time: String(time), tempC: '6', weatherCode: '113' }));
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
            current_condition: [{ temp_C: '6', FeelsLikeC: '2', humidity: '30', weatherCode: '116' }],
            weather: ['2026-12-01', '2026-12-02', '2026-12-03'].map(date => ({ date, maxtempC: '8', mintempC: '2', hourly })),
        }))));
        const { fetchWeatherForecast } = await import('./realtimeWorldCore');
        const forecast = await fetchWeatherForecast('北京', '', 'wttr');
        expect(forecast.source).toBe('wttr');
        expect(forecast.daily).toHaveLength(3);
        expect(forecast.hourly).toHaveLength(24);
        expect(forecast.hourly[1].time - forecast.hourly[0].time).toBe(3 * HOUR);
    });
});

// ---- 组件 ----

const os = vi.hoisted(() => ({
    value: {} as Record<string, unknown>,
}));
const baseOS = () => ({
    theme: {}, characters: [], activeCharacterId: null, unreadMessages: {}, lastMsgTimestamp: 0, isDataLoaded: true,
    virtualTime: { hours: 9, minutes: 0, day: 'Mon' }, userProfile: { name: '小明' },
    apiConfig: { baseUrl: 'https://llm.test', apiKey: 'k', model: 'm' },
    realtimeConfig: { weatherEnabled: true, weatherCity: '北京', weatherApiKey: '', weatherFreeSource: 'wttr' },
    openApp: () => {}, setActiveCharacterId: () => {}, addToast: () => {},
});
vi.mock('../context/OSContext', () => ({ isPaperWallpaper: () => false, useOS: () => os.value }));
beforeEach(() => { os.value = baseOS(); });

const sizeOf = (text: string) => { const [w, h] = text.split('x').map(Number); return { w, h }; };
const props = (kind: string, size: string, staticPreview: boolean, config: Record<string, string> = {}) =>
    ({ id: `widget:${kind}#a1b2c`, size: sizeOf(size), config, editing: false, staticPreview });

describe('静态预览', () => {
    it('每个尺寸同步排出示例内容，根是 sully-widget-card 按钮', async () => {
        const Widget = (await import('../components/launcher/widgets/WeatherWidget')).default;
        for (const size of ['2x2', '4x2', '4x4']) {
            const html = renderToStaticMarkup(React.createElement(Widget, props('weather', size, true)));
            expect(html, `weather ${size}`).toContain('上海');
            expect(html).toContain('data-widget-kind="weather"');
            expect(html).toMatch(/^<button[^>]*class="sully-widget-card/);
        }
        const fourByFour = renderToStaticMarkup(React.createElement(Widget, props('weather', '4x4', true)));
        expect(fourByFour).toContain('今天');
        expect(fourByFour).toContain('时<');
    }, 20_000);
});

describe('天气组件的联网条件', () => {
    const fetchSpy = vi.fn();
    beforeEach(() => {
        vi.resetModules();
        fetchSpy.mockReset();
        localStorage.clear();
        vi.doMock('./realtimeWorldCore', async (importOriginal) => ({ ...(await importOriginal<object>()), fetchWeatherForecast: fetchSpy }));
    });
    afterEach(() => { vi.doUnmock('./realtimeWorldCore'); });

    const mount = async (count: number) => {
        const Widget = (await import('../components/launcher/widgets/WeatherWidget')).default;
        const container = document.createElement('div');
        const root = createRoot(container);
        await act(async () => {
            root.render(React.createElement(React.Fragment, null,
                ...Array.from({ length: count }, (_, i) => React.createElement(Widget, { key: i, ...props('weather', '2x2', false) }))));
        });
        return { container, unmount: () => act(() => root.unmount()) };
    };
    const forecast = { city: '北京', temp: 7, description: '晴', icon: '01d', high: 9, low: 1, hourly: [], daily: [], utcOffsetSec: 28800, source: 'wttr' };

    it('没开天气不请求，提示去实时感知里打开', async () => {
        os.value = { ...baseOS(), realtimeConfig: { weatherEnabled: false, weatherCity: '北京', weatherApiKey: '' } };
        const { container, unmount } = await mount(1);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(container.textContent).toContain('在实时感知里打开天气');
        await unmount();
    });

    it('两个组件同时挂载只请求一次，成功后写缓存、缓存里没有 Key', async () => {
        os.value = { ...baseOS(), realtimeConfig: { weatherEnabled: true, weatherCity: '北京', weatherApiKey: 'SECRETKEY', weatherFreeSource: 'wttr' } };
        fetchSpy.mockResolvedValue(forecast);
        const { container, unmount } = await mount(2);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(container.textContent).toContain('7°');
        expect(localStorage.getItem(WEATHER_WIDGET_CACHE_KEY)).not.toContain('SECRETKEY');
        await unmount();
    });

    it('缓存没满 30 分钟不请求；失败后没缓存显示「-」且 30 分钟内不再试', async () => {
        localStorage.setItem(WEATHER_WIDGET_CACHE_KEY, JSON.stringify({ query: '北京', fetchedAt: Date.now() - 60_000, data: forecast }));
        let view = await mount(1);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(view.container.textContent).toContain('7°');
        await view.unmount();

        localStorage.clear();
        fetchSpy.mockRejectedValue(new Error('boom'));
        view = await mount(1);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(view.container.textContent).toContain('暂时取不到天气');
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        await view.unmount();
    });
});

describe('私人数据只在文本节点里', () => {
    const POISON = { city: '毒药城POISONCITY', desc: '毒药天气POISONDESC', temp: 4321 };
    const FORBIDDEN = ['POISON', String(POISON.temp)];
    beforeEach(() => {
        vi.resetModules();
        vi.doMock('../components/launcher/widgetData/online', () => ({
            useWidgetWeather: () => ({
                status: 'ready', fetchedAt: 0, now: 1, stale: true,
                data: {
                    city: POISON.city, temp: POISON.temp, description: POISON.desc, icon: '10d', high: POISON.temp, low: POISON.temp, utcOffsetSec: 0, source: 'wttr',
                    hourly: [{ time: 2, temp: POISON.temp, icon: '01d' }],
                    daily: [{ date: '1970-01-01', low: 1, high: POISON.temp, icon: '01d' }, { date: '1970-01-02', low: 2, high: 3, icon: '01d' }],
                },
            }),
        }));
    });
    afterEach(() => { vi.doUnmock('../components/launcher/widgetData/online'); });

    it('天气', async () => {
        const Widget = (await import('../components/launcher/widgets/WeatherWidget')).default as React.FC<any>;
        const shown = [POISON.city, POISON.desc, `${POISON.temp}°`];
        for (const size of ['2x2', '4x2', '4x4']) {
            const markup = renderToStaticMarkup(React.createElement(Widget, props('weather', size, false)));
            const root = document.createElement('div');
            root.innerHTML = markup;
            for (const value of shown) expect(root.textContent, `weather ${size}`).toContain(value);
            const attributes = [...root.querySelectorAll('*')].flatMap(el => [...el.attributes].map(attr => `${el.tagName} ${attr.name}="${attr.value}"`));
            for (const attribute of attributes) for (const forbidden of FORBIDDEN) expect(attribute, `weather ${size}`).not.toContain(forbidden);
        }
    });
});
