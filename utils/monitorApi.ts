import type { APIConfig, CharacterProfile, DialogueApiConfig } from '../types';
import { isBlankApiSlot, resolveEffectiveSlot } from './apiSlots';
import { pickDialogueApi, resolveDialogueApi } from './characterApi';

export const MONITOR_API_STORAGE_KEY = 'monitor_api';
export const MONITOR_API_CHANGED_EVENT = 'monitor-api-changed';

function readStorage(): Storage | null {
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
        return null;
    }
}

/** 读取监控独立 API 原始槽位，保留 presetId / presetFp 供设置面板展示绑定态。 */
export function getRawMonitorApiSlot(): DialogueApiConfig | null {
    const store = readStorage();
    if (!store) return null;
    try {
        const raw = store.getItem(MONITOR_API_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<DialogueApiConfig> | null;
        if (!parsed || isBlankApiSlot(parsed)) return null;
        return pickDialogueApi(parsed as DialogueApiConfig);
    } catch {
        return null;
    }
}

/** 监控 App 独立 API（实时解析所绑预设最新值）；null 表示跟随角色与全局。 */
export function getMonitorApi(): APIConfig | null {
    const resolved = resolveEffectiveSlot(getRawMonitorApiSlot());
    return resolved?.baseUrl ? (resolved as APIConfig) : null;
}

export function setMonitorApi(config: DialogueApiConfig | APIConfig | null | undefined): void {
    const store = readStorage();
    try {
        if (!store) return;
        if (!config || isBlankApiSlot(config)) {
            store.removeItem(MONITOR_API_STORAGE_KEY);
        } else {
            const picked = pickDialogueApi(config as DialogueApiConfig);
            if (!picked.baseUrl) store.removeItem(MONITOR_API_STORAGE_KEY);
            else store.setItem(MONITOR_API_STORAGE_KEY, JSON.stringify(picked));
        }
        if (typeof window !== 'undefined') {
            try { window.dispatchEvent(new CustomEvent(MONITOR_API_CHANGED_EVENT)); } catch { /* 无事件环境忽略 */ }
        }
    } catch { /* localStorage may be unavailable in private/restricted contexts */ }
}

/**
 * 解析监控请求此刻使用的 API，每次调用实时读取槽位与预设：
 * 监控独立 API → 角色独立 API → 全局主对话 API。
 */
export function resolveMonitorAppApi(
    globalApi: APIConfig,
    character?: Pick<CharacterProfile, 'dialogueApi'> | null,
): APIConfig {
    return resolveDialogueApi(globalApi, character, getRawMonitorApiSlot());
}
