/**
 * 日常记忆提取走云端那条路（MVP）：
 *   本机拼好和直连一模一样的请求 → 交给云端代跑 → 结果先放进「待处理」→ 下一次提取前在本机入库。
 *
 * 云端只调模型；解析、向量化、写库、推水位、自动归档、副作用都在这里做，因为分发队列里
 * 不能等向量请求。没处理成的留在「待处理」，下一次任何路径开始提取前先处理它，模型的钱不用再付一次。
 * 处理中途页面被杀也可以从头再来：记忆 id 由任务编号定，重复入库是覆盖。
 */

import type { Message } from '../../types';
import { readStoredMemoryLightLlm } from '../apiSlots';
import { clearCloudGenPending, readCloudGenPending, writeCloudGenPending } from '../cloudGen/pending';
import { getCloudGenJob } from '../cloudGen/registry';
import type { CloudGenJobRecord, CloudGenResultInfo } from '../cloudGen/types';
import { DB } from '../db';
import { getVoiceTranscript } from '../messageFormat';
import { persistAutoArchiveResult } from './autoArchive';
import { MemoryNodeDB } from './db';
import {
    parseExtractionResponse,
    type BufferExtractionResult,
    type ExtractionRequest,
} from './extraction';
import {
    advanceProcessedWaterline,
    getReliableMemoryPalaceHighWaterMark,
} from './highWaterMark';
import {
    applyMemorySideEffects,
    buildAutoArchiveFragments,
    getEmbeddingConfig,
    getRemoteVectorConfig,
    lockMemoryForTurnRevision,
    resolveMemoryPalaceLlm,
    type LightLLMConfig,
} from './pipeline';
import { loadRangeMessageContents } from './rangeMessagePage';
import type { MemoryNode } from './types';
import { vectorizeAndStore } from './vectorStore';

const PURPOSE = 'memory-extract' as const;
const HEADER = '🏰 [提取:云端]';

/** 云端那份入库完成（detail：charId / charName / stored）。本机提取的完成提示由调用方按进度文字弹。 */
export const MEMORY_EXTRACTION_STORED_EVENT = 'memory-palace-extraction-stored';

/** 自动提取失败后这么久之内不再自动上云，直接回退本机提取（避免每轮回复都扣费）。 */
export const EXTRACTION_CLOUD_BACKOFF_MS = 30 * 60_000;
const cloudBackoffUntil = new Map<string, number>();

export const isCloudExtractionBackedOff = (charId: string): boolean =>
    (cloudBackoffUntil.get(charId) ?? 0) > Date.now();

export const markCloudExtractionBackoff = (charId: string): void => {
    cloudBackoffUntil.set(charId, Date.now() + EXTRACTION_CLOUD_BACKOFF_MS);
};

export const clearCloudExtractionBackoff = (charId: string): void => {
    cloudBackoffUntil.delete(charId);
};

/** 交任务时存进登记表的现场。落地后登记随即删掉，所以跟着正文一起搬进「待处理」。不存消息和记忆的正文。 */
export interface ExtractionCloudContext {
    charName: string;
    userName: string;
    /** 读缓冲区时的水位；入库前对不上就说明这批消息已经被别处处理过 */
    waterline: number;
    /** 这份请求覆盖的消息，按顺序 */
    messageIds: number[];
    /** 上面这些消息的内容指纹 */
    messagesKey: string;
    /** O 编号对应的旧记忆 id */
    relatedIds: string[];
    /** P 编号对应的便利贴，key 是交任务时的 memoryEditKey 指纹：之后被用户改过的不摘 */
    pinned: { id: string; key: string }[];
    includeEntities: boolean;
    linkDates: boolean;
}

export interface PendingExtraction {
    jobId: string;
    content: string;
    finishReason?: string;
    /** 结果到达的时间，只用于日志 */
    resultAt: number;
    context: ExtractionCloudContext;
    /** 入库失败过几次 */
    failures?: number;
}

/** 入库连着失败这么多次就放弃这份结果。 */
const MAX_STORE_FAILURES = 5;

/** 只取用户能改的内容；元数据变化不算改过。 */
const messagesKeyOf = (messages: Message[]): string => {
    const text = JSON.stringify(messages.map(m => [
        m.id, m.timestamp, m.role, m.type, m.content,
        m.type === 'voice' ? getVoiceTranscript(m) : '',
    ]));
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
};

const pinnedKeyOf = (node: MemoryNode): string => {
    const text = JSON.stringify([node.content, node.pinnedUntil]);
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
};

// ─── 提交 ─────────────────────────────────────────────

