import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyChatImageFailure,
  composeImagePrompt,
  extractChatImagePrompts,
  generateChatImage,
  pickCharacterReferenceImage,
  pickCharacterReferenceImages,
  resolveImageGenEndpoint,
} from './chatImageGen';
import type { CharacterProfile, ImageGenApiConfig } from '../types';

const CONFIG: ImageGenApiConfig = {
  enabled: true,
  baseUrl: 'https://api.example.com/v1/',
  apiKey: 'sk-test',
  model: 'gpt-image-1',
};

const charWith = (patch: Partial<CharacterProfile>) => ({ id: 'c1', name: 'Sully', avatar: '', ...patch }) as CharacterProfile;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('extractChatImagePrompts', () => {
  it('把标签从正文里摘掉，只留画面描述', () => {
    const result = extractChatImagePrompts('看这个\n[[GEN_IMAGE: 窗边的猫，午后逆光]]\n好看吧');
    expect(result.prompts).toEqual([{ prompt: '窗边的猫，午后逆光', withUser: false }]);
    expect(result.text).toBe('看这个\n\n好看吧');
  });

  it('兼容全角冒号与包裹引号', () => {
    const result = extractChatImagePrompts('[[GEN_IMAGE：“雨夜街头，霓虹倒影”]]');
    expect(result.prompts).toEqual([{ prompt: '雨夜街头，霓虹倒影', withUser: false }]);
    expect(result.text).toBe('');
  });

  it('带用户的标签标记 withUser', () => {
    const result = extractChatImagePrompts('[[GEN_IMAGE_WITH_USER: 你靠在我肩上，海边日落]]');
    expect(result.prompts).toEqual([{ prompt: '你靠在我肩上，海边日落', withUser: true }]);
    expect(result.text).toBe('');
  });

  it('没有标签时原样返回', () => {
    const raw = '今天好累啊。';
    expect(extractChatImagePrompts(raw)).toEqual({ prompts: [], text: raw });
  });

  it('空描述只剥标签，不产生请求', () => {
    const result = extractChatImagePrompts('等等\n[[GEN_IMAGE:   ]]');
    expect(result.prompts).toEqual([]);
    expect(result.text).toBe('等等');
  });

  it('描述过长时截断，避免把整段正文塞进提示词', () => {
    const result = extractChatImagePrompts(`[[GEN_IMAGE: ${'猫'.repeat(900)}]]`);
    expect(result.prompts[0].prompt.length).toBe(600);
  });
});

describe('resolveImageGenEndpoint', () => {
  it('没开启或没配齐时返回 null', () => {
    expect(resolveImageGenEndpoint({ ...CONFIG, enabled: false })).toBeNull();
    expect(resolveImageGenEndpoint({ ...CONFIG, baseUrl: '' })).toBeNull();
    expect(resolveImageGenEndpoint({ ...CONFIG, model: '' })).toBeNull();
    expect(resolveImageGenEndpoint(null)).toBeNull();
  });

  it('开启且配齐时去掉地址末尾斜杠', () => {
    expect(resolveImageGenEndpoint(CONFIG)).toEqual({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-image-1',
    });
  });

  it('baseUrl 误填成完整对话端点时也能拼对 /images/edits', () => {
    expect(resolveImageGenEndpoint({ ...CONFIG, baseUrl: 'https://api.example.com/v1/chat/completions' })).toEqual({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-image-1',
    });
  });
});

describe('pickCharacterReferenceImages', () => {
  const image = (name: string) => `data:image/png;base64,${name}`;

  it('只用人设里上传的参考图', () => {
    const char = charWith({
      imageGenReference: image('uploaded'),
      sprites: { normal: image('normal') },
      avatar: image('avatar'),
    });
    expect(pickCharacterReferenceImage(char)).toBe(image('uploaded'));
    expect(pickCharacterReferenceImages(char)).toEqual([image('uploaded')]);
  });

  it('没上传参考图时不再拿立绘或头像顶替', () => {
    const char = charWith({ sprites: { normal: image('normal') }, avatar: image('avatar') });
    expect(pickCharacterReferenceImage(char)).toBeNull();
    expect(pickCharacterReferenceImages(char)).toEqual([]);
  });

  it('参考图不是图片值（表情符号等）时当作没有', () => {
    expect(pickCharacterReferenceImage(charWith({ imageGenReference: '🙂', avatar: image('avatar') }))).toBeNull();
  });
});

