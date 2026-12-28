// 授权、次数上限和「什么算用户触发」的规则。每条对应 docs/custom-apps.md「开放接口」「调模型」里的一句话。
import { describe, expect, it, vi } from 'vitest';
import { createCustomAppHost, type CustomAppHostUi, type CustomAppModelRequest } from './hostApi';
import { MEMORY_RECALL_PER_DAY_DEFAULT, MEMORY_RECALL_PER_MINUTE, MODEL_AUTO_PER_DAY_DEFAULT, MODEL_INPUT_MAX_LENGTH, MODEL_OUTPUT_MAX_TOKENS, MODEL_USER_PER_MINUTE_DEFAULT } from './limits';
import type { CustomAppGrants, CustomAppLaunch, CustomAppManifest, CustomAppPermission } from './types';

const ALL: CustomAppPermission[] = ['characters', 'user.profile', 'chat.read', 'memory.recall', 'model'];

function setup(overrides: {
  permissions?: CustomAppPermission[];
  required?: CustomAppPermission[];
  grants?: CustomAppGrants;
  ui?: Partial<CustomAppHostUi>;
  usage?: { auto: number; user: number; recall?: number; speechAuto?: number; speechUser?: number; writeAuto?: number };
  modelLimits?: { autoPerDay?: number; userPerDay?: number; userPerMinute?: number; recallPerDay?: number; speechAutoPerDay?: number; speechUserPerDay?: number; speechUserPerMinute?: number };
  purposes?: CustomAppManifest['modelPurposes'];
  writePurposes?: CustomAppManifest['writePurposes'];
  launch?: CustomAppLaunch;
  data?: Record<string, unknown>;
} = {}) {
  const manifest: CustomAppManifest = {
    id: 'test.app', name: '测试', version: '1', author: '小明', description: '', api: 2,
    permissions: overrides.permissions ?? ALL,
    requiredPermissions: overrides.required,
    modelPurposes: overrides.purposes ?? [
      { id: 'ask', label: '回答问题', trigger: 'user' },
      { id: 'tick', label: '定时总结', trigger: 'auto' },
    ],
    ...(overrides.writePurposes ? { writePurposes: overrides.writePurposes } : {}),
  };
  let saved: CustomAppGrants = overrides.grants ?? {};
  let time = 1_000_000;
  const counts: { auto: number; user: number; recall?: number; speechAuto?: number; speechUser?: number; writeAuto?: number } = { auto: 0, user: 0, ...overrides.usage };
  const ui = {
    pickCharacter: vi.fn(async (): Promise<string | null> => 'c1'),
    confirmGrant: vi.fn(async () => true),
    confirmModel: vi.fn(async (): Promise<'once' | 'session' | 'deny' | 'timeout'> => 'once'),
    confirmOverLimit: vi.fn(async () => false),
    notifyAutoLimit: vi.fn(),
    confirmWrite: vi.fn(async () => true),
    setModelBusy: vi.fn(),
    ...overrides.ui,
  };
  const baseData = {
    character: vi.fn(async (id: string) => (id === 'gone' ? null : { id, name: `角色${id}`, avatar: '', persona: '设定' })),
    userProfile: vi.fn(async () => ({ name: '小明', persona: '人设' })),
    recentChat: vi.fn(async () => [{ role: 'user' as const, text: '你好', time: 1 }]),
    recallMemory: vi.fn(async () => ['一条记忆']),
    hasModelApi: vi.fn((_characterId?: string) => true),
    generate: vi.fn(async (_request: CustomAppModelRequest) => '生成的文字'),
    worldbookList: vi.fn(async () => []),
    writeChatHtml: vi.fn(async () => ({ id: 'w-1' })),
    writeMemoryDaily: vi.fn(async () => ({ id: 'w-1' })),
    hasSpeech: vi.fn(() => true),
    synthesizeSpeech: vi.fn(async () => 'blob:speech'),
    playSpeech: vi.fn(async () => {}),
    stopSpeech: vi.fn(),
    playAudio: vi.fn(async () => 1),
    stopAudio: vi.fn(),
    dispose: vi.fn(),
  };
  const data = { ...baseData, ...(overrides.data as Partial<typeof baseData> | undefined) };
  const storage = { call: vi.fn(async () => 'stored') };
  const track = vi.fn();
  const host = createCustomAppHost({
    manifest,
    grants: saved,
    modelLimits: overrides.modelLimits,
    saveGrants: async (next) => { saved = next; },
    storage,
    data,
    ui,
    usage: { get: () => ({ ...counts }), add: (kind) => { counts[kind] = (counts[kind] ?? 0) + 1; } },
    launch: overrides.launch,
    track,
    now: () => time,
  });
  const call = (method: string, args: unknown[] = [], tap = false, onPart?: (value: unknown) => void) => host.call(method, args, { tap, onPart });
  return { call, ui, data, storage, counts, track, ensureRequired: host.ensureRequired, dispose: host.dispose, grants: () => saved, advance: (ms: number) => { time += ms; } };
}

const generate = (ctx: ReturnType<typeof setup>, request: Record<string, unknown>, tap = false) => ctx.call('model.generate', [request], tap);

