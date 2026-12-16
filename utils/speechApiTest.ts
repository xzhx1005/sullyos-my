/**
 * 语音听写的连通性测试，设置里「测试豆包语音识别」用。
 * 只在本机录音、经语音代理发给服务商，不读库、不写库。
 */
import type { CompanionSttConfig } from '../types';
import { startDoubaoListening, type ListeningCallbacks } from './doubaoAsr/doubaoListening';
import { speechEmotionNames } from './doubaoAsr/doubaoProtocol';

export interface SpeechTestResult { summary: string; detail?: string }
export type SpeechTestProgress = (message: string) => void;
export type SpeechTestRun = (signal: AbortSignal, progress: SpeechTestProgress) => Promise<SpeechTestResult>;

/** 说一句话后停顿，最长 30 秒没拿到确认文字就报超时。 */
export function testDoubaoStt(config: CompanionSttConfig, signal: AbortSignal, progress: SpeechTestProgress): Promise<SpeechTestResult> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let stop: (() => void) | undefined, settled = false, latest = '请允许麦克风，说一句话后稍作停顿；最长 30 秒';
    const publish = (message = latest) => { latest = message; if (!settled) progress(message); };
    const finish = (error?: unknown, text?: string) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal.removeEventListener('abort', cancel); stop?.();
      if (error) reject(error); else resolve({ summary: '已收到最终识别文字', detail: text });
    };
    const cancel = () => finish(signal.reason ?? new DOMException('已取消', 'AbortError'));
    const timer = setTimeout(() => finish(new Error('30 秒内未得到确认文字；请检查麦克风输入、权限或识别服务，再试一次')), 30_000);
    signal.addEventListener('abort', cancel, { once: true });
    publish();
    const callbacks: ListeningCallbacks = {
      speech: () => {}, partial: text => { if (text) publish(`临时识别：${text}`); },
      final: (text, tones) => {
        if (!text.trim()) return;
        const tone = tones?.map(item => speechEmotionNames[item.emotion]).join(' → ') || '本句未返回标签';
        finish(undefined, config.provider === 'doubao' ? `${text.trim()}\n豆包估计的语气：${tone}` : text.trim());
      },
      error: message => finish(new Error(message)),
      state: text => publish(`${text}；请说一句话后稍作停顿`),
    };
    try { stop = startDoubaoListening(config, callbacks, { detectEmotion: true }); if (settled) stop(); }
    catch (error) { finish(error); }
  });
}

/** 服务商报错可能回显凭据。渲染、复制或存进界面状态之前先抹掉。 */
export function redactSpeechTestText(text: string, config: unknown) {
  const secrets: string[] = [];
  const scan = (value: unknown) => {
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string' && /key|token|secret|password/i.test(key) && item.trim()) secrets.push(item, encodeURIComponent(item));
      else if (item && typeof item === 'object') scan(item);
    }
  };
  scan(config);
  for (const secret of secrets.sort((a, b) => b.length - a.length)) text = text.split(secret).join('[已隐藏凭据]');
  return text.replace(/https?:\/\/[^\s<>"']+/g, '[接口地址]').slice(0, 1600);
}
