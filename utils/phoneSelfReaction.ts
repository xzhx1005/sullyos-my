import type { APIConfig, CharacterProfile, GroupProfile, RealtimeConfig, UserProfile } from '../types';
import { DB } from './db';
import { runLocalProactiveTurn } from './awayMessage';
import { trackEvent } from './analytics';
import { buildSelfSendReactionInstruction, clearSelfPending, shouldReactNow } from './phoneSelfChat';

/**
 * 查手机 · 代发反应：用户离开查手机 App 后，让角色发现自己手机被拿去用过，主动私聊一条。
 *
 * 走本地主动生成（utils/awayMessage.ts 的 runLocalProactiveTurn），和离开后消息共用同一套
 * 提示词模板、模型参数、标签二回连与情绪评估；这一轮不带任何工具。
 * 页面被冻或生成失败时 pending 留在角色 phoneState 里，下次打开页面补发。
 */
export interface PhoneSelfReactionDeps {
    getCharacters: () => CharacterProfile[];
    getApiConfig: () => APIConfig;
    getUserProfile: () => UserProfile | null | undefined;
    getGroups: () => GroupProfile[];
    getRealtimeConfig: () => RealtimeConfig;
    updateCharacter: (id: string, updater: (prev: CharacterProfile) => Partial<CharacterProfile>) => unknown;
    /** 用户又打开了查手机：这一轮作废，等他下次离开再发现。 */
    isPhoneOpen: () => boolean;
    /** 正在和这个角色见面 / 通话时不插话。 */
    isBusyWith?: (charId: string) => boolean;
}

/** 同一角色同时只跑一轮，避免退出事件和 visibilitychange 一起触发时生成两次。 */
const running = new Set<string>();
const retryAfter = new Map<string, number>();
const FAILURE_COOLDOWN_MS = 10 * 60_000;

export const runPendingPhoneSelfReactions = async (deps: PhoneSelfReactionDeps): Promise<void> => {
    const user = deps.getUserProfile();
    if (!user?.name) return;
    const now = Date.now();
    for (const char of deps.getCharacters()) {
        const pending = char.phoneState?.selfSend?.pending;
        if (!pending || !pending.messageIds.length) continue;
        if (running.has(char.id) || (retryAfter.get(char.id) ?? 0) > now) continue;
        if (!shouldReactNow(char.phoneState?.selfSend, now)) continue;
        if (deps.isPhoneOpen() || deps.isBusyWith?.(char.id)) continue;

        running.add(char.id);
        const batchId = pending.batchId;
        const messageIds = [...pending.messageIds];
        try {
            const sent = await runLocalProactiveTurn(char, {
                apiConfig: deps.getApiConfig(),
                userProfile: user,
                groups: deps.getGroups(),
                realtimeConfig: deps.getRealtimeConfig(),
                hint: buildSelfSendReactionInstruction({ userName: user.name, texts: pending.texts }),
                purpose: '查手机代发反应',
                meta: { phoneSelfReaction: true, phoneSelfBatchId: batchId },
                place: text => [{ text, at: Date.now() }],
                // 生成期间用户又打开查手机继续发：这一轮作废，攒到下一次退出一起交代。
                stillWanted: async () => {
                    if (deps.isPhoneOpen() || deps.isBusyWith?.(char.id)) return false;
                    const latest = deps.getCharacters().find(c => c.id === char.id);
                    return latest?.phoneState?.selfSend?.pending?.batchId === batchId;
                },
            });
            if (!sent) {
                retryAfter.set(char.id, Date.now() + FAILURE_COOLDOWN_MS);
                trackEvent('角色发现手机被代用', { result: 'failed' });
                continue;
            }
            const reactedAt = Date.now();
            trackEvent('角色发现手机被代用', { result: 'sent' });
            deps.updateCharacter(char.id, prev => ({
                phoneState: {
                    ...prev.phoneState,
                    records: prev.phoneState?.records || [],
                    selfSend: clearSelfPending(prev.phoneState?.selfSend, batchId, reactedAt),
                },
            }));
            // 角色已经发现过，这几条降级成普通消息：后续上下文不再反复提「不是我发的」。
            for (const id of messageIds) {
                await DB.updateMessageMetadata(id, prev => ({
                    ...prev,
                    phoneSelfSent: { ...(prev?.phoneSelfSent || {}), reactedAt },
                })).catch(() => { /* 消息可能已被删掉，降级失败不影响这一轮 */ });
            }
        } catch (error) {
            console.warn('[PhoneSelf] 代发反应生成失败', error);
            retryAfter.set(char.id, Date.now() + FAILURE_COOLDOWN_MS);
            trackEvent('角色发现手机被代用', { result: 'failed' });
        } finally {
            running.delete(char.id);
        }
    }
};