describe('路由', () => {
  it('storage.* 原样交给存储', async () => {
    const ctx = setup();
    await expect(ctx.call('storage.get', ['k'])).resolves.toBe('stored');
    expect(ctx.storage.call).toHaveBeenCalledWith('storage.get', ['k']);
  });

  it('名单之外的 method 拒绝', async () => {
    await expect(setup().call('secrets.read')).rejects.toThrow('unknown_method');
  });

  it('manifest 没申请的权限一律拒绝，不弹任何确认', async () => {
    const ctx = setup({ permissions: [] });
    await expect(ctx.call('characters.pick')).rejects.toThrow('permission_not_declared');
    await expect(ctx.call('user.profile')).rejects.toThrow('permission_not_declared');
    await expect(ctx.call('chat.recent', ['c1'])).rejects.toThrow('permission_not_declared');
    await expect(ctx.call('memory.recall', ['c1', '问题'])).rejects.toThrow('permission_not_declared');
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' }, true)).rejects.toThrow('permission_not_declared');
    expect(ctx.ui.pickCharacter).not.toHaveBeenCalled();
    expect(ctx.ui.confirmGrant).not.toHaveBeenCalled();
    expect(ctx.ui.confirmModel).not.toHaveBeenCalled();
  });
});

describe('挑角色', () => {
  it('用户挑了谁就给谁，并记进授权', async () => {
    const ctx = setup();
    await expect(ctx.call('characters.pick')).resolves.toMatchObject({ id: 'c1', name: '角色c1' });
    expect(ctx.grants().characters).toEqual(['c1']);
    await ctx.call('characters.pick');
    expect(ctx.grants().characters).toEqual(['c1']);
  });

  it('用户取消返回 null，不记授权', async () => {
    const ctx = setup({ ui: { pickCharacter: async () => null } });
    await expect(ctx.call('characters.pick')).resolves.toBeNull();
    expect(ctx.grants().characters).toBeUndefined();
  });

  it('选择器开着的时候再调直接拒', async () => {
    let finish!: (id: string) => void;
    const ctx = setup({ ui: { pickCharacter: () => new Promise<string>((resolve) => { finish = resolve; }) } });
    const first = ctx.call('characters.pick');
    await Promise.resolve();
    await expect(ctx.call('characters.pick')).rejects.toThrow('busy');
    finish('c1');
    await expect(first).resolves.toMatchObject({ id: 'c1' });
  });
});

describe('必需的权限', () => {
  it('没标必需的包直接启动，什么都不问', async () => {
    const ctx = setup();
    await expect(ctx.ensureRequired()).resolves.toBe(true);
    expect(ctx.ui.confirmGrant).not.toHaveBeenCalled();
    expect(ctx.ui.pickCharacter).not.toHaveBeenCalled();
    expect(ctx.track).not.toHaveBeenCalled();
  });

  it('启动前问齐：用户资料同意、挑一个角色，连同标成必需的聊天和记忆一起给', async () => {
    const ctx = setup({ required: ['user.profile', 'characters', 'chat.read', 'memory.recall'] });
    await expect(ctx.ensureRequired()).resolves.toBe(true);
    expect(ctx.ui.confirmGrant).toHaveBeenCalledWith({ permission: 'user.profile' }, true);
    expect(ctx.ui.pickCharacter).toHaveBeenCalledWith({ bundle: ['chat.read', 'memory.recall'], required: true });
    expect(ctx.grants()).toEqual({ userProfile: true, characters: ['c1'], chatRead: ['c1'], memoryRecall: ['c1'] });
    expect(ctx.track).toHaveBeenLastCalledWith({ type: 'launch-gate', passed: true });
    // 给过了，之后用到时不再问
    await ctx.call('user.profile');
    await ctx.call('chat.recent', ['c1']);
    await ctx.call('memory.recall', ['c1', '问题']);
    expect(ctx.ui.confirmGrant).toHaveBeenCalledTimes(1);
    // 下次启动也不再问
    ctx.track.mockClear();
    await expect(ctx.ensureRequired()).resolves.toBe(true);
    expect(ctx.ui.pickCharacter).toHaveBeenCalledTimes(1);
    expect(ctx.track).not.toHaveBeenCalled();
  });

  it('用户资料不给就不启动，后面的也不再问', async () => {
    const ctx = setup({ required: ['user.profile', 'characters'], ui: { confirmGrant: vi.fn(async () => false) } });
    await expect(ctx.ensureRequired()).resolves.toBe(false);
    expect(ctx.ui.pickCharacter).not.toHaveBeenCalled();
    expect(ctx.grants()).toEqual({});
    expect(ctx.track).toHaveBeenLastCalledWith({ type: 'launch-gate', passed: false });
  });

  it('角色不挑就不启动', async () => {
    const ctx = setup({ required: ['characters'], ui: { pickCharacter: vi.fn(async () => null) } });
    await expect(ctx.ensureRequired()).resolves.toBe(false);
    expect(ctx.grants().characters).toBeUndefined();
  });

  it('给过的角色被删了，或者少了必需的那项按角色权限，启动时要重新挑', async () => {
    const gone = setup({ required: ['characters'], grants: { characters: ['gone'] } });
    await expect(gone.ensureRequired()).resolves.toBe(true);
    expect(gone.ui.pickCharacter).toHaveBeenCalledTimes(1);
    expect(gone.grants().characters).toEqual(['gone', 'c1']);

    const partial = setup({ required: ['characters', 'chat.read'], grants: { characters: ['c2'] } });
    await expect(partial.ensureRequired()).resolves.toBe(true);
    expect(partial.ui.pickCharacter).toHaveBeenCalledWith({ bundle: ['chat.read'], required: true });
    expect(partial.grants()).toEqual({ characters: ['c2', 'c1'], chatRead: ['c1'] });
  });

  it('运行中再挑角色，标成必需的按角色权限同样连着给；没标必需的照旧用到时单独问', async () => {
    const ctx = setup({ required: ['chat.read'] });
    await ctx.call('characters.pick');
    expect(ctx.ui.pickCharacter).toHaveBeenCalledWith({ bundle: ['chat.read'], required: false });
    expect(ctx.grants()).toEqual({ characters: ['c1'], chatRead: ['c1'] });
    await ctx.call('chat.recent', ['c1']);
    expect(ctx.ui.confirmGrant).not.toHaveBeenCalled();
    await ctx.call('memory.recall', ['c1', '问题']);
    expect(ctx.ui.confirmGrant).toHaveBeenCalledWith({ permission: 'memory.recall', characterId: 'c1' }, false);
  });
});

