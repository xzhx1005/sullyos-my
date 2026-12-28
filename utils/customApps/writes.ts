// 自定义 App 写入宿主的落库逻辑：私聊 HTML 卡片和角色日度记忆。
// 能不能写、要不要确认、算哪一类由 hostApi.ts 判断；这里只负责清理内容、写库和通知界面。
import type { CharacterProfile, MemoryFragment } from '../../types';
import { DB, openDB } from '../db';
import { htmlToText } from '../htmlPrompt';
import { CUSTOM_APP_CHAT_CHANGED_EVENT, CUSTOM_APP_DATA_CHANGED_EVENT, type CustomAppDataChange } from './events';
import { HostApiError } from './protocol';
import { sanitizeCustomAppHtml } from './writeHtml';

/** 自定义 App 写进私聊的消息来源标记。 */
export const CUSTOM_APP_MESSAGE_SOURCE = 'custom_app';
/** 自定义 App 写日度记忆时用的 mood，自动归档的合并和替换都不碰它。 */
export const CUSTOM_APP_MEMORY_MOOD = 'custom_app';

export interface CustomAppWriteOrigin {
  appId: string;
  purposeId: string;
  writeId: string;
}

let writeSeq = 0;

/** 一次写入的编号，写出去的数据用它标来源，也作为返回给 App 的 id。 */
export function createCustomAppWriteId(): string {
  writeSeq = (writeSeq + 1) % 10000;
  return `w-${Date.now().toString(36)}-${writeSeq.toString(36)}`;
}

const localDate = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

function dispatchDataChange(change: CustomAppDataChange) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<CustomAppDataChange>(CUSTOM_APP_DATA_CHANGED_EVENT, { detail: change }));
}

/** 私聊变了：通知可能开着的私聊页重读，云端快照打脏。 */
async function chatChanged(charId: string): Promise<void> {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(CUSTOM_APP_CHAT_CHANGED_EVENT, { detail: { charId } }));
  try {
    const [char, userProfile, groups] = await Promise.all([DB.getCharacter(charId), DB.getUserProfile(), DB.getGroups()]);
    if (!char || !userProfile) return;
    const [{ markAmsgStateDirty }, { loadRealtimeConfigFromLocalStorage }] = await Promise.all([
      import('../amsgStateSync'),
      import('../activeMsgRuntime'),
    ]);
    markAmsgStateDirty({ char, userProfile, groups, realtimeConfig: loadRealtimeConfigFromLocalStorage() });
  } catch (error) {
    console.warn('[customApps] 写入后没能给云端快照打脏', error);
  }
}

/** 往角色私聊里写一张 HTML 卡片。身份、来源和摘要由宿主填，App 只给 HTML。 */
export async function saveCustomAppChatHtml(input: {
  characterId: string;
  as: 'user' | 'character';
  html: string;
  origin: CustomAppWriteOrigin;
}): Promise<{ id: string }> {
  const html = sanitizeCustomAppHtml(input.html);
  if (!html) throw new HostApiError('invalid_argument');
  const preview = htmlToText(html).replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!(await DB.getCharacter(input.characterId))) throw new HostApiError('character_not_granted');
  await DB.saveMessage({
    charId: input.characterId,
    role: input.as === 'character' ? 'assistant' : 'user',
    type: 'html_card',
    content: preview || '[HTML卡片]',
    metadata: {
      source: CUSTOM_APP_MESSAGE_SOURCE,
      initiatedBy: input.origin,
      htmlSource: html,
      htmlTextPreview: preview,
    },
  });
  await chatChanged(input.characterId);
  return { id: input.origin.writeId };
}

/** 在一个事务里改角色的日度记忆，避免整份角色被别处同时保存时盖掉这一笔。角色不在了返回 false。 */
async function mutateMemories(charId: string, change: (memories: MemoryFragment[]) => MemoryFragment[]): Promise<boolean> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('characters', 'readwrite');
    const store = tx.objectStore('characters');
    let found = false;
    const request = store.get(charId);
    request.onsuccess = () => {
      const character = request.result as CharacterProfile | undefined;
      if (!character) return;
      found = true;
      store.put({ ...character, memories: change(character.memories || []) });
    };
    tx.oncomplete = () => resolve(found);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('日度记忆保存失败'));
  });
}

/** 往角色日度记忆里加一条 App 写入的片段。 */
export async function saveCustomAppDailyMemory(input: {
  characterId: string;
  content: string;
  origin: CustomAppWriteOrigin;
}): Promise<{ id: string }> {
  const memory: MemoryFragment = {
    id: `mem-app-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`}`,
    date: localDate(),
    summary: input.content,
    mood: CUSTOM_APP_MEMORY_MOOD,
    initiatedBy: input.origin,
  };
  if (!(await mutateMemories(input.characterId, (memories) => [...memories, memory]))) throw new HostApiError('character_not_granted');
  dispatchDataChange({ kind: 'memory.added', charId: input.characterId, memory });
  return { id: input.origin.writeId };
}