describe('composeImagePrompt', () => {
  it('提示词在前、画面描述在后', () => {
    expect(composeImagePrompt('日系动画风格，柔和自然光', '窗边的猫，午后逆光'))
      .toBe('日系动画风格，柔和自然光\n窗边的猫，午后逆光');
  });

  it('只有一边时只发那一边，不留下空行', () => {
    expect(composeImagePrompt('', '雨夜街头')).toBe('雨夜街头');
    expect(composeImagePrompt('扁平插画', '   ')).toBe('扁平插画');
    expect(composeImagePrompt(undefined, '')).toBe('');
  });

  it('两边都超长时按总长度截断', () => {
    const result = composeImagePrompt('风'.repeat(600), '景'.repeat(600));
    expect(result.length).toBe(1200);
  });
});

describe('generateChatImage', () => {
  const reference = () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });

  it('发往 /images/edits，并把 base64 结果解成 Blob', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: [{ b64_json: 'aGk=' }] }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const blob = await generateChatImage({ config: CONFIG, prompt: '窗边的猫', stylePrompt: '日系动画风格', reference: reference() });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, any];
    expect(url).toBe('https://api.example.com/v1/images/edits');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Authorization: 'Bearer sk-test' });
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get('prompt')).toBe('日系动画风格\n窗边的猫');
    expect((init.body as FormData).get('model')).toBe('gpt-image-1');
    expect(blob.size).toBe(2);
    expect(blob.type).toBe('image/png');
  });

  it('没有参考图时走 /images/generations，只发文字指令', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: [{ b64_json: 'aGk=' }] }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const blob = await generateChatImage({ config: CONFIG, prompt: '窗边的猫', stylePrompt: '日系动画风格' });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, any];
    expect(url).toBe('https://api.example.com/v1/images/generations');
    expect(init.headers).toEqual({ Authorization: 'Bearer sk-test', 'Content-Type': 'application/json' });
    expect(JSON.parse(init.body)).toEqual({ model: 'gpt-image-1', prompt: '日系动画风格\n窗边的猫', n: 1 });
    expect(blob.size).toBe(2);
  });

  it('合照时把用户参考图一起放进 /images/edits', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: [{ b64_json: 'aGk=' }] }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    await generateChatImage({
      config: CONFIG,
      prompt: '海边合照',
      reference: reference(),
      userReference: new Blob([new Uint8Array([4, 5])], { type: 'image/jpeg' }),
    });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, any];
    expect(url).toBe('https://api.example.com/v1/images/edits');
    const form = init.body as FormData;
    expect(form.get('image')).toBeNull();
    expect(form.getAll('image[]')).toHaveLength(2);
  });

  it('把上游的报错原因带出来', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: { message: 'invalid api key' } }),
    })));

    await expect(generateChatImage({ config: CONFIG, prompt: '猫', reference: reference() }))
      .rejects.toThrow('invalid api key');
  });

  it('参考图被上游当场拒掉时退回纯文生图，不把这次当成失败', async () => {
    const fetchMock = vi.fn(async (url: string) => (
      url.endsWith('/images/edits')
        ? { ok: false, status: 400, text: async () => JSON.stringify({ error: { message: 'status_code=400' } }) }
        : { ok: true, status: 200, text: async () => JSON.stringify({ data: [{ b64_json: 'aGk=' }] }) }
    ));
    vi.stubGlobal('fetch', fetchMock);

    const blob = await generateChatImage({ config: CONFIG, prompt: '窗边的猫', reference: reference() });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String((fetchMock.mock.calls[1] as unknown as [string])[0])).toBe('https://api.example.com/v1/images/generations');
    expect(blob.size).toBe(2);
  });

  it('响应里没有图时明确报错，不落一张空图', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ data: [] }),
    })));

    await expect(generateChatImage({ config: CONFIG, prompt: '猫', reference: reference() }))
      .rejects.toThrow('生图接口没有返回图片');
  });

  it('未配置完整时不发请求', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(generateChatImage({
      config: { ...CONFIG, enabled: false },
      prompt: '猫',
      reference: reference(),
    })).rejects.toThrow('生图 API 尚未配置完整');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('classifyChatImageFailure', () => {
  it('把「没图」和「接口报错」分开', () => {
    expect(classifyChatImageFailure(new Error('生图接口没有返回图片'))).toBe('返回无图');
    expect(classifyChatImageFailure(new Error('生图接口返回的图片读不出来'))).toBe('返回无图');
    expect(classifyChatImageFailure(new Error('生图接口返回 401：invalid api key'))).toBe('接口报错');
    expect(classifyChatImageFailure(new Error('连不上生图接口，请检查地址与网络'))).toBe('接口报错');
  });
});