describe('已经给过的角色', () => {
  it('characters.list 给出挑过且还在的角色，不弹任何确认', async () => {
    const ctx = setup({ grants: { characters: ['c1', 'gone', 'c2'] } });
    await expect(ctx.call('characters.list')).resolves.toMatchObject([{ id: 'c1' }, { id: 'c2' }]);
    await expect(setup().call('characters.list')).resolves.toEqual([]);
    await expect(setup({ permissions: [] }).call('characters.list')).rejects.toThrow('permission_not_declared');
    expect(ctx.ui.pickCharacter).not.toHaveBeenCalled();
  });
});

describe('按角色的读取', () => {
  it('没被挑过的角色连确认都不弹', async () => {
    const ctx = setup();
    await expect(ctx.call('chat.recent', ['c2'])).rejects.toThrow('character_not_granted');
    await expect(ctx.call('memory.recall', ['c2', '问题'])).rejects.toThrow('character_not_granted');
    expect(ctx.ui.confirmGrant).not.toHaveBeenCalled();
  });

  it('第一次用时确认，同意后记下，之后不再问', async () => {
    const ctx = setup({ grants: { characters: ['c1', 'c2'] } });
    await expect(ctx.call('chat.recent', ['c1'])).resolves.toHaveLength(1);
    expect(ctx.ui.confirmGrant).toHaveBeenCalledWith({ permission: 'chat.read', characterId: 'c1' }, false);
    expect(ctx.grants().chatRead).toEqual(['c1']);
    await ctx.call('chat.recent', ['c1']);
    expect(ctx.ui.confirmGrant).toHaveBeenCalledTimes(1);
    // 换一个角色、换一项权限都要另外问
    await ctx.call('chat.recent', ['c2']);
    await ctx.call('memory.recall', ['c1', '问题']);
    expect(ctx.ui.confirmGrant).toHaveBeenCalledTimes(3);
    expect(ctx.grants()).toMatchObject({ chatRead: ['c1', 'c2'], memoryRecall: ['c1'] });
  });

  it('拒绝后这次运行里不再问', async () => {
    const ctx = setup({ grants: { characters: ['c1'] }, ui: { confirmGrant: vi.fn(async () => false) } });
    await expect(ctx.call('chat.recent', ['c1'])).rejects.toThrow('denied');
    await expect(ctx.call('chat.recent', ['c1'])).rejects.toThrow('denied');
    expect(ctx.ui.confirmGrant).toHaveBeenCalledTimes(1);
    expect(ctx.grants().chatRead).toBeUndefined();
  });

  it('同一项同时要多次只问一次，同时回来的两项授权都留得下', async () => {
    const ctx = setup({ grants: { characters: ['c1'] } });
    await Promise.all([
      ctx.call('chat.recent', ['c1']),
      ctx.call('chat.recent', ['c1']),
      ctx.call('memory.recall', ['c1', '问题']),
      ctx.call('user.profile'),
    ]);
    expect(ctx.ui.confirmGrant).toHaveBeenCalledTimes(3);
    expect(ctx.grants()).toEqual({ characters: ['c1'], chatRead: ['c1'], memoryRecall: ['c1'], userProfile: true });
  });

  it('条数封顶，参数不对拒绝', async () => {
    const ctx = setup({ grants: { characters: ['c1'], chatRead: ['c1'], memoryRecall: ['c1'] } });
    await ctx.call('chat.recent', ['c1', { limit: 9999 }]);
    expect(ctx.data.recentChat).toHaveBeenCalledWith('c1', 50);
    await expect(ctx.call('chat.recent', ['c1', { limit: 0 }])).rejects.toThrow('invalid_argument');
    await expect(ctx.call('chat.recent', [{ id: 'c1' }])).rejects.toThrow('invalid_argument');
    await expect(ctx.call('memory.recall', ['c1', ''])).rejects.toThrow('invalid_argument');
    await expect(ctx.call('memory.recall', ['c1', 'x'.repeat(501)])).rejects.toThrow('invalid_argument');
  });
});

