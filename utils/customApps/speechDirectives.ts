// MiniMax 没有自由文本的语音指令参数，只认 emotion、语速/音高/音量、动作词 (breath)/(sighs) 和停顿 <#秒#>。
// 自定义 App 调 speech.speak 时，这里从用户当前引擎的「语音提示词」里解析出这些能落地的指令，
// 注入到每次合成里；没有写明确指令时保持原样，不猜测、不误伤普通表演指南里的示例。
import type { CharacterProfile } from '../../types';
import { VALID_EMOTIONS, VALID_INTERJECTION_TAGS } from '../minimaxTts';

export interface MiniMaxVoiceDirectives {
  emotion?: string;
  speed?: number;
  pitch?: number;
  vol?: number;
  /** 每句开头轮换插入的动作词，如 breath / sighs。 */
  tags?: string[];
  /** 省略号与句末的停顿秒数，写成 MiniMax 的 <#秒#>。 */
  pause?: number;
}

const DIRECTIVE_LINE_RE = /(?:【\s*App\s*语音指令\s*】|\[\s*app-voice\s*\]|语音指令\s*[:：])\s*(.+)/i;
const KEY_RE = /(emotion|情绪|speed|语速|pitch|音高|vol|音量|tags|标签|pause|停顿)\s*[=:：]/gi;

const EMOTION_ALIASES: Record<string, string> = {
  happy: 'happy', 开心: 'happy', 高兴: 'happy', 愉快: 'happy', 欢快: 'happy', 惊喜: 'happy',
  sad: 'sad', 难过: 'sad', 悲伤: 'sad', 伤心: 'sad', 委屈: 'sad',
  angry: 'angry', 生气: 'angry', 愤怒: 'angry',
  fearful: 'fearful', 害怕: 'fearful', 紧张: 'fearful', 恐惧: 'fearful', 不安: 'fearful',
  disgusted: 'disgusted', 厌恶: 'disgusted', 嫌弃: 'disgusted',
  surprised: 'surprised', 惊讶: 'surprised', 吃惊: 'surprised',
  calm: 'calm', 平静: 'calm', 温柔: 'calm', 安抚: 'calm', 冷静: 'calm', 哄睡: 'calm', 轻缓: 'calm',
  fluent: 'fluent', 流畅: 'fluent', 自然: 'fluent',
};

