// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    submit: vi.fn(),
    advance: vi.fn(async () => {}),
    waterline: vi.fn(async () => 0),
    persistArchive: vi.fn(async () => {}),
    sideEffects: vi.fn(async () => {}),
    vectorize: vi.fn(async () => ({ stored: 0, skipped: 0 })),
}));

vi.mock('../cloudGen/submit', () => ({ trySubmitCloudGeneration: h.submit }));
vi.mock('./highWaterMark', () => ({
    getReliableMemoryPalaceHighWaterMark: h.waterline,
    advanceProcessedWaterline: h.advance,
}));
vi.mock('./autoArchive', () => ({ persistAutoArchiveResult: h.persistArchive }));
vi.mock('./vectorStore', () => ({ vectorizeAndStore: h.vectorize }));
vi.mock('./pipeline', () => ({
    getEmbeddingConfig: () => ({ baseUrl: 'https://embed.example', apiKey: 'k', model: 'm' }),
    getRemoteVectorConfig: () => undefined,
    lockMemoryForTurnRevision: () => () => {},
    resolveMemoryPalaceLlm: (config: unknown) => config,
    applyMemorySideEffects: h.sideEffects,
    buildAutoArchiveFragments: () => null,
}));

import { readCloudGenPending, writeCloudGenPending } from '../cloudGen/pending';
import { DB } from '../db';
import { buildExtractionRequest, parseExtractionResponse } from './extraction';
import {
    clearCloudExtractionBackoff,
    isCloudExtractionBackedOff,
    markCloudExtractionBackoff,
    settlePendingExtraction,
    stashExtractionResult,
    submitExtractionToCloud,
    type ExtractionCloudContext,
    type PendingExtraction,
} from './extractionCloud';
import { lander } from '../cloudGen/landers/memoryExtract';

const PURPOSE = 'memory-extract';
const message = (id: number, content = '今天去了公园'): any => ({ id, charId: 'c1', role: 'user', type: 'text', content, timestamp: 1000 + id });
const request = (messages = [message(1), message(2)]) => buildExtractionRequest(messages, 'c1', '阿澈', '人设', '小明');

beforeEach(async () => {
    vi.clearAllMocks();
    localStorage.clear();
    clearCloudExtractionBackoff('c1');
    await DB.saveCharacter({ id: 'c1', name: '阿澈', memoryPalaceEnabled: true } as any);
});

describe('请求与解析（本机/云端共用）', () => {
    it('请求带着提示词、参数和解析现场', () => {
        const req = request();
        expect(req.messages[0].content).toContain('提取值得记住的记忆');
        expect(req.messages[0].content).toContain('对话内容');
        expect(req.messages[1].content).toContain('今天去了公园');
        expect(req.params).toEqual({ temperature: 0.4, max_tokens: 12000, stream: false });
        expect(req.parse.messages.map(m => m.id)).toEqual([1, 2]);
    });

    it('解析按任务号定记忆 id，重复落地不会重复入库', () => {
        const req = request();
        const response = { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify([{ content: '和小明去了公园', room: 'park', importance: 4, mood: 'happy', tags: ['散步'], date: '2026-01-02' }]) } }] };
        const parsed = parseExtractionResponse(response, { ...req.parse, memoryId: i => `mn_job_${i}` });
        expect(parsed.memories.map(m => m.id)).toEqual(['mn_job_0']);
        expect(parsed.memories[0].content).toContain('去了公园');
    });

    it('截断或不是 JSON 就抛错，交给调用方回退', () => {
        const ctx = request().parse;
        expect(() => parseExtractionResponse({ choices: [{ finish_reason: 'length', message: { content: '[]' } }] }, ctx)).toThrow('截断');
        expect(() => parseExtractionResponse({ choices: [{ finish_reason: 'stop', message: { content: '我记不住' } }] }, ctx)).toThrow('未返回有效 JSON');
    });
});

describe('提交', () => {
    const base = () => ({
        request: request(),
        pinnedNodes: [{ id: 'p1', content: '便利贴内容', pinnedUntil: 999999 }] as any,
        charName: '阿澈', userName: '小明',
        llmConfig: { baseUrl: 'https://api.example', apiKey: 'sk', model: 'm' },
        waterline: 0, snapshotAt: 123,
    });

    it('本机路线返回 false；云端/在飞返回 true，并把现场交给云端', async () => {
        h.submit.mockResolvedValueOnce({ route: 'local' });
        await expect(submitExtractionToCloud(base())).resolves.toBe(false);
        h.submit.mockResolvedValueOnce({ route: 'cloud' });
        await expect(submitExtractionToCloud(base())).resolves.toBe(true);
        h.submit.mockResolvedValueOnce({ route: 'busy' });
        await expect(submitExtractionToCloud(base())).resolves.toBe(true);
        const call = h.submit.mock.calls[1][0];
        expect(call).toMatchObject({ purpose: PURPOSE, snapshotAt: 123 });
        expect(call.context).toMatchObject({ waterline: 0, messageIds: [1, 2], relatedIds: [] });
        expect(call.context.pinned).toEqual([{ id: 'p1', key: expect.any(String) }]);
        expect(call.context).not.toHaveProperty('messages');
    });

    it('失败退避期间不再上云，直接本机回退', async () => {
        markCloudExtractionBackoff('c1');
        expect(isCloudExtractionBackedOff('c1')).toBe(true);
        await expect(submitExtractionToCloud(base())).resolves.toBe(false);
        expect(h.submit).not.toHaveBeenCalled();
        clearCloudExtractionBackoff('c1');
        expect(isCloudExtractionBackedOff('c1')).toBe(false);
    });
});