describe('调模型：确认', () => {
  it('默认每次都问，同意这一次只管这一次', async () => {
    const ctx = setup();
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' }, true)).resolves.toEqual({ text: '生成的文字' });
    await generate(ctx, { purpose: 'ask', prompt: 'hi' }, true);
    expect(ctx.ui.confirmModel).toHaveBeenCalledTimes(2);
  });

  it('「这次打开期间都同意」按用途加角色记', async () => {
    const ctx = setup({ grants: { characters: ['c1'] }, ui: { confirmModel: vi.fn(async () => 'session' as const) } });
    await generate(ctx, { purpose: 'ask', prompt: 'hi' }, true);
    await generate(ctx, { purpose: 'ask', prompt: 'hi' }, true);
    expect(ctx.ui.confirmModel).toHaveBeenCalledTimes(1);
    await generate(ctx, { purpose: 'ask', prompt: 'hi', character: 'c1' }, true);
    await generate(ctx, { purpose: 'tick', prompt: 'hi' });
    expect(ctx.ui.confirmModel).toHaveBeenCalledTimes(3);
  });

  it('权限页里关了逐次询问就不问', async () => {
    const ctx = setup({ grants: { modelNoAsk: true } });
    await generate(ctx, { purpose: 'tick', prompt: 'hi' });
    expect(ctx.ui.confirmModel).not.toHaveBeenCalled();
  });

  it('拒绝后：自动触发的这次运行里不再问，用户亲手点的每次重新问', async () => {
    const ctx = setup({ ui: { confirmModel: vi.fn(async () => 'deny' as const) } });
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi' })).rejects.toThrow('denied');
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi' })).rejects.toThrow('denied');
    expect(ctx.ui.confirmModel).toHaveBeenCalledTimes(1);
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi' }, true)).rejects.toThrow('denied');
    expect(ctx.ui.confirmModel).toHaveBeenCalledTimes(2);
    expect(ctx.data.generate).not.toHaveBeenCalled();
    expect(ctx.counts).toEqual({ auto: 0, user: 0 });
  });

  it('胶囊一直没人点和拒绝一样处理', async () => {
    const ctx = setup({ ui: { confirmModel: vi.fn(async () => 'timeout' as const) } });
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi' })).rejects.toThrow('denied');
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi' })).rejects.toThrow('denied');
    expect(ctx.ui.confirmModel).toHaveBeenCalledTimes(1);
    expect(ctx.data.generate).not.toHaveBeenCalled();
  });

  it('只能用登记过的用途', async () => {
    await expect(generate(setup(), { purpose: '随便编一句', prompt: 'hi' }, true)).rejects.toThrow('unknown_purpose');
  });
});

