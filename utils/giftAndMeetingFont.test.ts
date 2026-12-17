import { describe, expect, it } from 'vitest';
import { normalizeMessageContent } from './messageFormat';
import { DEFAULT_MEETING_FONT_SIZE, MEETING_FONT_SIZES, meetingFontCss, meetingFontSize } from './meetingAppearance';
import type { Message } from '../types';

const mk = (type: string, content: string, metadata?: any, role: 'user' | 'assistant' = 'user'): Message =>
  ({ id: 1, charId: 'c1', role, timestamp: 0, type, content, metadata } as Message);

describe('gift_card · 送礼卡喂给模型的文本', () => {
  it('标题和内容都写进上下文，图片只提示存在', () => {
    const out = normalizeMessageContent(mk('gift_card', '[送礼]', {
      giftCard: { title: '给你的小蛋糕', content: '记得趁凉吃', image: 'blobref:abc' },
    }), '阿白', '小雨');
    expect(out).toBe('[送礼：给你的小蛋糕] 记得趁凉吃');
    expect(out).not.toContain('blobref:abc');
  });

  it('没有正文时只留标题；标题缺失时退回「礼物」', () => {
    expect(normalizeMessageContent(mk('gift_card', '[送礼]', { giftCard: { title: '一束花' } }), '阿白', '小雨'))
      .toBe('[送礼：一束花]');
    expect(normalizeMessageContent(mk('gift_card', '[送礼]', { giftCard: {} }), '阿白', '小雨'))
      .toBe('[送礼：礼物]');
  });

  it('角色送出的礼物与用户送出的礼物文本一致，方向由角色自己从对话判断', () => {
    const meta = { giftCard: { title: '围巾', content: '天冷了' } };
    expect(normalizeMessageContent(mk('gift_card', '[送礼]', meta, 'assistant'), '阿白', '小雨'))
      .toBe(normalizeMessageContent(mk('gift_card', '[送礼]', meta, 'user'), '阿白', '小雨'));
  });
});

describe('meeting font size · 见面与剧情的字号档位', () => {
  it('共七档，标准档是默认值', () => {
    expect(MEETING_FONT_SIZES).toHaveLength(7);
    expect(meetingFontSize(undefined)).toBe(DEFAULT_MEETING_FONT_SIZE);
    expect(meetingFontSize(null)).toBe(DEFAULT_MEETING_FONT_SIZE);
    expect(meetingFontSize(Number.NaN)).toBe(DEFAULT_MEETING_FONT_SIZE);
  });

  it('越界的存档值对齐到最近一档，而不是写进渲染', () => {
    expect(meetingFontSize(1)).toBe(MEETING_FONT_SIZES[0].size);
    expect(meetingFontSize(999)).toBe(MEETING_FONT_SIZES.at(-1)!.size);
    expect(meetingFontSize(23)).toBe(22);
  });

  it('标准档不输出覆盖，其它档才写字号', () => {
    expect(meetingFontCss(DEFAULT_MEETING_FONT_SIZE)).toBe('');
    expect(meetingFontCss(undefined)).toBe('');
    expect(meetingFontCss(24)).toContain('font-size:24px');
    expect(meetingFontCss(24)).toContain('.meeting-prose');
    // 阅读样式里 `.meeting-reading .meeting-prose` 更具体，只写字号会被它压住，变量必须一起写
    expect(meetingFontCss(24)).toContain('--meeting-font-size:24px');
    // 剧情模式默认排版的叙事段落不走 meeting-prose，要单独给一条
    expect(meetingFontCss(24)).toContain('.story-body');
  });
});