describe('落地', () => {
    const context = (over: Partial<ExtractionCloudContext> = {}): ExtractionCloudContext => ({
        charName: '阿澈', userName: '小明', waterline: 0, messageIds: [1, 2], messagesKey: 'any',
        relatedIds: [], pinned: [], includeEntities: false, linkDates: false, ...over,
    });
    const stash = (content: string, ctx: ExtractionCloudContext, jobId = 'job1') => {
        stashExtractionResult(content, 'stop', { jobId, charId: 'c1', purpose: PURPOSE, context: ctx } as any, { createdAt: 100 } as any);
    };

    it('落地只存待处理，由后续入库；失败时清掉并退避', async () => {
        const record = { jobId: 'job1', charId: 'c1', purpose: PURPOSE, context: context() } as any;
        const outcome = await lander.land({ choices: [{ message: { content: '[]' }, finish_reason: 'stop' }] } as any, record, { createdAt: 100 } as any);
        expect(outcome).toBe('landed');
        expect(readCloudGenPending<PendingExtraction>(PURPOSE, 'c1')).toMatchObject({ jobId: 'job1', content: '[]', context: { messageIds: [1, 2] } });
        await lander.onFailed?.(record, { code: 'network', message: 'x' });
        expect(readCloudGenPending(PURPOSE, 'c1')).toBeNull();
        expect(isCloudExtractionBackedOff('c1')).toBe(true);
    });

    it('角色不存在、关闭记忆宫殿、水位或原文变了都丢弃', async () => {
        stash('[]', context({ messageIds: [999, 1000] }));
        h.waterline.mockResolvedValue(0);
        await expect(settlePendingExtraction('c1')).resolves.toBe(true);
        expect(readCloudGenPending(PURPOSE, 'c1')).toBeNull();
        expect(h.advance).not.toHaveBeenCalled();

        await DB.saveCharacter({ id: 'c2', name: '关闭', memoryPalaceEnabled: false } as any);
        writeCloudGenPending(PURPOSE, 'c2', { jobId: 'j', content: '[]', resultAt: 1, context: context() });
        await expect(settlePendingExtraction('c2')).resolves.toBe(true);
        expect(readCloudGenPending(PURPOSE, 'c2')).toBeNull();

        stash('[]', context());
        h.waterline.mockResolvedValue(5);
        await expect(settlePendingExtraction('c1')).resolves.toBe(true);
        expect(readCloudGenPending(PURPOSE, 'c1')).toBeNull();
    });

    it('原文对得上就推进水位、写自动归档并清掉待处理；没有记忆时不向量化', async () => {
        const m1 = await DB.saveMessage({ charId: 'c1', role: 'user', type: 'text', content: '今天去了公园', timestamp: 1001 });
        const m2 = await DB.saveMessage({ charId: 'c1', role: 'assistant', type: 'text', content: '好玩吗', timestamp: 1002 });
        const req = request([
            { ...message(m1, '今天去了公园'), timestamp: 1001 },
            { ...message(m2, '好玩吗'), role: 'assistant', timestamp: 1002 },
        ]);
        // 通过真实提交拿到与生产一致的现场（含消息指纹）
        h.submit.mockResolvedValueOnce({ route: 'cloud' });
        await submitExtractionToCloud({
            request: req, pinnedNodes: [], charName: '阿澈', userName: '小明',
            llmConfig: { baseUrl: 'https://api.example', apiKey: 'sk', model: 'm' }, waterline: 0, snapshotAt: 1,
        });
        const realCtx = h.submit.mock.calls.at(-1)![0].context as ExtractionCloudContext;
        writeCloudGenPending(PURPOSE, 'c1', { jobId: 'job1', content: '[]', finishReason: 'stop', resultAt: 1, context: realCtx });
        h.waterline.mockResolvedValue(0);
        await expect(settlePendingExtraction('c1')).resolves.toBe(true);
        expect(h.vectorize).not.toHaveBeenCalled();
        expect(h.advance).toHaveBeenCalledWith('c1', m2);
        expect(h.persistArchive).toHaveBeenCalledWith('c1', expect.objectContaining({ stored: 0 }));
        expect(readCloudGenPending(PURPOSE, 'c1')).toBeNull();
    });
});
