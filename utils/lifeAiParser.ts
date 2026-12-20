import type { APIConfig } from '../types';
import type { ApiCallMeta } from './apiCallLog';
import { resolveEffectiveSlot } from './apiSlots';
import { extractContent, safeFetchJson } from './safeApi';
import { resolveVisionApiEndpoint } from './visionApi';

export function extractLooseJson<T = Record<string, any>>(raw: string): T | null {
    if (!raw || typeof raw !== 'string') return null;
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = (fenced ? fenced[1] : raw).trim();
    const startObj = candidate.indexOf('{');
    const startArr = candidate.indexOf('[');
    const start = startObj >= 0 && startArr >= 0 ? Math.min(startObj, startArr) : Math.max(startObj, startArr);
    if (start < 0) return null;
    const openChar = candidate[start];
    const closeChar = openChar === '[' ? ']' : '}';
    const end = candidate.lastIndexOf(closeChar);
    if (end <= start) return null;
    const slice = candidate.slice(start, end + 1).replace(/,\s*([}\]])/g, '$1');
    try {
        return JSON.parse(slice) as T;
    } catch {
        return null;
    }
}

const isLocalEndpoint = (url: string): boolean => {
    try {
        const h = new URL(url).hostname.toLowerCase();
        return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '0.0.0.0' || h.endsWith('.local') || h.endsWith('.invalid');
    } catch {
        return false;
    }
};

export interface EffectiveLifeAiEndpoint {
    baseUrl: string;
    apiKey: string;
    model: string;
    apiType?: APIConfig['apiType'];
    stream?: boolean;
}

export function resolveLifeAiEndpoint(apiConfig: APIConfig, needsVision: boolean): EffectiveLifeAiEndpoint {
    if (needsVision) {
        const vision = resolveVisionApiEndpoint(apiConfig.visionApi);
        if (vision) {
            return {
                baseUrl: vision.baseUrl.trim().replace(/\/+$/, ''),
                apiKey: vision.apiKey.trim(),
                model: vision.model.trim(),
                apiType: vision.apiType,
                stream: vision.stream ?? false,
            };
        }
    }
    const dialogue = resolveEffectiveSlot(apiConfig);
    const baseUrl = (dialogue?.baseUrl || apiConfig.baseUrl || '').trim().replace(/\/+$/, '');
    const model = (dialogue?.model || apiConfig.model || '').trim();
    const apiKey = (dialogue?.apiKey ?? apiConfig.apiKey ?? '').trim();
    if (!baseUrl || !model || (!apiKey && !isLocalEndpoint(baseUrl))) {
        throw new Error(needsVision
            ? '请先在「设置 → API 配置」填写识图 API 或支持看图的主对话模型'
            : '请先在「设置 → API 配置」配置可用的对话模型');
    }
    return {
        baseUrl,
        apiKey,
        model,
        apiType: dialogue?.apiType ?? apiConfig.apiType,
        stream: dialogue?.stream ?? false,
    };
}

export async function callLifeAiCompletion(opts: {
    apiConfig: APIConfig;
    needsVision: boolean;
    purpose: string;
    prompt: string;
    imageUrls?: string[];
    timeoutMs?: number;
}): Promise<string> {
    const endpoint = resolveLifeAiEndpoint(opts.apiConfig, opts.needsVision);
    if (endpoint.model.startsWith('fake/')) {
        return buildFakeLifeAiReply(opts.purpose, opts.prompt);
    }
    const callMeta: ApiCallMeta = {
        appName: '生活记录',
        purpose: opts.purpose,
    };
    const images = (opts.imageUrls || []).filter(Boolean);
    const content = images.length > 0
        ? [
            { type: 'text', text: opts.prompt },
            ...images.map(url => ({ type: 'image_url', image_url: { url } })),
        ]
        : opts.prompt;

    const data = await safeFetchJson(`${endpoint.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${endpoint.apiKey || 'sk-none'}`,
            ...(endpoint.apiType === 'anthropic' ? { 'x-sully-api-type': 'anthropic' } : {}),
        },
        body: JSON.stringify({
            model: endpoint.model,
            messages: [{ role: 'user', content }],
            temperature: 0.2,
            max_tokens: 1400,
            stream: endpoint.stream ?? false,
        }),
        __sullyMeta: { ...callMeta, slotStream: endpoint.stream ?? false },
    } as RequestInit, 1, opts.timeoutMs ?? 60_000, callMeta);

    const text = extractContent(data).trim();
    if (!text) throw new Error('模型未返回有效内容，请稍后重试');
    return text;
}

function buildFakeLifeAiReply(purpose: string, prompt: string): string {
    if (purpose !== '运动健康截图识别') {
        // 生活记录里现在只有手环识图会走 AI；未知用途回空对象，别把别的样例数据当识别结果
        return JSON.stringify({});
    }
    const today = prompt.match(/默认日期：(\d{4}-\d{2}-\d{2})/)?.[1] || '2026-12-02';
    return JSON.stringify({
        date: today,
        sourceApp: '运动手环',
        steps: 7420,
        activeKcal: 325,
        exerciseMinutes: 36,
        activityName: '快走与日常活动',
    });
}

export interface ParsedBandSummary {
    date: string;
    sourceApp?: string;
    steps?: number;
    activeKcal?: number;
    exerciseMinutes?: number;
    activityName?: string;
}

export async function parseBandScreenshotWithAi(opts: {
    imageUrl: string;
    today: string;
    apiConfig: APIConfig;
}): Promise<ParsedBandSummary> {
    if (!opts.imageUrl) throw new Error('请先选择手环或健康 App 的截图');
    const prompt = `请识别这张运动手环 / 健康 App 截图中的数据（兼容小米运动健康、华为运动健康、Apple 健身/健康、Zepp、Keep、三星健康等）。
默认日期：${opts.today}（若截图中明确显示了具体年月日则换算为 YYYY-MM-DD，否则使用默认日期）。
只提取画面中真实可见的指标，画面中没有的字段填 null。
请严格只输出一个 JSON 对象：
{
  "date": "YYYY-MM-DD",
  "sourceApp": "识别到的来源名称或运动手环",
  "steps": 步数整数或null,
  "activeKcal": 活动消耗千卡整数或null,
  "exerciseMinutes": 锻炼分钟数整数或null,
  "activityName": "若为单次运动截图则填运动名称（如室内骑行/跑步），日常圆环填null"
}`;

    const raw = await callLifeAiCompletion({
        apiConfig: opts.apiConfig,
        needsVision: true,
        purpose: '运动健康截图识别',
        prompt,
        imageUrls: [opts.imageUrl],
    });
    const parsed = extractLooseJson<Record<string, any>>(raw);
    if (!parsed) throw new Error('未能从截图中识别出结构化健康数据，请确认截图清晰');

    const positiveInt = (v: unknown, max: number): number | undefined => {
        const n = Math.round(Number(v));
        return Number.isFinite(n) && n > 0 && n <= max ? n : undefined;
    };
    const validDate = typeof parsed.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.date.trim())
        ? parsed.date.trim()
        : opts.today;

    return {
        date: validDate,
        sourceApp: typeof parsed.sourceApp === 'string' && parsed.sourceApp.trim() ? parsed.sourceApp.trim().slice(0, 30) : '运动手环',
        steps: positiveInt(parsed.steps, 200000),
        activeKcal: positiveInt(parsed.activeKcal, 20000),
        exerciseMinutes: positiveInt(parsed.exerciseMinutes, 1440),
        activityName: typeof parsed.activityName === 'string' && parsed.activityName.trim() ? parsed.activityName.trim().slice(0, 40) : undefined,
    };
}