describe('调模型：用户触发与次数', () => {
  it('登记成用户触发却没有点按：直接拒，不计数、不弹确认', async () => {
    const ctx = setup();
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' })).rejects.toThrow('not_user_triggered');
    expect(ctx.ui.confirmModel).not.toHaveBeenCalled();
    expect(ctx.counts).toEqual({ auto: 0, user: 0 });
  });

  it('刚在宿主的选择器或授权弹窗里点过同意，也算一次点按，同样只抵一次', async () => {
    const ctx = setup({ grants: { modelNoAsk: true } });
    await ctx.call('characters.pick');
    ctx.advance(4_000);
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi', character: 'c1' })).resolves.toBeTruthy();
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' })).rejects.toThrow('not_user_triggered');
    await ctx.call('user.profile');
    ctx.advance(5_001);
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' })).rejects.toThrow('not_user_triggered');
    expect(ctx.counts).toEqual({ auto: 0, user: 1 });
  });

  it('取消选择、拒绝授权、已经给过的授权都不算点按', async () => {
    const ctx = setup({ grants: { modelNoAsk: true, userProfile: true }, ui: { pickCharacter: async () => null } });
    await ctx.call('characters.pick');
    await ctx.call('user.profile');
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' })).rejects.toThrow('not_user_triggered');
  });

  it('有点按的算用户触发，没有的算自动触发，分开计数', async () => {
    const ctx = setup({ grants: { modelNoAsk: true } });
    await generate(ctx, { purpose: 'ask', prompt: 'hi' }, true);
    await generate(ctx, { purpose: 'tick', prompt: 'hi' }, true);
    await generate(ctx, { purpose: 'tick', prompt: 'hi' });
    expect(ctx.counts).toEqual({ auto: 1, user: 2 });
  });

  it('自动触发的到每日上限就拒，只提示一次；用户触发的不受这个数限制', async () => {
    const ctx = setup({ grants: { modelNoAsk: true }, usage: { auto: MODEL_AUTO_PER_DAY_DEFAULT, user: 0 } });
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi' })).rejects.toThrow('limit_reached');
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi' })).rejects.toThrow('limit_reached');
    expect(ctx.ui.notifyAutoLimit).toHaveBeenCalledTimes(1);
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' }, true)).resolves.toEqual({ text: '生成的文字' });
  });

  it('用户调过的上限生效', async () => {
    const ctx = setup({ grants: { modelNoAsk: true }, modelLimits: { autoPerDay: 1 } });
    await generate(ctx, { purpose: 'tick', prompt: 'hi' });
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi' })).rejects.toThrow('limit_reached');
  });

  it('用户触发的连点超过频率上限：问用户，不继续就拒，继续就放行', async () => {
    const confirmOverLimit = vi.fn(async () => false);
    const ctx = setup({ grants: { modelNoAsk: true }, ui: { confirmOverLimit } });
    for (let i = 0; i < MODEL_USER_PER_MINUTE_DEFAULT; i++) await generate(ctx, { purpose: 'ask', prompt: 'hi' }, true);
    expect(confirmOverLimit).not.toHaveBeenCalled();
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' }, true)).rejects.toThrow('limit_reached');
    expect(confirmOverLimit).toHaveBeenCalledWith('rate');
    confirmOverLimit.mockResolvedValueOnce(true);
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' }, true)).resolves.toEqual({ text: '生成的文字' });
    // 过了一分钟不用再问
    ctx.advance(61_000);
    confirmOverLimit.mockClear();
    await generate(ctx, { purpose: 'ask', prompt: 'hi' }, true);
    expect(confirmOverLimit).not.toHaveBeenCalled();
  });

  it('用户调过的频率上限生效', async () => {
    const confirmOverLimit = vi.fn(async () => false);
    const ctx = setup({ grants: { modelNoAsk: true }, modelLimits: { userPerMinute: 2 }, ui: { confirmOverLimit } });
    await generate(ctx, { purpose: 'ask', prompt: 'hi' }, true);
    await generate(ctx, { purpose: 'ask', prompt: 'hi' }, true);
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' }, true)).rejects.toThrow('limit_reached');
    expect(confirmOverLimit).toHaveBeenCalledWith('rate');
  });

  it('用户触发的到每日保险上限：问用户要不要继续', async () => {
    const confirmOverLimit = vi.fn(async () => false);
    const ctx = setup({ grants: { modelNoAsk: true }, modelLimits: { userPerDay: 2 }, usage: { auto: 0, user: 2 }, ui: { confirmOverLimit } });
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' }, true)).rejects.toThrow('limit_reached');
    expect(confirmOverLimit).toHaveBeenCalledWith('daily');
    confirmOverLimit.mockResolvedValueOnce(true);
    await generate(ctx, { purpose: 'ask', prompt: 'hi' }, true);
    // 继续之后再给同样多的次数，这期间不再问
    confirmOverLimit.mockClear();
    await generate(ctx, { purpose: 'ask', prompt: 'hi' }, true);
    expect(confirmOverLimit).not.toHaveBeenCalled();
  });

  it('同一时间只有一个请求，等确认的这段也算', async () => {
    let answer!: (value: 'once') => void;
    const confirmModel = vi.fn(async (): Promise<'once'> => 'once').mockImplementationOnce(() => new Promise<'once'>((resolve) => { answer = resolve; }));
    const ctx = setup({ ui: { confirmModel } });
    const first = generate(ctx, { purpose: 'ask', prompt: 'hi' }, true);
    await vi.waitFor(() => expect(confirmModel).toHaveBeenCalled());
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi' })).rejects.toThrow('busy');
    answer('once');
    await first;
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' }, true)).resolves.toBeTruthy();
  });

  it('还没配可用的 API：先报 no_api，不查上限、不弹确认、不计数', async () => {
    const ctx = setup({ usage: { auto: MODEL_AUTO_PER_DAY_DEFAULT, user: 0 } });
    ctx.data.hasModelApi.mockReturnValue(false);
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi', character: 'c1' }, true)).rejects.toThrow('character_not_granted');
    await expect(generate(ctx, { purpose: 'ask', prompt: 'hi' }, true)).rejects.toThrow('no_api');
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi' })).rejects.toThrow('no_api');
    expect(ctx.data.hasModelApi).toHaveBeenLastCalledWith(undefined);
    expect(ctx.ui.confirmModel).not.toHaveBeenCalled();
    expect(ctx.ui.notifyAutoLimit).not.toHaveBeenCalled();
    expect(ctx.data.generate).not.toHaveBeenCalled();
    expect(ctx.counts).toEqual({ auto: MODEL_AUTO_PER_DAY_DEFAULT, user: 0 });
  });

  it('请求失败也计数，指示照常关掉，之后还能再调', async () => {
    const ctx = setup({ grants: { modelNoAsk: true } });
    ctx.data.generate.mockRejectedValueOnce(new Error('model_failed'));
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi' })).rejects.toThrow('model_failed');
    expect(ctx.counts.auto).toBe(1);
    expect(vi.mocked(ctx.ui.setModelBusy).mock.calls).toEqual([[true], [false]]);
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi' })).resolves.toBeTruthy();
  });
});

