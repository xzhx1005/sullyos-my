import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CaretRight, PaperPlaneTilt, SpinnerGap, X } from '@phosphor-icons/react';
import { useOS } from '../../../context/OSContext';
import type { CharacterProfile, StoryExtrasLineNote, StoryExtrasThreadMessage, StoryTheaterEntry } from '../../../types';
import {
    buildExtrasActorContext,
    buildExtrasLineMessages,
    findExtrasNoteInRange,
    makeExtrasNoteId,
    resolveExtrasNoteRange,
    resolveExtrasReality,
    splitExtrasSentences,
    type ExtrasSentence,
} from '../../../utils/extrasReading';
import type { StoryExtrasSection } from '../../../utils/storyExtras';
import { useModalOpenMarker } from '../../../utils/modalOpenMarker';
import { affinityInputsFromMessage, StoryOutput } from './StoryTheaterSession';

interface ExtrasReadingProps {
    entry: StoryTheaterEntry;
    section: StoryExtrasSection;
    sectionNumber: number;
    sectionCount: number;
    actors: CharacterProfile[];
    identityName: string;
    onEntryChange: (entry: StoryTheaterEntry) => Promise<void>;
}

const sentenceDomId = (noteId: string) => `extras-sentence-${noteId}`;

const formatExtrasTime = (timestamp: number): string => new Date(timestamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
});

