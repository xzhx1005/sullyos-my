import { afterEach, describe, expect, it, vi } from 'vitest';
import type { APIConfig, ApiPreset } from '../types';
import { slotFromPreset } from './apiSlots';
import { getDateApi, getRawDateApiSlot, resolveDateAppApi, setDateApi } from './dateApi';

const globalApi: APIConfig = { baseUrl: 'https://global.example/v1', apiKey: 'global-key', model: 'global-model' };
const charWithApi = { dialogueApi: { baseUrl: 'https://char.example/v1', apiKey: 'char-key', model: 'char-model' } };

function stubStorage(initial: Record<string, string> = {}) {
    const values = new Map<string, string>(Object.entries(initial));
    const dispatchEvent = vi.fn();
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
    });
    vi.stubGlobal('window', { dispatchEvent });
    vi.stubGlobal('CustomEvent', class { constructor(public type: string) {} });
    return { values, dispatchEvent };
}

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('见面（陪伴 + 剧情）独立 API', () => {
    it('未设置时：陪伴跟随角色独立 API，剧情跟随全局主对话 API', () => {
        stubStorage();
        expect(getDateApi()).toBeNull();
        expect(resolveDateAppApi(globalApi, charWithApi).model).toBe('char-model');
        expect(resolveDateAppApi(globalApi, charWithApi).baseUrl).toBe('https://char.example/v1');
        expect(resolveDateAppApi(globalApi).model).toBe('global-model');
    });

    it('保存独立配置后陪伴与剧情都优先使用它，切回跟随会清空槽位', () => {
        const { dispatchEvent } = stubStorage();

        setDateApi({ baseUrl: ' https://date.example/v1/ ', apiKey: ' date-key ', model: ' date-model ' });
        expect(getRawDateApiSlot()).toMatchObject({ baseUrl: 'https://date.example/v1', apiKey: 'date-key', model: 'date-model' });
        expect(getDateApi()).toMatchObject({ baseUrl: 'https://date.example/v1', model: 'date-model' });
        expect(resolveDateAppApi(globalApi, charWithApi)).toMatchObject({ baseUrl: 'https://date.example/v1', apiKey: 'date-key', model: 'date-model' });
        expect(resolveDateAppApi(globalApi).model).toBe('date-model');
        expect(dispatchEvent).toHaveBeenCalled();

        setDateApi(null);
        expect(getRawDateApiSlot()).toBeNull();
        expect(getDateApi()).toBeNull();
        expect(resolveDateAppApi(globalApi, charWithApi).model).toBe('char-model');
        expect(resolveDateAppApi(globalApi).model).toBe('global-model');
    });

    it('绑定预设时按预设最新配置解析，不用内联旧快照', () => {
        const preset: ApiPreset = {
            id: 'meeting-preset',
            name: '见面预设',
            config: { baseUrl: 'https://preset.example/v1', apiKey: 'preset-key', model: 'preset-model' },
            createdAt: 1,
            updatedAt: 1,
        } as ApiPreset;
        const boundSlot = slotFromPreset(preset);
        const updatedPreset: ApiPreset = {
            ...preset,
            config: { ...preset.config, model: 'preset-model-v2' },
        };
        stubStorage({
            date_api: JSON.stringify(boundSlot),
            os_api_presets: JSON.stringify([updatedPreset]),
        });

        expect(resolveDateAppApi(globalApi, charWithApi)).toMatchObject({
            baseUrl: 'https://preset.example/v1',
            apiKey: 'preset-key',
            model: 'preset-model-v2',
            presetId: 'meeting-preset',
        });
        expect(resolveDateAppApi(globalApi).model).toBe('preset-model-v2');
    });
});
