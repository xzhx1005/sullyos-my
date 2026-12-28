import { describe, expect, it } from 'vitest';
import type { CharacterProfile } from '../../types';
import { DB, openDB } from '../db';
import { saveCustomAppChatHtml, saveCustomAppDailyMemory } from './writes';

const character = (id: string): CharacterProfile => ({
  id,
  name: '角色',
  avatar: '',
  description: '',
  systemPrompt: '设定',
  memories: [],
});

const origin = { appId: 'luojiu.asmr-blindbox', purposeId: 'send-card', writeId: 'w-test-1' };

async function messagesOf(charId: string): Promise<any[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('messages', 'readonly');
    const request = tx.objectStore('messages').index('charId').getAll(charId);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

describe('自定义 App 写入宿主', () => {
  it('HTML 卡片清理后入库，带来源和预览', async () => {
    await DB.saveCharacter(character('write-html'));
    const result = await saveCustomAppChatHtml({
      characterId: 'write-html',
      as: 'user',
      html: '<style>.card{color:red}</style><div class="card" onclick="x()"><script>alert(1)</script>卡片正文<img src="https://x/y.png"></div>',
      origin,
    });
    expect(result).toEqual({ id: 'w-test-1' });
    const messages = await messagesOf('write-html');
    const message = messages.find((item) => item.metadata?.source === 'custom_app');
    expect(message).toMatchObject({
      role: 'user',
      type: 'html_card',
      content: '卡片正文',
      metadata: {
        source: 'custom_app',
        initiatedBy: origin,
        htmlTextPreview: '卡片正文',
      },
    });
    expect(message.metadata.htmlSource).toContain('.card{color:red}');
    expect(message.metadata.htmlSource).not.toContain('script');
    expect(message.metadata.htmlSource).not.toContain('onclick');
    expect(message.metadata.htmlSource).not.toContain('https://');
  });

  it('清理完为空或角色不在时拒绝', async () => {
    await DB.saveCharacter(character('write-empty'));
    await expect(saveCustomAppChatHtml({ characterId: 'write-empty', as: 'user', html: '<script>alert(1)</script>', origin })).rejects.toThrow('invalid_argument');
    await expect(saveCustomAppChatHtml({ characterId: 'missing-char', as: 'user', html: '<b>hi</b>', origin })).rejects.toThrow('character_not_granted');
  });

  it('日度记忆写进角色，保留来源', async () => {
    await DB.saveCharacter(character('write-memory'));
    const result = await saveCustomAppDailyMemory({
      characterId: 'write-memory',
      content: '今晚的盲盒很安静。',
      origin: { ...origin, purposeId: 'save-memory', writeId: 'w-test-2' },
    });
    expect(result).toEqual({ id: 'w-test-2' });
    const updated = await DB.getCharacter('write-memory');
    expect(updated?.memories).toHaveLength(1);
    expect(updated?.memories?.[0]).toMatchObject({
      summary: '今晚的盲盒很安静。',
      mood: 'custom_app',
      initiatedBy: { appId: 'luojiu.asmr-blindbox', purposeId: 'save-memory', writeId: 'w-test-2' },
    });
    expect(updated?.memories?.[0].id.startsWith('mem-app-')).toBe(true);
    expect(updated?.memories?.[0].date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
