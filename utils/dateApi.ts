import type { APIConfig, CharacterProfile, DialogueApiConfig } from '../types';
import { isBlankApiSlot, resolveEffectiveSlot } from './apiSlots';
import { pickDialogueApi, resolveDialogueApi } from './characterApi';

export const DATE_API_STORAGE_KEY = 'date_api';
export const DATE_API_CHANGED_EVENT = 'date-api-changed';

function readStorage(): Storage | null {
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch {
        return null;
    }
}

/** 读取见面（陪伴 + 剧情共用）独立 API 原始槽位，保留 presetId / presetFp 供设置面板展示绑定态。 */
export function getRawDateApiSlot(): DialogueApiConfig | null {
    const store = readStorage();
    if (!store) return null;
    try {
        const raw = store.getItem(DATE_API_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<DialogueApiConfig> | null;
        if (!parsed || isBlankApiSlot(parsed)) return null;
        return pickDialogueApi(parsed as DialogueApiConfig);
    } catch {
        return null;
    }
}

/** 见面 App 独立 API（实时解析所绑预设最新值）；null 表示跟随默认。 */
export function getDateApi(): APIConfig | null {
    const resolved = resolveEffectiveSlot(getRawDateApiSlot());
    return resolved?.baseUrl ? (resolved as APIConfig) : null;
}

export function setDateApi(config: DialogueApiConfig | APIConfig | null | undefined): void {
    const store = readStorage();
    try {
        if (!store) return;
        if (!config || isBlankApiSlot(config)) {
            store.removeItem(DATE_API_STORAGE_KEY);
        } else {
            const picked = pickDialogueApi(config as DialogueApiConfig);
            if (!picked.baseUrl) store.removeItem(DATE_API_STORAGE_KEY);
            else store.setItem(DATE_API_STORAGE_KEY, JSON.stringify(picked));
        }
        if (typeof window !== 'undefined') {
            try { window.dispatchEvent(new CustomEvent(DATE_API_CHANGED_EVENT)); } catch { /* 无事件环境忽略 */ }
        }
    } catch { /* localStorage may be unavailable in private/restricted contexts */ }
}

/**
 * 解析见面请求此刻使用的 API，每次调用实时读取槽位与预设：
 * - 陪伴：见面独立 API → 角色独立 API → 全局主对话 API
 * - 剧情：整场多人生成不套角色 API，不传 character（见面独立 API → 全局主对话 API）
 */
export function resolveDateAppApi(
    globalApi: APIConfig,
    character?: Pick<CharacterProfile, 'dialogueApi'> | null,
): APIConfig {
    return resolveDialogueApi(globalApi, character, getRawDateApiSlot());
}
