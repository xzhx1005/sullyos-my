import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, BookmarkSimple, BookOpen, Books, CaretLeft, CaretRight, ChatCircleDots, GearSix, SpinnerGap, Trash, X } from '@phosphor-icons/react';
import { useOS } from '../context/OSContext';
import type { StoryExtrasLineNote, StoryExtrasReality, StoryTheaterEntry, StoryTheaterMask } from '../types';
import { DB } from '../utils/db';
import { buildStoryExtrasSections, isStoryInExtras, type StoryExtrasSection } from '../utils/storyExtras';
import { normalizeStoryTheater, resolveStoryTheaterMask, storyTheaterThreadId } from '../utils/storyTheater';
import ExtrasReading from '../components/date/story/ExtrasReading';
import { StoryTheaterThemeProvider } from '../components/date/story/StoryTheaterTheme';
import { useModalOpenMarker } from '../utils/modalOpenMarker';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import { deleteStoryTheaterData } from '../utils/storyTheaterDeletion';
import {
    buildExtrasActorContext,
    buildExtrasReviewMessages,
    EXTRAS_REALITY_LABELS,
    extractExtrasStoryBlocks,
    formatExtrasTime,
    resolveExtrasReality,
} from '../utils/extrasReading';

interface ReaderProps {
    entry: StoryTheaterEntry;
    masks: StoryTheaterMask[];
    onBack: () => void;
    onEntryChange: (entry: StoryTheaterEntry) => Promise<void>;
}

const EXTRAS_READER_STYLE = {
    '--story-bg': 'var(--meeting-paper)',
    '--story-surface': 'var(--meeting-paper)',
    '--story-raised': 'var(--meeting-paper)',
    '--story-ink': 'var(--meeting-ink)',
    '--story-muted': 'var(--meeting-muted)',
} as React.CSSProperties;

interface ExtrasReaderSettings {
    fontSize: number;
    lineHeight: number;
}

const EXTRAS_SETTINGS_STORAGE_KEY = 'sully_extras_reader_settings';
const DEFAULT_EXTRAS_READER_SETTINGS: ExtrasReaderSettings = { fontSize: 20, lineHeight: 2 };
const clampExtrasFontSize = (value: number) => Math.min(30, Math.max(15, Math.round(value)));
const clampExtrasLineHeight = (value: number) => Math.min(2.8, Math.max(1.5, Math.round(value * 10) / 10));

const loadExtrasReaderSettings = (): ExtrasReaderSettings => {
    try {
        const raw = localStorage.getItem(EXTRAS_SETTINGS_STORAGE_KEY);
        if (!raw) return DEFAULT_EXTRAS_READER_SETTINGS;
        const parsed = JSON.parse(raw);
        return {
            fontSize: clampExtrasFontSize(Number(parsed?.fontSize) || DEFAULT_EXTRAS_READER_SETTINGS.fontSize),
            lineHeight: clampExtrasLineHeight(Number(parsed?.lineHeight) || DEFAULT_EXTRAS_READER_SETTINGS.lineHeight),
        };
    } catch {
        return DEFAULT_EXTRAS_READER_SETTINGS;
    }
};