/** 交一次提取。返回 true = 已在云端跑（刚交的，或原来就有一份），本机这一轮到此为止；false = 照常在本机提取。 */
export async function submitExtractionToCloud({ request, pinnedNodes, charName, userName, llmConfig, waterline, snapshotAt }: {
    request: ExtractionRequest;
    /** 与 request.parse.pinnedMemories 同一批、同一顺序 */
    pinnedNodes: MemoryNode[];
    charName: string;
    userName: string;
    llmConfig: LightLLMConfig;
    waterline: number;
    snapshotAt: number;
}): Promise<boolean> {
    const { charId, messages, relatedMemories, includeEntities, linkDates } = request.parse;
    if (isCloudExtractionBackedOff(charId)) return false;
    const { trySubmitCloudGeneration } = await import('../cloudGen/submit');
    const outcome = await trySubmitCloudGeneration({
        purpose: PURPOSE,
        char: { id: charId, name: charName },
        messages: request.messages,
        params: request.params,
        api: { baseUrl: llmConfig.baseUrl, apiKey: llmConfig.apiKey, model: llmConfig.model },
        apiMeta: { appId: 'memorypalace', appName: '记忆宫殿', charId, charName, purpose: '记忆提取' },
        snapshotAt,
        context: {
            charName, userName, waterline,
            messageIds: messages.map(m => m.id),
            messagesKey: messagesKeyOf(messages),
            relatedIds: (relatedMemories ?? []).map(m => m.id),
            pinned: pinnedNodes.map(node => ({ id: node.id, key: pinnedKeyOf(node) })),
            includeEntities, linkDates,
        } satisfies ExtractionCloudContext,
    }).catch(error => {
        console.warn(`${HEADER} 交云端出错，改在本机提取`, error);
        return null;
    });
    if (outcome) return outcome.route !== 'local';
    // 交到一半出错时登记可能已经写下：那份按在飞算，本机不再提取第二遍。
    return getCloudGenJob(charId, PURPOSE)?.status === 'running';
}

// ─── 落地 ─────────────────────────────────────────────

/** 落地函数用：把结果放进「待处理」。写不进去会抛出，结果不销账、下次上线再落。 */
export function stashExtractionResult(content: string, finishReason: string | undefined, record: CloudGenJobRecord, info: CloudGenResultInfo): void {
    writeCloudGenPending(PURPOSE, record.charId, {
        jobId: record.jobId, content, finishReason, resultAt: info.createdAt ?? Date.now(), context: record.context as ExtractionCloudContext,
    } satisfies PendingExtraction);
}

/**
 * 把「待处理」的那份入库。返回 false = 还没处理成（锁被占、向量接口不通、读写库出错），那份留着；
 * 没有待处理、已入库、或判定作废都返回 true。
 */
export async function settlePendingExtraction(charId: string): Promise<boolean> {
    if (!readCloudGenPending<PendingExtraction>(PURPOSE, charId)) return true;
    return typeof navigator !== 'undefined' && navigator.locks?.request
        ? navigator.locks.request(`sully-memory-extract-cloud:${charId}`, () => settleLocked(charId))
        : settleLocked(charId);
}

async function settleLocked(charId: string): Promise<boolean> {
    const pending = readCloudGenPending<PendingExtraction>(PURPOSE, charId);
    if (!pending) return true;
    const unlock = lockMemoryForTurnRevision(charId);
    if (!unlock) return false;
    try {
        await storePending(charId, pending);
        return true;
    } catch (error) {
        const failures = (pending.failures ?? 0) + 1;
        if (failures >= MAX_STORE_FAILURES) {
            clearCloudGenPending(PURPOSE, charId);
            markCloudExtractionBackoff(charId);
            console.error(`${HEADER} 提取结果连续 ${failures} 次没能入库，已放弃，下一轮重新提取（job ${pending.jobId}）`, error);
            return true;
        }
        writeCloudGenPending(PURPOSE, charId, { ...pending, failures });
        console.warn(`${HEADER} 结果没能入库，留着下次再处理（job ${pending.jobId}，第 ${failures} 次）`, error);
        return false;
    } finally {
        unlock();
    }
}

