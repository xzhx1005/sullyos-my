import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Microphone } from '@phosphor-icons/react';
import { ChatVoiceDialog } from '../../components/chat/ChatVoiceInput';
import ChatRuntimeStyle from '../../components/chat/ChatRuntimeStyle';
import MessageItem from '../../components/chat/MessageItem';
import BlobRefStyle from '../../components/chat/BlobRefStyle';
import { PRESET_THEMES } from '../../components/chat/ChatConstants';
import type { Message, OSTheme } from '../../types';
import { DB } from '../../utils/db';
import { createSpaceStorage, SESSION_SPACE_ID } from '../../utils/userSpaces';
import { resolveDecorationTheme } from '../../utils/chatDecoration';
import { resolveChatTheme } from '../../utils/groupChat/theme';
import type { SttCallbacks, SttSession } from '../../utils/speechToText';

/** 预览页只关心排版：用一段静音 WAV 当音频源，不依赖任何示例录音文件。 */
const silentWav = (seconds: number) => {
    const rate = 8000, samples = rate * seconds, buffer = new ArrayBuffer(44 + samples);
    const view = new DataView(buffer);
    const text = (offset: number, value: string) => [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
    text(0, 'RIFF'); view.setUint32(4, 36 + samples, true); text(8, 'WAVEfmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate, true); view.setUint16(32, 1, true);
    view.setUint16(34, 8, true); text(36, 'data'); view.setUint32(40, samples, true);
    new Uint8Array(buffer).fill(128, 44);
    return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
};
const samples = [
    { english: 'Hey, are you still there?', chinese: '嘿，你还在吗？', url: silentWav(1.2) },
    { english: 'I saved you a seat by the window.', chinese: '我给你留了靠窗的位置。', url: silentWav(1.6) },
];

const sample = samples[0];
const roleSample = samples[1];
const original: Message = { id: 2, timestamp: 2, charId: 'voice-preview', role: 'user', type: 'text', content: sample.english, metadata: { userVoice: 'recorded' } };
const reply: Message = { id: 1, timestamp: 1, charId: 'voice-preview', role: 'assistant', type: 'text', content: `<语音>${roleSample.english}</语音><字幕>${roleSample.chinese}</字幕>` };

async function readAppearance() {
    const storage = createSpaceStorage(localStorage, SESSION_SPACE_ID);
    const id = storage.getItem('os_last_active_char_id');
    const [character, themes] = await Promise.all([id ? DB.getCharacter(id) : undefined, DB.getThemes()]);
    const layout = resolveDecorationTheme(JSON.parse(storage.getItem('os_theme') || '{}') as OSTheme, character);
    return {
        theme: resolveChatTheme(character?.bubbleStyle || layout.chatDefaultBubbleStyle, themes, PRESET_THEMES),
        globalCss: layout.chatChromeCustomCss || '', characterCss: character?.chromeCustomCss || '',
        name: character?.name || '角色',
    };
}

async function listen(callbacks: SttCallbacks): Promise<SttSession> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    callbacks.onListening?.();
    return {
        stop() {
            if (timer !== undefined || controller.signal.aborted) return;
            callbacks.onTranscribing?.(true);
            // Keep the release state visible long enough to inspect it.
            timer = setTimeout(async () => {
                try {
                    const response = await fetch(sample.url, { signal: controller.signal });
                    if (!response.ok) throw new Error();
                    const clip = await response.blob();
                    if (controller.signal.aborted) return;
                    callbacks.onRecording?.(clip);
                    callbacks.onFinal?.(sample.english);
                    callbacks.onEnd?.();
                } catch {
                    if (!controller.signal.aborted) callbacks.onError?.('本地示例音频读取失败');
                }
            }, 1400);
        },
        cancel() { clearTimeout(timer); controller.abort(); },
    };
}

function Preview() {
    const [open, setOpen] = useState(false);
    const [message, setMessage] = useState(original);
    const [playing, setPlaying] = useState<number>();
    const [look, setLook] = useState({ theme: PRESET_THEMES.default, globalCss: '', characterCss: '', name: '角色' });
    const [loadFailed, setLoadFailed] = useState(false);
    useEffect(() => {
        let alive = true;
        readAppearance().then(value => { if (alive) setLook(value); }).catch(() => { if (alive) setLoadFailed(true); });
        return () => { alive = false; };
    }, []);
    const audio = useRef<HTMLAudioElement>(null);
    const showRecorder = () => { audio.current?.pause(); setOpen(true); };
    const play = (id: number) => {
        const player = audio.current!;
        if (playing === id && !player.paused) { player.pause(); return; }
        const url = id === reply.id ? roleSample.url : sample.url;
        if (player.getAttribute('src') !== url) player.src = url;
        void player.play().catch(() => {});
    };
    return <main className="voice-preview sully-chat-root">
        <ChatRuntimeStyle />
        {look.globalCss && <BlobRefStyle css={look.globalCss} />}
        {look.characterCss && <BlobRefStyle css={look.characterCss} />}
        {look.theme.customCss && <style>{look.theme.customCss}</style>}
        <header><strong>私聊语音预览</strong><small>{loadFailed ? '使用默认装扮' : look.name + ' · ' + look.theme.name} · 示例录音</small></header>
        <section className="sully-chat-messages" aria-label="双方的语音条">
            {[reply, message].map(msg => <MessageItem key={msg.id} msg={msg} activeTheme={look.theme}
                charName={look.name} charAvatar="" userAvatar="" isFirstInGroup isLastInGroup previewExpanded
                isSelected={false} selectionMode={false} onReply={() => {}} onLongPress={() => {}} onToggleSelect={() => {}}
                voiceData={msg.role === 'user' ? { url: sample.url, originalText: msg.content }
                    : { url: roleSample.url, originalText: roleSample.chinese, spokenText: roleSample.english, lang: 'en' }}
                isVoicePlaying={playing === msg.id} onPlayVoice={play} />)}
        </section>
        <audio ref={audio} preload="none" onPlaying={e => setPlaying(e.currentTarget.getAttribute('src') === roleSample.url ? reply.id : message.id)}
            onPause={() => setPlaying(undefined)} onEnded={() => setPlaying(undefined)} />
        <footer><button type="button" onClick={showRecorder}><Microphone size={22}/>试录语音</button></footer>
        {open && <ChatVoiceDialog listen={listen} onClose={() => setOpen(false)} onSend={async text => {
            const now = Date.now();
            if (audio.current) audio.current.currentTime = 0;
            setMessage({ ...original, id: now, timestamp: now, content: text });
            setOpen(false);
        }} />}
    </main>;
}

createRoot(document.getElementById('root')!).render(<Preview />);