const TAG_ALIASES: Record<string, string> = {
  breath: 'breath', 呼吸: 'breath', 气声: 'breath', 换气: 'breath',
  pant: 'pant', 喘息: 'pant', 轻喘: 'pant', 喘气: 'pant',
  sighs: 'sighs', 叹气: 'sighs', 叹息: 'sighs',
  chuckle: 'chuckle', 轻笑: 'chuckle', 笑: 'chuckle',
  laughs: 'laughs', 大笑: 'laughs',
  coughs: 'coughs', 咳嗽: 'coughs',
  'clear-throat': 'clear-throat', 清嗓: 'clear-throat', 清嗓子: 'clear-throat',
  groans: 'groans', 呻吟: 'groans',
  inhale: 'inhale', 吸气: 'inhale',
  exhale: 'exhale', 呼气: 'exhale',
  gasps: 'gasps', 倒吸气: 'gasps', 抽气: 'gasps',
  sniffs: 'sniffs', 吸鼻子: 'sniffs', 抽鼻子: 'sniffs',
  snorts: 'snorts', 哼声: 'snorts',
  'lip-smacking': 'lip-smacking', 吧唧嘴: 'lip-smacking',
  humming: 'humming', 哼唱: 'humming',
  hissing: 'hissing', 嘶声: 'hissing',
  emm: 'emm', 嗯: 'emm',
};

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function mapEmotion(raw: string): string | undefined {
  const value = raw.trim().replace(/^["'“”]+|["'“”]+$/g, '').toLowerCase();
  if (!value) return undefined;
  if (VALID_EMOTIONS.has(value)) return value;
  const direct = EMOTION_ALIASES[value];
  if (direct) return direct;
  for (const [alias, emotion] of Object.entries(EMOTION_ALIASES).sort((a, b) => b[0].length - a[0].length)) {
    if (value.includes(alias)) return emotion;
  }
  return undefined;
}

function mapTags(raw: string): string[] | undefined {
  const tags: string[] = [];
  for (const piece of raw.split(/[,\s，、|/]+/)) {
    const key = piece.trim().toLowerCase();
    if (!key) continue;
    const tag = VALID_INTERJECTION_TAGS.has(key) ? key : TAG_ALIASES[key];
    if (tag && !tags.includes(tag)) tags.push(tag);
  }
  return tags.length ? tags.slice(0, 4) : undefined;
}

function parseNumber(raw: string): number | undefined {
  const match = raw.match(/-?\d+(?:\.\d+)?/);
  if (!match) return undefined;
  const value = Number(match[0]);
  return Number.isFinite(value) ? value : undefined;
}

function applyDirectiveValue(result: MiniMaxVoiceDirectives, rawKey: string, rawValue: string): void {
  const key = rawKey.toLowerCase();
  const value = rawValue.trim();
  if (!value) return;
  if (key === 'emotion' || key === '情绪') {
    const emotion = mapEmotion(value);
    if (emotion) result.emotion = emotion;
    return;
  }
  if (key === 'speed' || key === '语速') {
    const number = parseNumber(value);
    if (number !== undefined) result.speed = clamp(number, 0.5, 2);
    return;
  }
  if (key === 'pitch' || key === '音高') {
    const number = parseNumber(value);
    if (number !== undefined) result.pitch = clamp(number, -12, 12);
    return;
  }
  if (key === 'vol' || key === '音量') {
    const number = parseNumber(value);
    if (number !== undefined) result.vol = clamp(number, 0.01, 10);
    return;
  }
  if (key === 'tags' || key === '标签') {
    const tags = mapTags(value);
    if (tags) result.tags = tags;
    return;
  }
  if (key === 'pause' || key === '停顿') {
    const number = parseNumber(value);
    if (number !== undefined) result.pause = clamp(number, 0.1, 1);
  }
}

/** 从一段语音提示词里解析出能直接交给 MiniMax 的指令。 */
export function parseMiniMaxVoiceDirectives(prompt?: string | null): MiniMaxVoiceDirectives {
  const result: MiniMaxVoiceDirectives = {};
  const text = (prompt || '').trim();
  if (!text) return result;

  // 1. 明确写出的指令行：【App语音指令】emotion=calm; speed=0.85; tags=breath,sighs; pause=0.45
  const directiveTexts: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = DIRECTIVE_LINE_RE.exec(line);
    if (match) directiveTexts.push(match[1]);
  }
  for (const directive of directiveTexts) {
    const keys = [...directive.matchAll(KEY_RE)];
    for (let index = 0; index < keys.length; index += 1) {
      const keyMatch = keys[index];
      const start = (keyMatch.index ?? 0) + keyMatch[0].length;
      const end = index + 1 < keys.length ? (keys[index + 1].index ?? directive.length) : directive.length;
      applyDirectiveValue(result, keyMatch[1], directive.slice(start, end).replace(/^[\s,，;；|]+|[\s,，;；|]+$/g, ''));
    }
  }

  // 2. 没写指令行时，从明确的 emotion="…" 属性里取（整段只出现一种合法情绪才用，避免抓指南里的示例）
  if (!result.emotion) {
    const emotions = new Set<string>();
    for (const match of text.matchAll(/emotion\s*[=:]\s*["']?([a-zA-Z]+)["']?/gi)) {
      const emotion = match[1].toLowerCase();
      if (VALID_EMOTIONS.has(emotion)) emotions.add(emotion);
    }
    if (emotions.size === 1) result.emotion = [...emotions][0];
  }

  // 3. 自然语言里常见的固定要求（只在没写明确键值时兜底）
  if (!result.emotion) {
    const mood = text.match(/情绪\s*(?:固定|保持|用|是|为)?\s*[:：]?\s*(平静|温柔|安抚|冷静|开心|高兴|愉快|难过|悲伤|委屈|生气|愤怒|害怕|紧张|恐惧|惊讶|厌恶|流畅|自然)/);
    if (mood) result.emotion = mapEmotion(mood[1]);
  }
  if (result.speed === undefined) {
    if (/语速\s*(?:放?慢|稍慢|偏慢|慢一点|慢些)|放慢语速|慢速(?:朗读|说话)?|\bslow(?:er)?\b/i.test(text)) result.speed = 0.85;
    else if (/语速\s*(?:放?快|稍快|快一点)|加快语速|\bfast(?:er)?\b/i.test(text)) result.speed = 1.1;
  }
  if (result.pitch === undefined) {
    if (/音高\s*(?:压低|降低|低)|声音\s*(?:压低|低沉)|低沉|\blow(?:er)? pitch\b/i.test(text)) result.pitch = -2;
    else if (/音高\s*(?:提高|升高|高)|高音|\bhigh(?:er)? pitch\b/i.test(text)) result.pitch = 2;
  }
  if (result.vol === undefined && /音量\s*(?:小|低)|轻声(?:细语)?|小声|耳语|贴耳|\bwhisper(?:ing|y)?\b/i.test(text)) result.vol = 0.85;
  if (!result.tags) {
    const wantsTags = /(?:每句|全程|始终|固定|贯穿|一直)[^。\n]{0,16}(?:加|带|插入|使用|放|用)[^。\n]{0,20}(?:气声|呼吸|喘息|轻喘|叹气|叹息|轻笑|\bbreath\b|\bpant\b|\bsighs?\b|\bchuckle\b)/i.test(text);
    if (wantsTags) {
      const tags: string[] = [];
      if (/(气声|呼吸|喘息|轻喘|\bbreath\b|\bpant\b)/i.test(text)) tags.push('breath');
      if (/(叹气|叹息|\bsighs?\b)/i.test(text)) tags.push('sighs');
      if (/(轻笑|\bchuckle\b|\blaughs?\b)/i.test(text)) tags.push('chuckle');
      if (tags.length) result.tags = tags;
    }
  }
  if (result.pause === undefined) {
    const seconds = text.match(/停顿\s*(\d+(?:\.\d+)?)\s*秒/);
    if (seconds) result.pause = clamp(Number(seconds[1]), 0.1, 1);
    else if (/每句\s*(?:结尾|后|之间)[^。\n]{0,8}停顿/.test(text)) result.pause = 0.35;
  }
  return result;
}

/** 把指令里的音色/情绪/语速覆盖到角色副本上，不修改内存里的角色。 */
export function applyMiniMaxVoiceDirectivesToCharacter(
  char: CharacterProfile,
  directives: MiniMaxVoiceDirectives,
): CharacterProfile {
  if (directives.emotion === undefined && directives.speed === undefined && directives.pitch === undefined && directives.vol === undefined) return char;
  const voiceProfile = { ...(char.voiceProfile || {}) };
  if (directives.emotion) voiceProfile.emotion = directives.emotion;
  if (directives.speed !== undefined) voiceProfile.speed = directives.speed;
  if (directives.pitch !== undefined) voiceProfile.pitch = directives.pitch;
  if (directives.vol !== undefined) voiceProfile.vol = directives.vol;
  return { ...char, voiceProfile };
}

/** 把动作词和停顿写进待朗读文本；动作词按句轮换，避免每句都塞同一个。 */
export function applyMiniMaxSpeechTextDirectives(
  text: string,
  directives: MiniMaxVoiceDirectives,
  chunkIndex: number,
): string {
  let output = text;
  if (directives.pause !== undefined) {
    const pause = directives.pause;
    const sentencePause = clamp(pause * 0.6, 0.1, 1);
    const commaPause = clamp(pause * 0.25, 0.06, 0.5);
    output = output
      .replace(/[…]+/g, (match) => `${match}<#${pause.toFixed(2)}#>`)
      .replace(/([。！？!?])(?!<#)/g, `$1<#${sentencePause.toFixed(2)}#>`)
      .replace(/([，,])(?!<#)/g, `$1<#${commaPause.toFixed(2)}#>`)
      .replace(/(<#[\d.]+#>[\s]*){2,}/g, (match) => {
        const times = [...match.matchAll(/<#([\d.]+)#>/g)].map((item) => Number(item[1]));
        return `<#${Math.min(Math.max(...times), 1).toFixed(2)}#>`;
      });
  }
  if (directives.tags?.length) {
    const tag = directives.tags[Math.max(0, chunkIndex) % directives.tags.length];
    if (!new RegExp(`^\\s*\\(${tag}\\)`, 'i').test(output)) output = `(${tag})${output}`;
  }
  return output;
}