/** 正常返回时「待处理」已清掉；抛错时原样留着。调用方持锁。 */
async function storePending(charId: string, { jobId, content, finishReason, resultAt, context }: PendingExtraction): Promise<void> {
    const done = () => clearCloudGenPending(PURPOSE, charId);
    const discard = (reason: string) => {
        done();
        console.warn(`${HEADER} 丢弃一份提取结果：${reason}（job ${jobId}，${new Date(resultAt).toISOString()} 返回）`);
    };

    const { charName, userName, messageIds } = context;
    const char = await DB.getCharacter(charId);
    if (!char) return discard('角色已不存在');
    if (!char.memoryPalaceEnabled) return discard('记忆宫殿已关闭');
    const lastId = messageIds[messageIds.length - 1];
    if (lastId === undefined) return discard('上下文损坏');
    const waterline = await getReliableMemoryPalaceHighWaterMark(charId);
    // 水位正好停在这批末尾，可能是上次推进完水位就被打断，等解析出记忆 id 再认。
    const maybeStored = waterline === lastId;
    if (waterline !== context.waterline && !maybeStored) return discard('处理进度已变化');
    const covered = new Set(messageIds);
    const messages = (await loadRangeMessageContents(charId, messageIds[0], lastId)).filter(m => covered.has(m.id));
    if (messages.length !== messageIds.length || messagesKeyOf(messages) !== context.messagesKey) return discard('原文已被删改');

    const embeddingConfig = getEmbeddingConfig((char as { embeddingConfig?: unknown }).embeddingConfig);
    if (!embeddingConfig) throw new Error('未配置向量 API');

    let extraction: BufferExtractionResult;
    try {
        extraction = parseExtractionResponse({ choices: [{ message: { content }, finish_reason: finishReason }] }, {
            charId,
            messages,
            relatedMemories: context.relatedIds.map(id => ({ id, room: '', content: '' })),
            pinnedMemories: context.pinned.map(p => ({ id: p.id, content: '' })),
            includeEntities: context.includeEntities,
            linkDates: context.linkDates,
            memoryId: index => `mn_${jobId}_${index}`,
        });
    } catch (error) {
        done();
        markCloudExtractionBackoff(charId);
        console.warn(`${HEADER} 云端提取结果不合格，已放弃这份结果（job ${jobId}）`, error);
        return;
    }

    const loadNodes = async (ids: string[]) =>
        (await Promise.all(ids.map(id => MemoryNodeDB.getById(id)))).filter((node): node is MemoryNode => !!node);

    let stored = extraction.memories.length;
    let skipped = 0;
    if (maybeStored) {
        if (extraction.memories.length > 0 && (await loadNodes(extraction.memories.map(m => m.id))).length === 0) {
            return discard('处理进度已变化');
        }
    } else if (extraction.memories.length > 0) {
        const pinnedKeys = new Map(context.pinned.map(p => [p.id, p.key]));
        const unpinNodes = (await loadNodes(extraction.unpinIds)).filter(node => pinnedKeyOf(node) === pinnedKeys.get(node.id));
        // skipDedup 与本机日常提取相同：水位保证不重复处理，按语义去重会误伤不同时间的相似经历。
        ({ stored, skipped } = await vectorizeAndStore(extraction.memories, embeddingConfig, getRemoteVectorConfig(), { skipDedup: true }));
        if (stored === 0) {
            // 回了内容却没有一条能用的不推进水位，隔一段再试。
            done();
            markCloudExtractionBackoff(charId);
            return;
        }
        for (const node of unpinNodes) {
            node.pinnedUntil = null;
            await MemoryNodeDB.save(node);
        }
    }

    const storedNodes = extraction.memories.length > 0 ? await loadNodes(extraction.memories.map(m => m.id)) : [];
    if (!maybeStored) await advanceProcessedWaterline(charId, lastId);
    const autoArchive = buildAutoArchiveFragments(storedNodes, lastId, true);
    await persistAutoArchiveResult(charId, { stored, skipped, memories: [], batches: [], autoArchive });
    clearCloudExtractionBackoff(charId);
    done();
    console.log(`${HEADER} 入库 ${stored} 条记忆，水位 ${context.waterline} → ${lastId}（job ${jobId}）`);
    if (stored > 0 && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(MEMORY_EXTRACTION_STORED_EVENT, { detail: { charId, charName, stored } }));
    }

    if (extraction.memories.length === 0 && extraction.corrections.length === 0) return;
    // 旧记忆在等结果期间可能被删：指向它们的关联不要了，否则会建出只有一条的事件盒。
    const aliveIds = new Set((await loadNodes(context.relatedIds)).map(node => node.id));
    const goneIds = new Set(context.relatedIds.filter(id => !aliveIds.has(id)));
    await applyMemorySideEffects(
        charId, charName, extraction.memories,
        extraction.crossTimeLinks.filter(link => !goneIds.has(link.existingMemoryId)),
        extraction.eventBoxHints, extraction.corrections,
        embeddingConfig, resolveMemoryPalaceLlm(readStoredMemoryLightLlm()), userName,
    );
}
