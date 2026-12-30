import { describe, expect, it } from 'vitest';
import type { CharacterProfile } from '../../types';
import { VOICE_ACTING_GUIDE } from '../minimaxTts';
import {
  applyMiniMaxSpeechTextDirectives,
  applyMiniMaxVoiceDirectivesToCharacter,
  parseMiniMaxVoiceDirectives,
} from './speechDirectives';

const char = (): CharacterProfile => ({
  id: 'c1',
  name: '角色',
  avatar: '',
  description: '',
  systemPrompt: '',
  memories: [],
  voiceProfile: { voiceId: 'v1', speed: 1, pitch: 0, vol: 1, emotion: 'happy' },
});

describe('MiniMax 语音指令解析', () => {
  it('内置默认表演指南不会被误当成指令', () => {
    expect(parseMiniMaxVoiceDirectives(VOICE_ACTING_GUIDE)).toEqual({});
  });

  it('读取明确的【App语音指令】行', () => {
    const prompt = `一段表演指南…\n【App语音指令】emotion=calm; speed=0.85; pitch=-2; vol=0.9; tags=breath,sighs; pause=0.45\n后面还有普通说明`;
    expect(parseMiniMaxVoiceDirectives(prompt)).toEqual({
      emotion: 'calm',
      speed: 0.85,
      pitch: -2,
      vol: 0.9,
      tags: ['breath', 'sighs'],
      pause: 0.45,
    });
  });

  it('支持中文键名和中文取值，超出范围会夹回', () => {
    expect(parseMiniMaxVoiceDirectives('【App语音指令】情绪=温柔; 语速=0.2; 音高=99; 标签=呼吸、叹气; 停顿=5')).toEqual({
      emotion: 'calm',
      speed: 0.5,
      pitch: 12,
      tags: ['breath', 'sighs'],
      pause: 1,
    });
    expect(parseMiniMaxVoiceDirectives('语音指令：emotion=sad，speed=1.2')).toMatchObject({ emotion: 'sad', speed: 1.2 });
    expect(parseMiniMaxVoiceDirectives('[app-voice] emotion=happy | tags=unknown,breath')).toEqual({ emotion: 'happy', tags: ['breath'] });
  });

  it('没有指令行时只取唯一明确的 emotion 属性', () => {
    expect(parseMiniMaxVoiceDirectives('每句都用 <语音 emotion="calm"> 包裹。')).toEqual({ emotion: 'calm' });
    expect(parseMiniMaxVoiceDirectives('可以是 emotion="happy" 或 emotion="sad"。')).toEqual({});
  });

  it('自然语言里的固定要求也能兜底', () => {
    expect(parseMiniMaxVoiceDirectives('请全程用贴耳轻声、语速慢一点，情绪保持平静，每句结尾停顿，每句开头加呼吸和叹气。')).toEqual({
      emotion: 'calm',
      speed: 0.85,
      vol: 0.85,
      tags: ['breath', 'sighs'],
      pause: 0.35,
    });
    expect(parseMiniMaxVoiceDirectives('停顿 0.6 秒，音高压低')).toMatchObject({ pitch: -2, pause: 0.6 });
  });
});

describe('MiniMax 语音指令落到合成上', () => {
  it('覆盖角色副本上的情绪和参数，不改原角色', () => {
    const original = char();
    const next = applyMiniMaxVoiceDirectivesToCharacter(original, { emotion: 'calm', speed: 0.85, pitch: -2, vol: 0.9 });
    expect(next.voiceProfile).toMatchObject({ voiceId: 'v1', emotion: 'calm', speed: 0.85, pitch: -2, vol: 0.9 });
    expect(original.voiceProfile).toMatchObject({ emotion: 'happy', speed: 1, pitch: 0, vol: 1 });
  });

  it('动作词按句轮换，停顿标签按标点插入并去重', () => {
    const directives = { tags: ['breath', 'sighs'], pause: 0.5 };
    expect(applyMiniMaxSpeechTextDirectives('好……我知道了。', directives, 0)).toBe('(breath)好……<#0.50#>我知道了。<#0.30#>');
    expect(applyMiniMaxSpeechTextDirectives('好。', directives, 1)).toBe('(sighs)好。<#0.30#>');
    expect(applyMiniMaxSpeechTextDirectives('(breath)好。', directives, 0)).toBe('(breath)好。<#0.30#>');
    expect(applyMiniMaxSpeechTextDirectives('好。', { pause: 0.5 }, 0)).toBe('好。<#0.30#>');
  });
});
