// 自定义 App 的宿主音频：语音合成后的播放，以及 App 自带的短音频（底噪、音效）。
// 播放器在宿主页面这一层，App 只拿到句柄，碰不到真实元素。
import { AUDIO_MAX_CHANNELS } from './limits';
import { HostApiError } from './protocol';
import { primeVoiceAudio } from '../voicePlayback';

interface AudioSlot {
  id: number;
  el: HTMLAudioElement;
  objectUrl: string;
}

let speechEl: HTMLAudioElement | null = null;
let speechPending: { resolve(): void; reject(error: unknown): void } | null = null;
let speechToken = 0;
let audioPrimeEl: HTMLAudioElement | null = null;

const channels: AudioSlot[] = [];
let nextAudioId = 1;

function ensureSpeechEl(): HTMLAudioElement {
  if (!speechEl) {
    speechEl = new Audio();
    speechEl.preload = 'auto';
  }
  return speechEl;
}

/** 在用户点开 App 的点击处理里同步调，解锁之后的语音和音频播放。 */
export function primeCustomAppAudio(permissions: readonly string[]): void {
  if (permissions.includes('speech')) primeVoiceAudio(ensureSpeechEl());
  if (permissions.includes('audio')) {
    if (!audioPrimeEl) audioPrimeEl = new Audio();
    primeVoiceAudio(audioPrimeEl);
  }
}

/** 播一段语音。开始新的一段会停掉上一段（上一段的 Promise 照常返回）；被 stopSpeech 停掉也照常返回。 */
export function playSpeech(url: string): Promise<void> {
  stopSpeech();
  const el = ensureSpeechEl();
  const token = ++speechToken;
  return new Promise<void>((resolve, reject) => {
    const pending = {
      resolve,
      reject: (error: unknown) => reject(error),
    };
    speechPending = pending;
    const settle = (error?: HostApiError) => {
      if (speechPending !== pending || token !== speechToken) return;
      speechPending = null;
      el.onended = null;
      el.onerror = null;
      if (error) pending.reject(error);
      else pending.resolve();
    };
    el.onended = () => settle();
    el.onerror = () => settle(new HostApiError('unavailable'));
    el.src = url;
    void el.play().catch((error: { name?: string } | null) => {
      if (error?.name === 'AbortError') return;
      settle(new HostApiError('unavailable'));
    });
  });
}

export function stopSpeech(): void {
  speechToken += 1;
  const pending = speechPending;
  speechPending = null;
  if (speechEl) {
    speechEl.onended = null;
    speechEl.onerror = null;
    try {
      speechEl.pause();
      speechEl.removeAttribute('src');
      speechEl.load();
    } catch { /* 播放器可能已经被系统释放 */ }
  }
  pending?.resolve();
}

const FORMATS: Array<{ names: string[]; mime: string; check: (bytes: Uint8Array) => boolean }> = [
  {
    names: ['wav', 'wave', 'x-wav'],
    mime: 'audio/wav',
    check: (bytes) => bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WAVE',
  },
  {
    names: ['mp3', 'mpeg'],
    mime: 'audio/mpeg',
    check: (bytes) => bytes.length >= 3 && (ascii(bytes, 0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)),
  },
  {
    names: ['ogg', 'opus'],
    mime: 'audio/ogg',
    check: (bytes) => bytes.length >= 4 && ascii(bytes, 0, 4) === 'OggS',
  },
  {
    names: ['m4a', 'x-m4a', 'mp4'],
    mime: 'audio/mp4',
    check: (bytes) => bytes.length >= 8 && ascii(bytes, 4, 4) === 'ftyp',
  },
  {
    names: ['webm'],
    mime: 'audio/webm',
    check: (bytes) => bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3,
  },
  {
    names: ['flac', 'x-flac'],
    mime: 'audio/flac',
    check: (bytes) => bytes.length >= 4 && ascii(bytes, 0, 4) === 'fLaC',
  },
  {
    names: ['aac'],
    mime: 'audio/aac',
    check: (bytes) => bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xf0) === 0xf0,
  },
];

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let text = '';
  for (let i = 0; i < length; i++) text += String.fromCharCode(bytes[start + i]);
  return text;
}

function decodeAudio(dataUrl: string): { blob: Blob } {
  const match = /^data:audio\/([a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(dataUrl);
  if (!match) throw new HostApiError('invalid_argument');
  const format = FORMATS.find((item) => item.names.includes(match[1].toLowerCase()));
  if (!format) throw new HostApiError('invalid_argument');
  let binary: string;
  try {
    binary = atob(match[2].replace(/\s+/g, ''));
  } catch {
    throw new HostApiError('invalid_argument');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (!format.check(bytes)) throw new HostApiError('invalid_argument');
  return { blob: new Blob([bytes], { type: format.mime }) };
}

function releaseSlot(slot: AudioSlot): void {
  const index = channels.indexOf(slot);
  if (index >= 0) channels.splice(index, 1);
  slot.el.onended = null;
  slot.el.onerror = null;
  try {
    slot.el.pause();
    slot.el.removeAttribute('src');
    slot.el.load();
  } catch { /* 播放器可能已经被系统释放 */ }
  if (slot.objectUrl) URL.revokeObjectURL(slot.objectUrl);
}

/** 播放一段 App 自带的音频，返回句柄。同时最多四路，满了抛 busy。 */
export async function playCustomAppAudio(dataUrl: string, options: { volume: number; loop: boolean }): Promise<number> {
  if (channels.length >= AUDIO_MAX_CHANNELS) throw new HostApiError('busy');
  const { blob } = decodeAudio(dataUrl);
  const objectUrl = URL.createObjectURL(blob);
  const el = new Audio();
  el.preload = 'auto';
  el.loop = options.loop;
  el.volume = options.volume;
  const slot: AudioSlot = { id: nextAudioId++, el, objectUrl };
  el.onended = () => { if (!el.loop) releaseSlot(slot); };
  el.onerror = () => releaseSlot(slot);
  channels.push(slot);
  el.src = objectUrl;
  try {
    await el.play();
  } catch (error: unknown) {
    releaseSlot(slot);
    if ((error as { name?: string } | null)?.name === 'AbortError') throw new HostApiError('invalid_argument');
    throw new HostApiError('unavailable');
  }
  return slot.id;
}

/** 不传编号就停掉全部。 */
export function stopCustomAppAudio(id?: number): void {
  for (const slot of [...channels]) {
    if (id === undefined || slot.id === id) releaseSlot(slot);
  }
}

export function disposeCustomAppAudio(): void {
  stopSpeech();
  stopCustomAppAudio();
  audioPrimeEl?.pause();
  audioPrimeEl = null;
}