const makeThreadMessageId = () => `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const ExtrasStoryParagraph: React.FC<{
    text: string;
    blockIndex: number;
    notes: StoryExtrasLineNote[];
    activeNoteId: string | null;
    pendingSelection: { blockIndex: number; start: number; end: number } | null;
    onOpen: (blockIndex: number, sentence: ExtrasSentence, blockText: string) => void;
}> = ({ text, blockIndex, notes, activeNoteId, pendingSelection, onOpen }) => {
    const sentences = useMemo(() => splitExtrasSentences(text), [text]);
    const ranges = useMemo(() => {
        const list: Array<{ note: StoryExtrasLineNote; start: number; end: number }> = [];
        for (const note of notes) {
            const range = resolveExtrasNoteRange(text, note);
            if (range) list.push({ note, ...range });
        }
        return list;
    }, [notes, text]);
    const nodes: React.ReactNode[] = [];
    let cursor = 0;
    for (const sentence of sentences) {
        if (sentence.start > cursor) nodes.push(<span key={`gap-${cursor}`}>{text.slice(cursor, sentence.start)}</span>);
        const hit = ranges.find(item => item.start < sentence.end && item.end > sentence.start);
        const pending = Boolean(pendingSelection && pendingSelection.blockIndex === blockIndex
            && pendingSelection.start <= sentence.start && sentence.end <= pendingSelection.end);
        const active = hit?.note.id === activeNoteId;
        const isNoteStart = Boolean(hit && hit.start >= sentence.start && hit.start < sentence.end);
        nodes.push(
            <span
                key={`sentence-${sentence.start}`}
                id={isNoteStart ? sentenceDomId(hit!.note.id) : undefined}
                role='button'
                tabIndex={0}
                onClick={event => { event.stopPropagation(); onOpen(blockIndex, sentence, text); }}
                onKeyDown={event => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    onOpen(blockIndex, sentence, text);
                }}
                className={hit
                    ? `cursor-pointer rounded-sm bg-rose-50 underline decoration-rose-300 decoration-2 underline-offset-4 ${active ? 'bg-rose-100' : ''}`
                    : pending
                        ? 'cursor-pointer rounded-sm bg-violet-100 underline decoration-violet-300 decoration-2 underline-offset-4'
                        : 'cursor-pointer rounded-sm hover:bg-stone-200/50'}
            >
                {text.slice(sentence.start, sentence.end)}
            </span>,
        );
        cursor = sentence.end;
    }
    if (cursor < text.length) nodes.push(<span key={`gap-${cursor}`}>{text.slice(cursor)}</span>);
    return <p>{nodes}</p>;
};

const ExtrasReading: React.FC<ExtrasReadingProps> = ({
    entry,
    section,
    sectionNumber,
    sectionCount,
    actors,
    identityName,
    onEntryChange,
}) => {
    const { apiConfig, memoryPalaceConfig, remoteVectorConfig, userProfile, addToast } = useOS();
    const actor = actors[0];
    const entryRef = useRef(entry);
    useEffect(() => {
        if (!entryRef.current || entry.updatedAt >= entryRef.current.updatedAt) entryRef.current = entry;
    }, [entry]);
    const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
    const [pendingSelection, setPendingSelection] = useState<{ blockIndex: number; start: number; end: number; blockText: string } | null>(null);
    const [draft, setDraft] = useState('');
    const [sendingNoteId, setSendingNoteId] = useState<string | null>(null);
    const [errorState, setErrorState] = useState<{ noteId: string; message: string } | null>(null);
    const sendingLockRef = useRef(false);
    const rootAnchorRef = useRef<HTMLSpanElement>(null);
    const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
    const notes = entry.extrasLineNotes || [];
    const activeNote = notes.find(note => note.id === activeNoteId) || null;
    useModalOpenMarker(Boolean(activeNote));

    useEffect(() => {
        setPortalTarget((rootAnchorRef.current?.closest('.meeting-reading') as HTMLElement | null) || document.body);
    }, []);

    const persistEntry = useCallback(async (next: StoryTheaterEntry): Promise<boolean> => {
        entryRef.current = next;
        try {
            await onEntryChange(next);
            return true;
        } catch (error: any) {
            addToast?.(`保存共读记录失败：${error?.message || error}`, 'error');
            return false;
        }
    }, [addToast, onEntryChange]);

    const patchNote = useCallback(async (
        noteId: string,
        updater: (note: StoryExtrasLineNote) => StoryExtrasLineNote,
    ) => {
        const current = entryRef.current;
        const currentNotes = current.extrasLineNotes || [];
        if (!currentNotes.some(note => note.id === noteId)) return;
        const next = {
            ...current,
            extrasLineNotes: currentNotes.map(note => note.id === noteId ? updater(note) : note),
            updatedAt: Date.now(),
        };
        await persistEntry(next);
    }, [persistEntry]);

    const handleSentenceClick = useCallback((blockIndex: number, sentence: ExtrasSentence, blockText: string) => {
        const current = entryRef.current;
        const currentNotes = current.extrasLineNotes || [];
        const covering = findExtrasNoteInRange(blockText, currentNotes, section.message.id, blockIndex, sentence.start, sentence.end);
        if (covering) {
            setPendingSelection(null);
            setActiveNoteId(covering.id);
            setDraft('');
            setErrorState(null);
            return;
        }
        setErrorState(null);
        setPendingSelection(previous => {
            if (!previous || previous.blockIndex !== blockIndex) {
                return { blockIndex, start: sentence.start, end: sentence.end, blockText };
            }
            return {
                blockIndex,
                start: Math.min(previous.start, sentence.start),
                end: Math.max(previous.end, sentence.end),
                blockText,
            };
        });
    }, [section.message.id]);

    const confirmPendingSelection = useCallback(async () => {
        if (!pendingSelection) return;
        const current = entryRef.current;
        const currentNotes = current.extrasLineNotes || [];
        const { blockIndex, start, end, blockText } = pendingSelection;
        const id = makeExtrasNoteId(current.id, section.message.id, blockIndex, start, end);
        const existing = currentNotes.find(note => note.id === id
            || (note.sectionId === section.message.id && note.blockIndex === blockIndex && note.start === start && note.end === end));
        if (existing) {
            setPendingSelection(null);
            setActiveNoteId(existing.id);
            setDraft('');
            setErrorState(null);
            return;
        }
        const overlapping = findExtrasNoteInRange(blockText, currentNotes, section.message.id, blockIndex, start, end);
        if (overlapping) {
            addToast?.('所选范围和已有划线重叠，请重新选择', 'error');
            return;
        }
        const now = Date.now();
        const note: StoryExtrasLineNote = {
            id,
            sectionId: section.message.id,
            blockIndex,
            start,
            end,
            quote: blockText.slice(start, end),
            context: blockText,
            thread: [],
            createdAt: now,
            updatedAt: now,
        };
        const saved = await persistEntry({ ...current, extrasLineNotes: [...currentNotes, note], updatedAt: now });
        if (!saved) return;
        setPendingSelection(null);
        setActiveNoteId(id);
        setDraft('');
        setErrorState(null);
    }, [addToast, persistEntry, pendingSelection, section.message.id]);

    const pendingSentenceCount = useMemo(() => {
        if (!pendingSelection) return 0;
        return splitExtrasSentences(pendingSelection.blockText)
            .filter(sentence => sentence.start >= pendingSelection.start && sentence.end <= pendingSelection.end)
            .length;
    }, [pendingSelection]);

    const sendMessage = useCallback(async (note: StoryExtrasLineNote, options?: { retryReaderMessageId?: string }) => {
        if (!actor) {
            addToast?.('找不到这篇番外的角色', 'error');
            return;
        }
        if (!apiConfig?.baseUrl || !apiConfig?.model) {
            addToast?.('还没有配置主对话 API', 'error');
            return;
        }
        if (sendingNoteId || sendingLockRef.current) return;
        const currentEntry = entryRef.current;
        const latestNote = (currentEntry.extrasLineNotes || []).find(item => item.id === note.id) || note;
        const text = draft.trim();
        const retryId = options?.retryReaderMessageId;
        let thread = latestNote.thread.map(message => ({ ...message }));
        let latestReaderMessageId: string | undefined;
        if (retryId) {
            if (!thread.some(message => message.id === retryId)) return;
            latestReaderMessageId = retryId;
            thread = thread.map(message => message.id === retryId ? { ...message, failed: false } : message);
        } else if (text) {
            const readerMessage: StoryExtrasThreadMessage = {
                id: makeThreadMessageId(),
                role: 'reader',
                text,
                createdAt: Date.now(),
            };
            thread.push(readerMessage);
            latestReaderMessageId = readerMessage.id;
        } else if (latestNote.thread.length > 0) {
            return;
        }
        const latestReader = latestReaderMessageId ? thread.find(message => message.id === latestReaderMessageId) : undefined;
        const history = thread.filter(message => message.id !== latestReaderMessageId && !message.failed).slice(-6);
        sendingLockRef.current = true;
        try {
            await patchNote(latestNote.id, current => ({ ...current, thread, updatedAt: Date.now() }));
            if (!retryId) setDraft('');
            setErrorState(null);
            setSendingNoteId(latestNote.id);
            const { buildExtrasCompanionContext, requestExtrasCompletion } = await import('../../../utils/extrasReadingApi');
            const companionContext = await buildExtrasCompanionContext({
                entry: currentEntry,
                actor,
                maskName: identityName,
                userProfile,
                query: `${latestNote.quote}\n${latestNote.context}`,
                embedding: memoryPalaceConfig?.embedding,
                remoteVectorConfig,
            });
            const messages = buildExtrasActorContext({
                companionContext,
                messages: buildExtrasLineMessages({
                    entry: currentEntry,
                    actorName: actor.name,
                    identityName,
                    reality: resolveExtrasReality(currentEntry),
                    sectionNumber,
                    sectionCount,
                }, {
                    note: latestNote,
                    history,
                    latestReaderText: latestReader?.text,
                }),
            });
            const reply = await requestExtrasCompletion({
                apiConfig,
                messages,
                charId: actor.id,
                charName: actor.name,
                purpose: '番外共读',
            });
            const companionMessage: StoryExtrasThreadMessage = {
                id: makeThreadMessageId(),
                role: 'companion',
                text: reply,
                createdAt: Date.now(),
            };
            await patchNote(latestNote.id, current => ({
                ...current,
                thread: [
                    ...current.thread.map(message => message.id === latestReaderMessageId ? { ...message, failed: false } : message),
                    companionMessage,
                ],
                updatedAt: Date.now(),
            }));
        } catch (error: any) {
            if (latestReaderMessageId) {
                await patchNote(latestNote.id, current => ({
                    ...current,
                    thread: current.thread.map(message => message.id === latestReaderMessageId ? { ...message, failed: true } : message),
                    updatedAt: Date.now(),
                }));
            }
            setErrorState({ noteId: latestNote.id, message: error?.message || String(error) });
        } finally {
            sendingLockRef.current = false;
            setSendingNoteId(null);
        }
    }, [actor, addToast, apiConfig, draft, identityName, memoryPalaceConfig?.embedding, patchNote, remoteVectorConfig, sectionCount, sectionNumber, sendingNoteId, userProfile]);

    const jumpToSentence = (note: StoryExtrasLineNote) => {
        setActiveNoteId(null);
        requestAnimationFrame(() => {
            document.getElementById(sentenceDomId(note.id))?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        });
    };

    return <>
        <span ref={rootAnchorRef} className='hidden' aria-hidden='true' />
        <StoryOutput
            content={section.message.content}
            affinityInputs={affinityInputsFromMessage(section.message, actors)}
            forceReading
            renderStoryBlock={(block, blockIndex) => (
                <ExtrasStoryParagraph
                    text={block.text}
                    blockIndex={blockIndex}
                    notes={notes.filter(note => note.sectionId === section.message.id && note.blockIndex === blockIndex)}
                    activeNoteId={activeNoteId}
                    pendingSelection={pendingSelection}
                    onOpen={handleSentenceClick}
                />
            )}
        />
        {portalTarget && createPortal(<>
        {pendingSelection && <div className='fixed inset-x-0 bottom-24 z-[70] px-5 pointer-events-none'>
            <div className='mx-auto flex max-w-2xl pointer-events-auto items-center gap-3 rounded-2xl bg-slate-900 px-4 py-3 text-white shadow-xl'>
                <span className='min-w-0 flex-1 text-xs font-semibold'>已选 {pendingSentenceCount} 句{pendingSentenceCount === 1 ? '，再点一句可扩选' : ''}</span>
                <button type='button' onClick={() => setPendingSelection(null)} className='h-8 px-3 rounded-full text-xs font-bold text-slate-300'>取消</button>
                <button type='button' onClick={() => void confirmPendingSelection()} className='h-8 px-4 rounded-full bg-white text-xs font-bold text-slate-900'>给TA看</button>
            </div>
        </div>}
        {activeNote && <div className='fixed inset-0 z-[85] flex items-end bg-slate-900/30' onClick={() => { setActiveNoteId(null); setErrorState(null); }} role='presentation'>
            <div className='story-safe-sheet flex max-h-[78vh] w-full flex-col rounded-t-3xl bg-stone-100 px-5 pt-4 shadow-2xl' onClick={event => event.stopPropagation()} role='dialog' aria-modal='true' aria-labelledby='extras-line-title'>
                <div className='mx-auto mb-3 h-1 w-9 rounded-full bg-slate-300' />
                <div className='flex items-start gap-3'>
                    <div className='min-w-0 flex-1 border-l-2 border-rose-300 pl-3'>
                        <p id='extras-line-title' className='font-serif text-sm leading-6 text-slate-800'>{activeNote.quote}</p>
                    </div>
                    <button type='button' onClick={() => jumpToSentence(activeNote)} className='shrink-0 text-[10px] font-bold text-slate-500 flex items-center gap-0.5' aria-label='回到原文这句话'>
                        看原文<CaretRight size={11} />
                    </button>
                    <button type='button' onClick={() => { setActiveNoteId(null); setErrorState(null); }} className='w-8 h-8 shrink-0 rounded-full grid place-items-center text-slate-400' aria-label='关闭划线对话'><X size={16} /></button>
                </div>
                <div className='mt-2 text-[10px] text-slate-400'>划线 · {formatExtrasTime(activeNote.createdAt)}</div>
                <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-slate-200 mt-3 pt-4'>
                    {activeNote.thread.length === 0 && <p className='pb-3 text-[11px] leading-5 text-slate-400'>写下想说的话，或直接发送这句话给{actor?.name || 'TA'}。</p>}
                    {activeNote.thread.map(message => message.role === 'companion'
                        ? <div key={message.id} className='mb-4'>
                            <div className='text-[10px] text-slate-400'>{actor?.name || '共读者'} · {formatExtrasTime(message.createdAt)}</div>
                            <p className='mt-1 text-sm leading-7 text-slate-700 whitespace-pre-wrap'>{message.text}</p>
                        </div>
                        : <div key={message.id} className='mb-4 flex flex-col items-end'>
                            <div className='text-[10px] text-slate-400'>{formatExtrasTime(message.createdAt)} · 读者</div>
                            <div className={`mt-1 max-w-[85%] rounded-2xl rounded-br-sm px-3 py-2 text-sm leading-6 whitespace-pre-wrap ${message.failed ? 'bg-rose-50 text-rose-700' : 'bg-stone-200 text-slate-700'}`}>{message.text}</div>
                            {message.failed && <button type='button' disabled={sendingNoteId === activeNote.id} onClick={() => void sendMessage(activeNote, { retryReaderMessageId: message.id })} className='mt-1 text-[10px] font-bold text-rose-500 disabled:opacity-40'>未送达 · 重试</button>}
                        </div>)}
                    {sendingNoteId === activeNote.id && <div className='mb-4 flex items-center gap-2 text-[10px] text-slate-400'><SpinnerGap size={13} className='animate-spin' />{actor?.name || '共读者'}正在想…</div>}
                    {errorState?.noteId === activeNote.id && !activeNote.thread.some(message => message.failed) && <div className='mb-3 flex items-center gap-2 text-[11px] text-rose-500'>
                        <span className='min-w-0 flex-1'>{errorState.message}</span>
                        <button type='button' disabled={sendingNoteId === activeNote.id} onClick={() => void sendMessage(activeNote)} className='shrink-0 font-bold disabled:opacity-40'>重试</button>
                    </div>}
                </div>
                <div className='shrink-0 pt-3 border-t border-slate-200 flex items-center gap-2'>
                    <input
                        value={draft}
                        onChange={event => setDraft(event.target.value)}
                        onKeyDown={event => {
                            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                            event.preventDefault();
                            void sendMessage(activeNote);
                        }}
                        placeholder={activeNote.thread.length > 0 ? '回复…' : `写一句，或直接发送给${actor?.name || 'TA'}…`}
                        disabled={sendingNoteId === activeNote.id}
                        className='min-w-0 flex-1 h-11 rounded-full bg-white border border-slate-200 px-4 text-sm outline-none disabled:opacity-60'
                    />
                    <button type='button' disabled={sendingNoteId === activeNote.id || (!draft.trim() && activeNote.thread.length > 0)} onClick={() => void sendMessage(activeNote)} aria-label='发送' className='w-11 h-11 shrink-0 rounded-full bg-slate-900 text-white grid place-items-center disabled:opacity-30'>
                        <PaperPlaneTilt size={18} />
                    </button>
                </div>
            </div>
        </div>}
        </>, portalTarget)}
    </>;
};

export default ExtrasReading;