describe('调模型：请求内容', () => {
  it('App 被关掉时中止还在跑的请求', async () => {
    const ctx = setup({ grants: { modelNoAsk: true } });
    let signal!: AbortSignal;
    ctx.data.generate.mockImplementationOnce((request) => {
      signal = request.signal;
      return new Promise<string>((_resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); });
    });
    const pending = generate(ctx, { purpose: 'tick', prompt: 'hi' });
    await vi.waitFor(() => expect(signal).toBeDefined());
    ctx.dispose();
    await expect(pending).rejects.toThrow();
    expect(signal.aborted).toBe(true);
  });

  it('输入和输出长度封顶', async () => {
    const ctx = setup({ grants: { modelNoAsk: true } });
    await expect(generate(ctx, { purpose: 'tick', prompt: 'x'.repeat(MODEL_INPUT_MAX_LENGTH + 1) })).rejects.toThrow('input_too_long');
    await expect(generate(ctx, { purpose: 'tick', system: 'x'.repeat(MODEL_INPUT_MAX_LENGTH), prompt: 'y' })).rejects.toThrow('input_too_long');
    await generate(ctx, { purpose: 'tick', prompt: 'hi', maxTokens: 999_999 });
    expect(ctx.data.generate.mock.calls[0][0].maxTokens).toBe(MODEL_OUTPUT_MAX_TOKENS);
    await generate(ctx, { purpose: 'tick', prompt: 'hi', maxTokens: 100 });
    expect(ctx.data.generate.mock.calls[1][0].maxTokens).toBe(100);
  });

  it('消息只收 user / assistant 两种角色的文字', async () => {
    const ctx = setup({ grants: { modelNoAsk: true } });
    await generate(ctx, { purpose: 'tick', system: '规则', messages: [{ role: 'user', content: '问' }, { role: 'assistant', content: '答', extra: 1 }] });
    expect(ctx.data.generate.mock.calls[0][0]).toMatchObject({
      system: '规则',
      messages: [{ role: 'user', content: '问' }, { role: 'assistant', content: '答' }],
    });
    for (const bad of [
      { purpose: 'tick' },
      { purpose: 'tick', messages: [] },
      { purpose: 'tick', messages: [{ role: 'system', content: 'x' }] },
      { purpose: 'tick', messages: [{ role: 'user', content: 1 }] },
      { purpose: 'tick', prompt: 'hi', system: 1 },
      { purpose: 'tick', prompt: 'hi', maxTokens: 1.5 },
      'tick',
    ]) {
      await expect(ctx.call('model.generate', [bad])).rejects.toThrow('invalid_argument');
    }
  });

  it('以角色身份生成：角色得是挑过的，带进提示词的内容不超出已获授权的范围', async () => {
    const ctx = setup({ grants: { modelNoAsk: true, characters: ['c1', 'c2'], memoryRecall: ['c2'], chatRead: ['c1'] } });
    await expect(generate(ctx, { purpose: 'tick', prompt: 'hi', character: 'c3' })).rejects.toThrow('character_not_granted');
    await generate(ctx, { purpose: 'tick', prompt: 'hi', character: 'c1' });
    expect(ctx.data.generate.mock.calls[0][0]).toMatchObject({ characterId: 'c1', includeUserProfile: false, includeMemory: false });
    await generate(ctx, { purpose: 'tick', prompt: 'hi', character: 'c2' });
    expect(ctx.data.generate.mock.calls[1][0]).toMatchObject({ characterId: 'c2', includeMemory: true });
  });

  it('不指定角色时不带任何按角色的内容', async () => {
    const ctx = setup({ grants: { modelNoAsk: true, userProfile: true, characters: ['c1'], memoryRecall: ['c1'] } });
    await generate(ctx, { purpose: 'tick', prompt: 'hi' });
    expect(ctx.data.generate.mock.calls[0][0]).toMatchObject({ includeUserProfile: true, includeMemory: false });
    expect(ctx.data.generate.mock.calls[0][0].characterId).toBeUndefined();
  });
});

describe('召回记忆的次数', () => {
  const granted = { characters: ['c1'], memoryRecall: ['c1'] };
  const recall = (ctx: ReturnType<typeof setup>) => ctx.call('memory.recall', ['c1', '问题']);

  it('每分钟有固定的保险，过了这一分钟接着能用', async () => {
    const ctx = setup({ grants: granted });
    for (let i = 0; i < MEMORY_RECALL_PER_MINUTE; i++) await recall(ctx);
    await expect(recall(ctx)).rejects.toThrow('limit_reached');
    ctx.advance(61_000);
    await recall(ctx);
    expect(ctx.data.recallMemory).toHaveBeenCalledTimes(MEMORY_RECALL_PER_MINUTE + 1);
  });

  it('每天的上限自成一份：默认值不看调模型的上限，用户调过就按调过的', async () => {
    // 调模型的三个上限都压到最低，召回照样按自己的默认额度走
    const loose = setup({ grants: granted, usage: { auto: 0, user: 0, recall: MEMORY_RECALL_PER_DAY_DEFAULT - 1 }, modelLimits: { autoPerDay: 0, userPerDay: 1, userPerMinute: 1 } });
    await recall(loose);
    await expect(recall(loose)).rejects.toThrow('limit_reached');
    const tight = setup({ grants: granted, modelLimits: { recallPerDay: 2 } });
    await recall(tight);
    await recall(tight);
    await expect(recall(tight)).rejects.toThrow('limit_reached');
    expect(tight.counts).toEqual({ auto: 0, user: 0, recall: 2 });
  });

  it('不占调模型的次数，调模型也不占它的', async () => {
    const ctx = setup({ grants: granted, modelLimits: { userPerMinute: 1 } });
    await generate(ctx, { purpose: 'ask', prompt: 'hi' }, true);
    await recall(ctx);
    expect(ctx.counts).toEqual({ auto: 0, user: 1, recall: 1 });
  });
});

describe('流式调模型', () => {
  it('传 stream 选项时把 onText 交给数据层并转发增量', async () => {
    const ctx = setup({ data: { generate: vi.fn(async (request: CustomAppModelRequest) => { request.onText?.('你'); request.onText?.('好'); return '你好'; }) } });
    const parts: unknown[] = [];
    await expect(ctx.call('model.generate', [{ purpose: 'ask', prompt: 'hi' }, { stream: true }], true, (part) => parts.push(part))).resolves.toEqual({ text: '你好' });
    expect(parts).toEqual(['你', '好']);
  });

  it('没传 stream 选项时不带 onText', async () => {
    let seen: CustomAppModelRequest | undefined;
    const ctx = setup({ data: { generate: vi.fn(async (request: CustomAppModelRequest) => { seen = request; return '好'; }) } });
    await ctx.call('model.generate', [{ purpose: 'ask', prompt: 'hi' }], true, () => {});
    expect(seen?.onText).toBeUndefined();
  });

  it('语音用途不能拿去调模型', async () => {
    const ctx = setup({
      permissions: ['characters', 'model', 'speech'],
      purposes: [{ id: 'tts-voice', label: '朗读', trigger: 'auto', kind: 'speech' }],
    });
    await expect(ctx.call('model.generate', [{ purpose: 'tts-voice', prompt: 'hi' }], true)).rejects.toThrow('unknown_purpose');
  });
});