const ExtrasReader: React.FC<ReaderProps> = ({ entry, masks, onBack, onEntryChange }) => {
    const { characters, userProfile, apiConfig, memoryPalaceConfig, remoteVectorConfig, addToast } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
    const [sections, setSections] = useState<StoryExtrasSection[] | null>(null);
    const [loadError, setLoadError] = useState('');
    const [sectionIndex, setSectionIndex] = useState(0);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [readerSettings, setReaderSettings] = useState<ExtrasReaderSettings>(loadExtrasReaderSettings);
    const [reviewOpen, setReviewOpen] = useState(false);
    const [reviewing, setReviewing] = useState(false);
    const [bookmarksOpen, setBookmarksOpen] = useState(false);
    const reviewLockRef = useRef(false);
    const pendingJumpNoteRef = useRef<string | null>(null);
    const mainRef = useRef<HTMLElement>(null);
    const entryRef = useRef(entry);
    useEffect(() => {
        if (!entryRef.current || entry.updatedAt >= entryRef.current.updatedAt) entryRef.current = entry;
    }, [entry]);
    const actors = useMemo(() => characters.filter(character => entry.characterIds.includes(character.id)), [characters, entry.characterIds]);
    const actor = actors[0];
    const mask = useMemo(() => resolveStoryTheaterMask(entry.mask, userProfile, characters, masks), [characters, entry.mask, masks, userProfile]);
    const current = sections?.[sectionIndex];
    const reality = resolveExtrasReality(entry);
    const review = entry.extrasReview;
    useModalOpenMarker(settingsOpen || reviewOpen || bookmarksOpen);
    const bookmarks = useMemo(() => {
        const order = new Map<number, number>();
        (sections || []).forEach((item, index) => order.set(item.message.id, index));
        return (entry.extrasLineNotes || [])
            .map(note => ({ note, order: order.get(note.sectionId) }))
            .filter((item): item is { note: StoryExtrasLineNote; order: number } => item.order !== undefined)
            .sort((a, b) => a.order - b.order || a.note.blockIndex - b.note.blockIndex || a.note.start - b.note.start || a.note.createdAt - b.note.createdAt)
            .map(item => ({ note: item.note, sectionNumber: item.order + 1 }));
    }, [entry.extrasLineNotes, sections]);

    const load = useCallback(async () => {
        setSections(null);
        setLoadError('');
        setSectionIndex(0);
        try {
            const rows = await DB.getMessagesByCharId(storyTheaterThreadId(entry.id), true);
            const storyRows = rows.filter(message => message.metadata?.source === 'story_theater');
            setSections(buildStoryExtrasSections(storyRows));
        } catch (error: any) {
            console.error('[Extras] failed to load story', error);
            setLoadError(error?.message || '正文读取失败');
        }
    }, [entry.id]);

    useEffect(() => { void load(); }, [load]);
    useEffect(() => {
        const pendingNoteId = pendingJumpNoteRef.current;
        if (pendingNoteId) {
            pendingJumpNoteRef.current = null;
            requestAnimationFrame(() => {
                const target = document.getElementById(`extras-sentence-${pendingNoteId}`);
                if (target) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
                else if (mainRef.current) mainRef.current.scrollTop = 0;
            });
            return;
        }
        if (mainRef.current) mainRef.current.scrollTop = 0;
    }, [sectionIndex]);

    const jumpToBookmark = useCallback((note: StoryExtrasLineNote) => {
        setBookmarksOpen(false);
        const targetIndex = (sections || []).findIndex(item => item.message.id === note.sectionId);
        if (targetIndex < 0) {
            addToast?.('这句话所在的节已经不在了', 'error');
            return;
        }
        if (targetIndex === sectionIndex) {
            requestAnimationFrame(() => {
                const target = document.getElementById(`extras-sentence-${note.id}`);
                if (target) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
            });
            return;
        }
        pendingJumpNoteRef.current = note.id;
        setSectionIndex(targetIndex);
    }, [addToast, sectionIndex, sections]);

    const updateReaderSettings = useCallback((patch: Partial<ExtrasReaderSettings>) => {
        setReaderSettings(currentSettings => {
            const next = {
                fontSize: clampExtrasFontSize(patch.fontSize ?? currentSettings.fontSize),
                lineHeight: clampExtrasLineHeight(patch.lineHeight ?? currentSettings.lineHeight),
            };
            try { localStorage.setItem(EXTRAS_SETTINGS_STORAGE_KEY, JSON.stringify(next)); } catch { /* 本地偏好写入失败时仍生效本次阅读 */ }
            return next;
        });
    }, []);

    const changeReality = useCallback(async (nextReality: StoryExtrasReality) => {
        const latest = entryRef.current;
        if (resolveExtrasReality(latest) === nextReality) return;
        const previous = latest;
        const next = { ...latest, extrasReality: nextReality, updatedAt: Date.now() };
        entryRef.current = next;
        try {
            await onEntryChange(next);
            addToast?.(`已切换为「${EXTRAS_REALITY_LABELS[nextReality]}」，之后的共读会按这个口吻回复`, 'success');
        } catch (error: any) {
            entryRef.current = previous;
            addToast?.(`保存失败：${error?.message || error}`, 'error');
        }
    }, [addToast, onEntryChange]);

    const generateReview = useCallback(async () => {
        if (reviewing || reviewLockRef.current) return;
        const latest = entryRef.current;
        if (!actor) { addToast?.('找不到这篇番外的角色', 'error'); return; }
        if (!apiConfig?.baseUrl || !apiConfig?.model) { addToast?.('还没有配置主对话 API', 'error'); return; }
        const storySections = (sections || []).map((item, index) => ({
            number: index + 1,
            text: extractExtrasStoryBlocks(item.message.content).join('\n\n'),
        })).filter(item => item.text.trim());
        if (storySections.length === 0) { addToast?.('这篇番外还没有可读的正文', 'error'); return; }
        reviewLockRef.current = true;
        setReviewing(true);
        try {
            const { buildExtrasCompanionContext, requestExtrasCompletion } = await import('../utils/extrasReadingApi');
            const companionContext = await buildExtrasCompanionContext({
                entry: latest,
                actor,
                maskName: mask.name,
                userProfile,
                query: `${latest.title}\n${latest.premise}`,
                embedding: memoryPalaceConfig?.embedding,
                remoteVectorConfig,
            });
            const messages = buildExtrasActorContext({
                companionContext,
                messages: buildExtrasReviewMessages({
                    entry: latest,
                    actorName: actor.name,
                    identityName: mask.name,
                    reality: resolveExtrasReality(latest),
                    sections: storySections,
                }),
            });
            const text = await requestExtrasCompletion({
                apiConfig,
                messages,
                charId: actor.id,
                charName: actor.name,
                purpose: '番外整篇评论',
            });
            const now = Date.now();
            const currentEntry = entryRef.current;
            const next = {
                ...currentEntry,
                extrasReview: {
                    text,
                    characterId: actor.id,
                    characterName: actor.name,
                    createdAt: currentEntry.extrasReview?.createdAt || now,
                    updatedAt: now,
                },
                updatedAt: now,
            };
            entryRef.current = next;
            await onEntryChange(next);
            addToast?.('整篇评论写好了', 'success');
        } catch (error: any) {
            addToast?.(`整篇评论生成失败：${error?.message || error}`, 'error');
        } finally {
            reviewLockRef.current = false;
            setReviewing(false);
        }
    }, [actor, addToast, apiConfig, mask.name, memoryPalaceConfig?.embedding, onEntryChange, remoteVectorConfig, reviewing, sections, userProfile]);

    const confirmRewriteReview = useCallback(async () => {
        const ok = await requestConfirm({
            title: '重写整篇评论？',
            message: '现在的整篇评论会被新写的内容覆盖。',
            confirmText: '重写',
            variant: 'danger',
        });
        if (ok) await generateReview();
    }, [generateReview, requestConfirm]);

    return <div className='meeting-reading relative h-full w-full flex flex-col bg-stone-100 text-slate-800' data-reading-preset='paper' style={{ ...EXTRAS_READER_STYLE, '--meeting-font-size': `${readerSettings.fontSize}px`, '--meeting-line-height': String(readerSettings.lineHeight) } as React.CSSProperties}>
        <header className='meeting-story-header story-safe-header shrink-0 border-b border-slate-200 bg-stone-100/95'>
            <div className='h-16 px-4 flex items-center gap-3'>
                <button type='button' onClick={onBack} className='w-9 h-9 shrink-0 rounded-full grid place-items-center' aria-label='返回番外列表'><ArrowLeft size={20} /></button>
                <div className='min-w-0 flex-1'>
                    <div className='text-[9px] tracking-[.2em] font-bold text-violet-500'>完结番外 · 只读</div>
                    <h1 className='font-serif font-semibold truncate'>{entry.title}</h1>
                </div>
                <button type='button' disabled={!current} onClick={() => setReviewOpen(true)} className='h-9 shrink-0 px-3 rounded-full border border-slate-200 bg-white text-[10px] font-bold text-violet-600 flex items-center gap-1.5 disabled:opacity-30' aria-label='打开整篇评论'><ChatCircleDots size={15} />整篇评论</button>
                <button type='button' onClick={() => setBookmarksOpen(true)} className='relative w-9 h-9 shrink-0 rounded-full border border-slate-200 bg-white grid place-items-center text-violet-600' aria-label='打开书签'>
                    <BookmarkSimple size={16} />
                    {bookmarks.length > 0 && <span className='absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-violet-500 text-white text-[9px] font-bold grid place-items-center tabular-nums'>{bookmarks.length}</span>}
                </button>
                <button type='button' onClick={() => setSettingsOpen(true)} className='w-9 h-9 shrink-0 rounded-full border border-slate-200 bg-white grid place-items-center text-violet-600' aria-label='打开阅读设置'><GearSix size={16} /></button>
            </div>
        </header>

        <main ref={mainRef} className='meeting-reading-page story-page-scroll flex-1 overflow-y-auto px-5 py-7'>
            {loadError ? <section className='h-full grid place-items-center text-center'>
                <div><BookOpen size={34} className='mx-auto text-slate-300' /><h2 className='mt-4 text-base font-semibold'>这部番外暂时没能打开</h2><p className='mt-2 text-[11px] text-slate-500'>{loadError}</p><button type='button' onClick={() => void load()} className='mt-5 h-10 px-5 rounded-xl bg-slate-900 text-white text-xs font-bold'>重试</button></div>
            </section> : sections === null ? <div className='h-full grid place-items-center text-violet-500'><SpinnerGap size={25} className='animate-spin' /></div> : sections.length === 0 ? <section className='py-16 text-center border-y border-slate-200'><BookOpen size={34} className='mx-auto text-slate-300' /><p className='mt-4 text-sm text-slate-500'>这部番外还没有可阅读的正文</p></section> : current ? <div className='max-w-2xl mx-auto'>
                <div className='mb-7 pb-4 border-b border-slate-200 flex items-end justify-between gap-4'>
                    <div><div className='text-[9px] tracking-[.2em] font-bold text-violet-500'>第 {sectionIndex + 1} 节</div><p className='mt-1 text-[10px] text-slate-400'>{mask.name} · {actors.map(actor => actor.name).join('、') || '原剧情角色'}</p></div>
                    <span className='shrink-0 text-[10px] text-slate-400'>共 {sections.length} 节</span>
                </div>
                <article key={current.id} className='space-y-8'>
                    {current.userMessage && <section className='meeting-user-turn pl-4 border-l-2 border-violet-300'><div className='meeting-user-label text-[9px] tracking-[.16em] font-bold text-violet-500'>你写下</div><p className='meeting-prose mt-2 text-sm leading-7 text-slate-600 whitespace-pre-wrap italic'>{current.userMessage.content}</p></section>}
                    <ExtrasReading entry={entry} section={current} sectionNumber={sectionIndex + 1} sectionCount={sections.length} actors={actors} identityName={mask.name} onEntryChange={onEntryChange} />
                </article>
            </div> : null}
        </main>

        {current && sections && <footer className='meeting-story-footer story-safe-footer shrink-0 px-5 pt-3 border-t border-slate-200 bg-stone-100/95'>
            <nav className='max-w-2xl mx-auto flex items-center justify-between gap-3' aria-label='番外章节导航'>
                <button type='button' disabled={sectionIndex === 0} onClick={() => setSectionIndex(index => Math.max(0, index - 1))} className='h-10 px-3 rounded-xl border border-slate-200 bg-white text-xs font-bold flex items-center gap-1 disabled:opacity-25'><CaretLeft size={15} />上一节</button>
                <span className='text-[10px] text-slate-400'>{sectionIndex + 1} / {sections.length}</span>
                <button type='button' disabled={sectionIndex >= sections.length - 1} onClick={() => setSectionIndex(index => Math.min(sections.length - 1, index + 1))} className='h-10 px-3 rounded-xl border border-slate-200 bg-white text-xs font-bold flex items-center gap-1 disabled:opacity-25'>下一节<CaretRight size={15} /></button>
            </nav>
        </footer>}

        {bookmarksOpen && <div className='fixed inset-0 z-[75] flex items-end bg-slate-900/30' onClick={() => setBookmarksOpen(false)} role='presentation'>
            <div className='story-safe-sheet flex max-h-[72vh] w-full flex-col rounded-t-3xl bg-stone-100 px-5 pt-4 pb-5 shadow-2xl' onClick={event => event.stopPropagation()} role='dialog' aria-modal='true' aria-labelledby='extras-bookmarks-title'>
                <div className='mx-auto mb-3 h-1 w-9 rounded-full bg-slate-300' />
                <div className='flex items-start justify-between gap-4 pb-3'>
                    <div><div className='text-[9px] tracking-[.18em] font-bold text-violet-500'>书签</div><h2 id='extras-bookmarks-title' className='mt-1 font-serif text-base font-semibold'>{entry.title}</h2></div>
                    <button type='button' onClick={() => setBookmarksOpen(false)} className='w-8 h-8 rounded-full grid place-items-center text-slate-400' aria-label='关闭书签'><X size={16} /></button>
                </div>
                <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-slate-200'>
                    {bookmarks.length === 0
                        ? <p className='py-10 text-center text-xs text-slate-400'>还没有划线的句子</p>
                        : <ul className='divide-y divide-slate-200'>
                            {bookmarks.map(({ note, sectionNumber }) => <li key={note.id}>
                                <button type='button' onClick={() => jumpToBookmark(note)} className='w-full py-3 text-left active:bg-stone-200/40'>
                                    <span className='flex items-center gap-2 text-[10px] text-slate-400'><span className='font-bold text-violet-500'>第 {sectionNumber} 节</span><span>{formatExtrasTime(note.createdAt)}</span></span>
                                    <span className='mt-1 block font-serif text-sm leading-6 text-slate-700'>{note.quote}</span>
                                </button>
                            </li>)}
                        </ul>}
                </div>
            </div>
        </div>}

        {settingsOpen && <div className='fixed inset-0 z-[75] flex items-end bg-slate-900/30' onClick={() => setSettingsOpen(false)} role='presentation'>
            <div className='story-safe-sheet flex max-h-[72vh] w-full flex-col rounded-t-3xl bg-stone-100 px-5 pt-4 pb-5 shadow-2xl' onClick={event => event.stopPropagation()} role='dialog' aria-modal='true' aria-labelledby='extras-settings-title'>
                <div className='mx-auto mb-3 h-1 w-9 rounded-full bg-slate-300' />
                <div className='flex items-start justify-between gap-4 pb-3'>
                    <div><div className='text-[9px] tracking-[.18em] font-bold text-violet-500'>阅读设置</div><h2 id='extras-settings-title' className='mt-1 font-serif text-base font-semibold'>{entry.title}</h2></div>
                    <button type='button' onClick={() => setSettingsOpen(false)} className='w-8 h-8 rounded-full grid place-items-center text-slate-400' aria-label='关闭阅读设置'><X size={16} /></button>
                </div>
                <div className='border-t border-slate-200 pt-4 space-y-4'>
                    <div className='flex items-center justify-between gap-4'>
                        <div><div className='text-xs font-semibold text-slate-700'>字号</div><div className='text-[10px] text-slate-400'>正文文字大小</div></div>
                        <div className='flex items-center gap-2'>
                            <button type='button' disabled={readerSettings.fontSize <= 15} onClick={() => updateReaderSettings({ fontSize: readerSettings.fontSize - 1 })} className='w-9 h-9 rounded-full border border-slate-200 bg-white text-sm font-bold text-slate-600 disabled:opacity-30' aria-label='减小字号'>A-</button>
                            <span className='w-12 text-center text-xs font-bold text-slate-700'>{readerSettings.fontSize}px</span>
                            <button type='button' disabled={readerSettings.fontSize >= 30} onClick={() => updateReaderSettings({ fontSize: readerSettings.fontSize + 1 })} className='w-9 h-9 rounded-full border border-slate-200 bg-white text-sm font-bold text-slate-600 disabled:opacity-30' aria-label='增大字号'>A+</button>
                        </div>
                    </div>
                    <div className='flex items-center justify-between gap-4'>
                        <div><div className='text-xs font-semibold text-slate-700'>行距</div><div className='text-[10px] text-slate-400'>正文行与行之间的距离</div></div>
                        <div className='flex items-center gap-2'>
                            <button type='button' disabled={readerSettings.lineHeight <= 1.5} onClick={() => updateReaderSettings({ lineHeight: readerSettings.lineHeight - 0.1 })} className='w-9 h-9 rounded-full border border-slate-200 bg-white text-sm font-bold text-slate-600 disabled:opacity-30' aria-label='减小行距'>-</button>
                            <span className='w-12 text-center text-xs font-bold text-slate-700'>{readerSettings.lineHeight.toFixed(1)}</span>
                            <button type='button' disabled={readerSettings.lineHeight >= 2.8} onClick={() => updateReaderSettings({ lineHeight: readerSettings.lineHeight + 0.1 })} className='w-9 h-9 rounded-full border border-slate-200 bg-white text-sm font-bold text-slate-600 disabled:opacity-30' aria-label='增大行距'>+</button>
                        </div>
                    </div>
                    <div className='flex items-center justify-between gap-4 border-t border-slate-200 pt-4'>
                        <div><div className='text-xs font-semibold text-slate-700'>真实 / 架空</div><div className='text-[10px] text-slate-400'>只影响之后的共读口吻</div></div>
                        <div className='flex items-center gap-1.5'>
                            {(['real', 'fiction'] as const).map(option => <button key={option} type='button' onClick={() => void changeReality(option)} aria-pressed={reality === option} className={`h-9 px-4 rounded-full border text-xs font-bold ${reality === option ? (option === 'real' ? 'border-rose-300 bg-rose-50 text-rose-600' : 'border-violet-300 bg-violet-50 text-violet-600') : 'border-slate-200 bg-white text-slate-500'}`}>{EXTRAS_REALITY_LABELS[option]}</button>)}
                        </div>
                    </div>
                </div>
            </div>
        </div>}

        {reviewOpen && <div className='fixed inset-0 z-[75] flex items-end bg-slate-900/30' onClick={() => { if (!reviewing) setReviewOpen(false); }} role='presentation'>
            <div className='story-safe-sheet flex max-h-[78vh] w-full flex-col rounded-t-3xl bg-stone-100 px-5 pt-4 shadow-2xl' onClick={event => event.stopPropagation()} role='dialog' aria-modal='true' aria-labelledby='extras-review-title'>
                <div className='mx-auto mb-3 h-1 w-9 rounded-full bg-slate-300' />
                <div className='flex items-start justify-between gap-4 pb-3'>
                    <div><div className='text-[9px] tracking-[.18em] font-bold text-violet-500'>整篇评论</div><h2 id='extras-review-title' className='mt-1 font-serif text-base font-semibold'>{entry.title}</h2></div>
                    <button type='button' disabled={reviewing} onClick={() => setReviewOpen(false)} className='w-8 h-8 rounded-full grid place-items-center text-slate-400 disabled:opacity-30' aria-label='关闭整篇评论'><X size={16} /></button>
                </div>
                <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-slate-200 py-4'>
                    {review
                        ? <><div className='text-[10px] text-slate-400'>{review.characterName} · {new Date(review.updatedAt).toLocaleString('zh-CN')}</div><p className='mt-3 font-serif text-[15px] leading-8 text-slate-800 whitespace-pre-wrap'>{review.text}</p></>
                        : <p className='py-10 text-center text-xs text-slate-400'>{actor ? '还没有整篇评论' : '找不到这篇番外的角色'}</p>}
                </div>
                <div className='shrink-0 pt-3 border-t border-slate-200'>
                    {review
                        ? <button type='button' disabled={reviewing || !actor} onClick={() => void confirmRewriteReview()} className='w-full h-11 rounded-2xl bg-slate-900 text-white text-xs font-bold disabled:opacity-40'>{reviewing ? '正在读完整篇…' : '重写整篇评论'}</button>
                        : <button type='button' disabled={reviewing || !actor} onClick={() => void generateReview()} className='w-full h-11 rounded-2xl bg-slate-900 text-white text-xs font-bold disabled:opacity-40'>{reviewing ? '正在读完整篇…' : `请${actor?.name || '角色'}写整篇评论`}</button>}
                </div>
            </div>
        </div>}
        {confirmDialog}
    </div>;
};

