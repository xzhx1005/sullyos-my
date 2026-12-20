import { describe, expect, it } from 'vitest';
import type { APIConfig } from '../types';
import {
    extractLooseJson,
    parseBandScreenshotWithAi,
} from './lifeAiParser';
import { DEMO_MODEL_BASE, DEMO_MODEL_ID } from './demoModel';

const demoApi: APIConfig = {
    baseUrl: DEMO_MODEL_BASE,
    apiKey: 'demo',
    model: DEMO_MODEL_ID,
};

describe('lifeAiParser', () => {
    it('extractLooseJson 兼容代码块包裹与尾逗号', () => {
        const parsed = extractLooseJson<{ a: number }>('好的：\n```json\n{"a": 42,}\n```');
        expect(parsed).toEqual({ a: 42 });
    });

    it('fake 模型下手环截图识别端到端可用', async () => {
        const band = await parseBandScreenshotWithAi({
            imageUrl: 'data:image/png;base64,AAAA',
            today: '2026-12-02',
            apiConfig: demoApi,
        });
        expect(band.date).toBe('2026-12-02');
        expect(band.steps).toBeGreaterThan(1000);
        expect(band.exerciseMinutes).toBeGreaterThan(0);
    });
});