describe('世界书和打开来源', () => {
  it('worldbook.list 按角色给，需要挑过的角色', async () => {
    const entry = { book: '设定', title: '世界', keywords: ['魔法'], constant: false, content: '正文' };
    const ctx = setup({ grants: { characters: ['c1'] }, data: { worldbookList: vi.fn(async () => [entry]) } });
    await expect(ctx.call('worldbook.list', ['c1'])).resolves.toEqual([entry]);
    expect(ctx.data.worldbookList).toHaveBeenCalledWith('c1');
    await expect(ctx.call('worldbook.list', ['c2'])).rejects.toThrow('character_not_granted');
    const none = setup({ permissions: ['user.profile'] });
    await expect(none.call('worldbook.list', ['c1'])).rejects.toThrow('permission_not_declared');
  });

  it('launch 返回打开来源，默认是桌面', async () => {
    await expect(setup().call('launch')).resolves.toEqual({ source: 'launcher' });
    await expect(setup({ launch: { source: 'card', writeId: 'w-9' } }).call('launch')).resolves.toEqual({ source: 'card', writeId: 'w-9' });
  });
});

describe('语音合成', () => {
  const speechSetup = (overrides: Parameters<typeof setup>[0] = {}) => setup({
    permissions: ['characters', 'speech'],
    purposes: [{ id: 'tts-voice', label: '朗读', trigger: 'auto', kind: 'speech' }],
    grants: { characters: ['c1'] },
    ...overrides,
  });

  it('合成后播放，用完释放忙碌状态并计数', async () => {
    const ctx = speechSetup();
    await expect(ctx.call('speech.speak', [{ purpose: 'tts-voice', character: 'c1', text: '你好' }])).resolves.toEqual({});
    expect(ctx.data.synthesizeSpeech).toHaveBeenCalledWith('c1', '你好', expect.any(AbortSignal));
    expect(ctx.data.playSpeech).toHaveBeenCalledWith('blob:speech');
    expect(ctx.counts.speechAuto).toBe(1);
    expect(ctx.ui.setModelBusy).toHaveBeenLastCalledWith(false);
  });

  it('没申请权限、用途不对、角色没挑过、没语音服务都拒绝', async () => {
    const none = setup({ permissions: ['characters'] });
    await expect(none.call('speech.speak', [{ purpose: 'tts-voice', character: 'c1', text: '你好' }])).rejects.toThrow('permission_not_declared');
    await expect(speechSetup().call('speech.speak', [{ purpose: 'ask', character: 'c1', text: '你好' }])).rejects.toThrow('unknown_purpose');
    await expect(speechSetup().call('speech.speak', [{ purpose: 'tts-voice', character: 'c2', text: '你好' }])).rejects.toThrow('character_not_granted');
    await expect(speechSetup({ data: { hasSpeech: vi.fn(() => false) } }).call('speech.speak', [{ purpose: 'tts-voice', character: 'c1', text: '你好' }])).rejects.toThrow('unavailable');
  });

  it('确认一次选会话，之后不再弹；拒绝后自动触发不再问', async () => {
    const ctx = speechSetup({ ui: { confirmModel: vi.fn(async () => 'session' as const) } });
    await ctx.call('speech.speak', [{ purpose: 'tts-voice', character: 'c1', text: '一' }]);
    await ctx.call('speech.speak', [{ purpose: 'tts-voice', character: 'c1', text: '二' }]);
    expect(ctx.ui.confirmModel).toHaveBeenCalledTimes(1);
    expect(ctx.ui.confirmModel).toHaveBeenCalledWith(expect.objectContaining({ purposeKind: 'speech', characterId: 'c1' }));

    const denied = speechSetup({ ui: { confirmModel: vi.fn(async () => 'deny' as const) } });
    await expect(denied.call('speech.speak', [{ purpose: 'tts-voice', character: 'c1', text: '一' }])).rejects.toThrow('denied');
    await expect(denied.call('speech.speak', [{ purpose: 'tts-voice', character: 'c1', text: '二' }])).rejects.toThrow('denied');
    expect(denied.ui.confirmModel).toHaveBeenCalledTimes(1);
  });

  it('自动触发有每日上限，用完后只提示一次', async () => {
    const ctx = speechSetup({ modelLimits: { speechAutoPerDay: 1 } });
    await ctx.call('speech.speak', [{ purpose: 'tts-voice', character: 'c1', text: '一' }]);
    await expect(ctx.call('speech.speak', [{ purpose: 'tts-voice', character: 'c1', text: '二' }])).rejects.toThrow('limit_reached');
    await expect(ctx.call('speech.speak', [{ purpose: 'tts-voice', character: 'c1', text: '三' }])).rejects.toThrow('limit_reached');
    expect(ctx.ui.notifyAutoLimit).toHaveBeenCalledTimes(1);
    expect(ctx.ui.notifyAutoLimit).toHaveBeenCalledWith('speech');
  });

  it('speech.stop 停掉播放，并让正在等的 speak 立刻返回', async () => {
    let finish!: () => void;
    const ctx = speechSetup({ data: { playSpeech: vi.fn(() => new Promise<void>((resolve) => { finish = resolve; })) } });
    const playing = ctx.call('speech.speak', [{ purpose: 'tts-voice', character: 'c1', text: '你好' }]);
    await vi.waitFor(() => expect(ctx.data.playSpeech).toHaveBeenCalled());
    await expect(ctx.call('speech.stop')).resolves.toBeUndefined();
    expect(ctx.data.stopSpeech).toHaveBeenCalled();
    finish();
    await expect(playing).resolves.toEqual({});
  });

  it('合成期间被 stop 掉，不播放也照常返回', async () => {
    let finish!: (url: string) => void;
    const ctx = speechSetup({ data: { synthesizeSpeech: vi.fn(() => new Promise<string>((resolve) => { finish = resolve; })) } });
    const playing = ctx.call('speech.speak', [{ purpose: 'tts-voice', character: 'c1', text: '你好' }]);
    await vi.waitFor(() => expect(ctx.data.synthesizeSpeech).toHaveBeenCalled());
    await ctx.call('speech.stop');
    finish('blob:speech');
    await expect(playing).resolves.toEqual({});
    expect(ctx.data.playSpeech).not.toHaveBeenCalled();
  });
});

