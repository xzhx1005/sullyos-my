import type { APIConfig, CharacterProfile, StoryTheaterEntry, UserProfile } from '../types';
import { ContextBuilder } from './context';
import { cleanExtrasReply } from './extrasReading';
import type { EmbeddingConfig, RemoteVectorConfig } from './memoryPalace/types';
import { retrieveMemories } from './memoryPalace/pipeline';
import { extractContent, safeResponseJson } from './safeApi';
import {
    buildStoryActorMemoryEnvelope,
    describeEmptyStoryCompletion,
    describeStoryApiError,
    formatActorRecentMessages,
} from './storyTheater';
import { loadStoryActorContext } from './storyTheaterReply';

/** 复用剧情的角色人设、最近原文与记忆宫殿召回；共读固定召回，不挂世界书。 */
export async function buildExtrasCompanionContext(input: {
    entry: StoryTheaterEntry;
    actor: CharacterProfile;
    maskName: string;
    userProfile: UserProfile;
    query: string;
    embedding?: EmbeddingConfig;
    remoteVectorConfig?: RemoteVectorConfig;
}): Promise<string> {
    const { entry, actor, maskName, userProfile, query, embedding, remoteVectorConfig } = input;
    const limit = Math.max(0, Math.min(500, entry.characterContextLimits[actor.id] ?? 100));
    const recent = await loadStoryActorContext(actor, entry.id, limit);
    let recalled = '';
    if (actor.memoryPalaceEnabled && embedding?.baseUrl && embedding?.apiKey) {
        try {
            const rawRecall = await retrieveMemories(
                recent,
                actor.id,
                embedding,
                actor.activeBuffs?.[0]?.name,
                actor.personalityStyle || 'emotional',
                actor.ruminationTendency ?? 0.3,
                query,
                userProfile.name,
                remoteVectorConfig,
                actor.name,
                undefined,
                { omitDates: !entry.writesToCharacterMemory || actor.timeAwarenessEnabled === false },
            );
            recalled = buildStoryActorMemoryEnvelope(actor.name, rawRecall, userProfile.name, maskName);
        } catch (error: any) {
            console.warn('[Extras] memory recall failed', error?.message || error);
        }
    }
    const core = await ContextBuilder.buildCoreContext(
        { ...actor, memoryPalaceInjection: recalled },
        userProfile,
        true,
        recalled,
        {
            skipUserProfile: true,
            skipWorldbookIds: new Set((actor.mountedWorldbooks || []).map(book => book.id)),
            headerOverride: `[番外共读者：${actor.name}]`,
        },
        { worldbookScene: 'apps.storyTheater', skipTimeAwareness: true },
    );
    return `${core}\n${formatActorRecentMessages(actor, recent, userProfile.name, maskName)}`.trim();
}

export async function requestExtrasCompletion(input: {
    apiConfig: APIConfig;
    messages: Array<{ role: string; content: string }>;
    charId?: string;
    charName?: string;
    purpose: string;
}): Promise<string> {
    const api = input.apiConfig;
    if (!api?.baseUrl || !api?.model) throw new Error('还没有配置主对话 API');
    const response = await fetch(`${api.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(api.apiKey ? { Authorization: `Bearer ${api.apiKey}` } : {}),
        },
        body: JSON.stringify({ model: api.model, messages: input.messages, stream: false }),
        __sullyMeta: {
            appId: 'date',
            appName: '见面',
            ...(input.charId ? { charId: input.charId } : {}),
            ...(input.charName ? { charName: input.charName } : {}),
            purpose: input.purpose,
        },
    } as RequestInit);
    const data = await safeResponseJson(response);
    if (!response.ok) throw new Error(describeStoryApiError(response.status, data));
    const content = cleanExtrasReply(extractContent(data));
    if (!content) throw new Error(describeEmptyStoryCompletion(data));
    return content;
}
