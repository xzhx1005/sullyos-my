/**
 * 「天气」桌面组件的纯计算和静态预览示例。不碰数据库、不联网。
 * 这是桌面上仅有的会发网络请求的组件，触发条件写在 components/launcher/widgetData/online.ts。
 */
import type { WeatherForecast } from '../realtimeWorldCore';

// ==================== 天气 ====================

/**
 * 天气组件的本机缓存（localStorage）。只放城市名和天气数字，不放 Key。
 * 属于设备状态：是一份随时能重新拉的缓存，换设备没有意义。
 */
export const WEATHER_WIDGET_CACHE_KEY = 'sullyos_weather_widget_cache_v1';
/** 缓存超过这么久才发新请求，失败后也至少隔这么久再试：桌面组件对天气服务的请求频率上限。 */
export const WEATHER_WIDGET_MAX_AGE_MS = 30 * 60_000;

export interface WeatherWidgetCache {
    /** 实时感知里填的城市（去掉首尾空白），换了城市旧缓存作废 */
    query: string;
    fetchedAt: number;
    data: WeatherForecast;
}

/** 读出缓存；不是这个城市的、格式不对的都当没有。 */
export function parseWeatherCache(raw: string | null, city: string): WeatherWidgetCache | null {
    if (!raw) return null;
    try {
        const cache = JSON.parse(raw) as WeatherWidgetCache;
        const data = cache?.data;
        if (cache?.query !== city.trim() || typeof cache.fetchedAt !== 'number' || typeof data?.temp !== 'number'
            || !Array.isArray(data.hourly) || !Array.isArray(data.daily)) return null;
        return cache;
    } catch {
        return null;
    }
}

/** 缓存是不是该换新的了（满 30 分钟）。 */
export const isWeatherCacheStale = (fetchedAt: number, now: number) => now - fetchedAt >= WEATHER_WIDGET_MAX_AGE_MS;

/** 「刚刚 / x 分钟前 / x 小时前」，缓存过期时标在抬头上。 */
export function weatherAgeLabel(fetchedAt: number, now: number): string {
    const minutes = Math.max(0, Math.floor((now - fetchedAt) / 60_000));
    if (minutes < 1) return '刚刚';
    if (minutes < 60) return `${minutes} 分钟前`;
    const hours = Math.floor(minutes / 60);
    return hours < 24 ? `${hours} 小时前` : `${Math.floor(hours / 24)} 天前`;
}

export type WeatherIconKind = 'sun' | 'moon' | 'partly' | 'partlyNight' | 'cloud' | 'rain' | 'storm' | 'snow' | 'fog';

/** OWM 式图标码（01d、10n……）→ 组件画哪种图标。 */
export function weatherIconKind(icon: string): WeatherIconKind {
    const night = icon.endsWith('n');
    switch (icon.slice(0, 2)) {
        case '01': return night ? 'moon' : 'sun';
        case '02': return night ? 'partlyNight' : 'partly';
        case '03': case '04': return 'cloud';
        case '09': case '10': return 'rain';
        case '11': return 'storm';
        case '13': return 'snow';
        case '50': return 'fog';
        default: return 'cloud';
    }
}

const pad2 = (n: number) => String(n).padStart(2, '0');
/** UTC 毫秒加城市偏移 → 城市当地的 YYYY-MM-DD。 */
export function cityDateKey(utcMs: number, offsetSec: number): string {
    const d = new Date(utcMs + offsetSec * 1000);
    return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** 逐时预报里此刻之后的前 count 档，带「几时」（城市当地时间）。 */
export function pickHourly(forecast: Pick<WeatherForecast, 'hourly' | 'utcOffsetSec'>, now: number, count = 6) {
    return forecast.hourly
        .filter(slot => slot.time > now)
        .slice(0, count)
        .map(slot => ({ ...slot, label: `${new Date(slot.time + forecast.utcOffsetSec * 1000).getUTCHours()}时` }));
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

/**
 * 从今天（城市当地）起的逐日预报，最多 count 天，每天带「今天 / 周X」和温度条的位置：
 * 温度条照 iOS，按这几天的总范围定位，left 和 width 是百分比。
 */
export function pickDaily(forecast: Pick<WeatherForecast, 'daily' | 'utcOffsetSec'>, now: number, count = 5) {
    const today = cityDateKey(now, forecast.utcOffsetSec);
    const days = forecast.daily.filter(day => day.date >= today).slice(0, count);
    if (!days.length) return [];
    const min = Math.min(...days.map(day => day.low));
    const max = Math.max(...days.map(day => day.high));
    const span = max - min;
    return days.map(day => {
        const [y, m, d] = day.date.split('-').map(Number);
        return {
            ...day,
            label: day.date === today ? '今天' : WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()],
            left: span > 0 ? ((day.low - min) / span) * 100 : 0,
            width: span > 0 ? ((day.high - day.low) / span) * 100 : 100,
        };
    });
}

/** 静态预览用的示例天气，以 now 为基准往后排。 */
export function previewWeather(now: number): WeatherForecast {
    const hour = 3_600_000;
    const start = Math.ceil(now / hour) * hour;
    const offset = -new Date(now).getTimezoneOffset() * 60;
    const temps = [21, 22, 22, 20, 18, 17];
    const icons = ['02d', '01d', '01d', '03d', '04d', '10d'];
    const lows = [15, 14, 16, 13, 12], highs = [23, 25, 21, 19, 22];
    const dailyIcons = ['02d', '01d', '10d', '04d', '01d'];
    return {
        city: '上海', temp: 21, description: '多云', icon: '02d', high: 23, low: 15,
        hourly: temps.map((temp, index) => ({ time: start + index * hour, temp, icon: icons[index] })),
        daily: lows.map((low, index) => ({ date: cityDateKey(now + index * 24 * hour, offset), low, high: highs[index], icon: dailyIcons[index] })),
        utcOffsetSec: offset,
        source: 'open-meteo',
    };
}