describe('音频', () => {
  const dataUrl = 'data:audio/wav;base64,UklGRg==';

  it('播放和停止都转给数据层，校验参数和权限', async () => {
    const ctx = setup({ permissions: ['audio'] });
    await expect(ctx.call('audio.play', [dataUrl, { volume: 0.5, loop: true }])).resolves.toBe(1);
    expect(ctx.data.playAudio).toHaveBeenCalledWith(dataUrl, { volume: 0.5, loop: true });
    await ctx.call('audio.stop', [1]);
    expect(ctx.data.stopAudio).toHaveBeenCalledWith(1);
    await ctx.call('audio.stop', []);
    expect(ctx.data.stopAudio).toHaveBeenCalledWith(undefined);
    await expect(ctx.call('audio.play', [123])).rejects.toThrow('invalid_argument');
    await expect(ctx.call('audio.play', [dataUrl, { volume: 2, loop: false }])).rejects.toThrow('invalid_argument');
    await expect(ctx.call('audio.play', [dataUrl, { volume: 1, loop: 'yes' }])).rejects.toThrow('invalid_argument');
    await expect(setup().call('audio.play', [dataUrl])).rejects.toThrow('permission_not_declared');
  });

  it('同时播放满了把 busy 传出来', async () => {
    const ctx = setup({ permissions: ['audio'], data: { playAudio: vi.fn(async () => { throw new Error('busy'); }) } });
    await expect(ctx.call('audio.play', [dataUrl])).rejects.toThrow('busy');
  });
});

describe('写入', () => {
  const writePurposes: NonNullable<CustomAppManifest['writePurposes']> = [
    { id: 'send-card', label: '发卡片', target: 'chat.html', as: 'user', trigger: 'user', openButton: true },
    { id: 'save-memory', label: '存记忆', target: 'memory.daily', trigger: 'user' },
  ];
  const writeSetup = (overrides: Parameters<typeof setup>[0] = {}) => setup({ permissions: ['characters', 'write'], writePurposes, grants: { characters: ['c1'] }, ...overrides });

  it('chat.html 先清理再确认，再落库', async () => {
    const ctx = writeSetup();
    await expect(ctx.call('write', ['send-card', { character: 'c1', html: '<div style="color:red" onclick="x()"><script>alert(1)</script>你好<img src="https://x/y.png"></div>' }], true)).resolves.toEqual({ id: 'w-1' });
    expect(ctx.ui.confirmWrite).toHaveBeenCalledWith(expect.objectContaining({ characterId: 'c1', html: true, preview: '你好' }));
    const html = (ctx.data.writeChatHtml as ReturnType<typeof vi.fn>).mock.calls[0][2] as string;
    expect(html).not.toContain('script');
    expect(html).not.toContain('onclick');
    expect(html).not.toContain('https://');
    expect(html).toContain('color:red');
    expect((ctx.data.writeChatHtml as ReturnType<typeof vi.fn>).mock.calls[0][3]).toMatchObject({ appId: 'test.app', purposeId: 'send-card' });
  });

  it('memory.daily 落库，内容为空或超长拒绝', async () => {
    const ctx = writeSetup();
    await expect(ctx.call('write', ['save-memory', { character: 'c1', content: '今天很开心' }], true)).resolves.toEqual({ id: 'w-1' });
    expect(ctx.data.writeMemoryDaily).toHaveBeenCalledWith('c1', '今天很开心', expect.objectContaining({ purposeId: 'save-memory' }));
    await expect(ctx.call('write', ['save-memory', { character: 'c1', content: '   ' }], true)).rejects.toThrow('invalid_argument');
  });

  it('权限、用途、角色、点按、确认都挡住', async () => {
    await expect(setup().call('write', ['send-card', { character: 'c1', html: '<b>hi</b>' }], true)).rejects.toThrow('permission_not_declared');
    await expect(writeSetup().call('write', ['nope', { character: 'c1', html: '<b>hi</b>' }], true)).rejects.toThrow('unknown_purpose');
    await expect(writeSetup().call('write', ['send-card', { character: 'c2', html: '<b>hi</b>' }], true)).rejects.toThrow('character_not_granted');
    await expect(writeSetup().call('write', ['send-card', { character: 'c1', html: '<b>hi</b>' }], false)).rejects.toThrow('not_user_triggered');
    const denied = writeSetup({ ui: { confirmWrite: vi.fn(async () => false) } });
    await expect(denied.call('write', ['send-card', { character: 'c1', html: '<b>hi</b>' }], true)).rejects.toThrow('denied');
    expect(denied.data.writeChatHtml).not.toHaveBeenCalled();
  });
});