const ExtrasAppContent: React.FC = () => {
    const { closeApp, characters, remoteVectorConfig, addToast } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
    const [entries, setEntries] = useState<StoryTheaterEntry[] | null>(null);
    const [masks, setMasks] = useState<StoryTheaterMask[]>([]);
    const [loadError, setLoadError] = useState('');
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [deletingId, setDeletingId] = useState<string | null>(null);

    const load = useCallback(async () => {
        setEntries(null);
        setLoadError('');
        try {
            const [storedEntries, storedMasks] = await Promise.all([DB.getStoryTheaters(), DB.getStoryTheaterMasks()]);
            setEntries(storedEntries.map(normalizeStoryTheater).filter(isStoryInExtras).sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0)));
            setMasks(storedMasks);
        } catch (error: any) {
            console.error('[Extras] failed to load library', error);
            setLoadError(error?.message || '番外列表读取失败');
        }
    }, []);

    const deleteEntry = useCallback(async (entry: StoryTheaterEntry) => {
        if (deletingId) return;
        const mirrorNotice = entry.writesToCharacterMemory ? '同步到角色聊天记录里的剧情陪伴记录也会删除；' : '';
        const ok = await requestConfirm({
            title: `删除番外「${entry.title}」？`,
            message: `正文、事件盒和本剧情专属记忆会一起删除。${mirrorNotice}已经整理成角色长期记忆的内容不会受影响。删除后无法恢复。`,
            confirmText: '删除番外',
            variant: 'danger',
        });
        if (!ok) return;
        setDeletingId(entry.id);
        try {
            const result = await deleteStoryTheaterData(entry, remoteVectorConfig);
            setEntries(current => current?.filter(item => item.id !== entry.id) || current);
            addToast(
                result.remoteVectorDeleteFailures > 0
                    ? `番外已删除；${result.remoteVectorDeleteFailures} 条远端向量暂未同步，请检查网络`
                    : `番外「${entry.title}」已删除`,
                result.remoteVectorDeleteFailures > 0 ? 'info' : 'success',
            );
        } catch (error: any) {
            addToast(`删除番外失败：${error?.message || error}`, 'error');
        } finally {
            setDeletingId(null);
        }
    }, [addToast, deletingId, remoteVectorConfig, requestConfirm]);

    const persistExtrasEntry = useCallback(async (next: StoryTheaterEntry) => {
        const normalized = normalizeStoryTheater(next);
        await DB.saveStoryTheater(normalized);
        setEntries(current => current ? current.map(item => item.id === normalized.id ? normalized : item) : current);
    }, []);

    useEffect(() => { void load(); }, [load]);
    const selected = entries?.find(entry => entry.id === selectedId);
    if (selected) return <ExtrasReader key={selected.id} entry={selected} masks={masks} onBack={() => setSelectedId(null)} onEntryChange={persistExtrasEntry} />;

    return <div className='h-full w-full flex flex-col bg-stone-100 text-slate-800'>
        <header className='story-safe-header shrink-0 border-b border-slate-200 bg-stone-100/95'>
            <div className='h-16 px-4 flex items-center gap-3'>
                <button type='button' onClick={closeApp} className='w-9 h-9 rounded-full grid place-items-center' aria-label='返回桌面'><ArrowLeft size={20} /></button>
                <div className='flex items-center gap-2'><Books size={22} className='text-violet-500' /><h1 className='font-serif text-lg font-semibold'>番外</h1></div>
            </div>
        </header>
        <main className='story-page-scroll flex-1 overflow-y-auto px-5 py-6 pb-24'>
            <div className='max-w-2xl mx-auto'>
                {loadError ? <section className='py-16 text-center border-y border-slate-200'><Books size={36} className='mx-auto text-slate-300' /><h2 className='mt-4 text-base font-semibold'>番外暂时没能打开</h2><p className='mt-2 text-[11px] text-slate-500'>{loadError}</p><button type='button' onClick={() => void load()} className='mt-5 h-10 px-5 rounded-xl bg-slate-900 text-white text-xs font-bold'>重试</button></section> : entries === null ? <div className='py-24 grid place-items-center text-violet-500'><SpinnerGap size={25} className='animate-spin' /></div> : entries.length === 0 ? <section className='py-20 text-center border-y border-dashed border-slate-300'><Books size={40} className='mx-auto text-violet-300' /><h2 className='mt-4 font-serif text-lg font-semibold'>还没有完结的故事</h2><p className='mt-2 text-[11px] text-slate-400'>从剧情页收入番外后，就能在这里逐节阅读</p></section> : <div className='divide-y divide-slate-200 border-y border-slate-200'>
                    {entries.map(entry => {
                        const cast = characters.filter(character => entry.characterIds.includes(character.id));
                        return <div key={entry.id} className='py-2 flex items-center gap-2'>
                            <button type='button' disabled={Boolean(deletingId)} onClick={() => setSelectedId(entry.id)} className='min-w-0 flex-1 py-3 flex items-center gap-4 text-left disabled:opacity-40'>
                                <span className='w-11 h-11 shrink-0 rounded-2xl bg-violet-100 text-violet-600 grid place-items-center'><BookOpen size={21} /></span>
                                <span className='min-w-0 flex-1'><strong className='block font-serif text-base font-semibold truncate'>{entry.title}</strong><span className='block mt-1 text-[10px] text-slate-400 truncate'>{cast.map(character => character.name).join('、') || '原剧情角色'} · {EXTRAS_REALITY_LABELS[resolveExtrasReality(entry)]} · 完结于 {new Date(entry.completedAt || entry.updatedAt).toLocaleDateString('zh-CN')}</span></span>
                                <CaretRight size={16} className='shrink-0 text-slate-300' />
                            </button>
                            <button type='button' disabled={Boolean(deletingId)} onClick={() => void deleteEntry(entry)} className='w-10 h-10 shrink-0 rounded-full grid place-items-center text-rose-500 active:bg-rose-50 disabled:opacity-30' title={`删除番外 ${entry.title}`} aria-label={`删除番外 ${entry.title}`}>
                                {deletingId === entry.id ? <SpinnerGap size={17} className='animate-spin' /> : <Trash size={17} />}
                            </button>
                        </div>;
                    })}
                </div>}
            </div>
        </main>
        {confirmDialog}
    </div>;
};

const ExtrasApp: React.FC = () => <StoryTheaterThemeProvider><ExtrasAppContent /></StoryTheaterThemeProvider>;

export default ExtrasApp;
