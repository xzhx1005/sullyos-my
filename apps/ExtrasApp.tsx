import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, Books, CaretLeft, CaretRight, ListBullets, SpinnerGap, Trash, X } from '@phosphor-icons/react';
import { useOS } from '../context/OSContext';
import type { StoryTheaterEntry, StoryTheaterMask } from '../types';
import { DB } from '../utils/db';
import { buildStoryExtrasSections, isStoryInExtras, type StoryExtrasSection } from '../utils/storyExtras';
import { normalizeStoryTheater, resolveStoryTheaterMask, storyTheaterThreadId } from '../utils/storyTheater';
import { affinityInputsFromMessage, StoryOutput } from '../components/date/story/StoryTheaterSession';
import { StoryTheaterThemeProvider } from '../components/date/story/StoryTheaterTheme';
import { useModalOpenMarker } from '../utils/modalOpenMarker';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import { deleteStoryTheaterData } from '../utils/storyTheaterDeletion';

interface ReaderProps {
    entry: StoryTheaterEntry;
    masks: StoryTheaterMask[];
    onBack: () => void;
}

const EXTRAS_READER_STYLE = {
    '--meeting-font-size': '20px',
    '--story-bg': 'var(--meeting-paper)',
    '--story-surface': 'var(--meeting-paper)',
    '--story-raised': 'var(--meeting-paper)',
    '--story-ink': 'var(--meeting-ink)',
    '--story-muted': 'var(--meeting-muted)',
} as React.CSSProperties;

const ExtrasReader: React.FC<ReaderProps> = ({ entry, masks, onBack }) => {
    const { characters, userProfile } = useOS();
    const [sections, setSections] = useState<StoryExtrasSection[] | null>(null);
    const [loadError, setLoadError] = useState('');
    const [sectionIndex, setSectionIndex] = useState(0);
    const [showDirectory, setShowDirectory] = useState(false);
    const mainRef = useRef<HTMLElement>(null);
    const actors = useMemo(() => characters.filter(character => entry.characterIds.includes(character.id)), [characters, entry.characterIds]);
    const mask = useMemo(() => resolveStoryTheaterMask(entry.mask, userProfile, characters, masks), [characters, entry.mask, masks, userProfile]);
    const current = sections?.[sectionIndex];
    useModalOpenMarker(showDirectory);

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
        if (mainRef.current) mainRef.current.scrollTop = 0;
    }, [sectionIndex]);

    return <div className='meeting-reading relative h-full w-full flex flex-col bg-stone-100 text-slate-800' data-reading-preset='paper' style={EXTRAS_READER_STYLE}>
        <header className='meeting-story-header story-safe-header shrink-0 border-b border-slate-200 bg-stone-100/95'>
            <div className='h-16 px-4 flex items-center gap-3'>
                <button type='button' onClick={onBack} className='w-9 h-9 shrink-0 rounded-full grid place-items-center' aria-label='返回番外列表'><ArrowLeft size={20} /></button>
                <div className='min-w-0 flex-1'><div className='text-[9px] tracking-[.2em] font-bold text-violet-500'>完结番外 · 只读</div><h1 className='font-serif font-semibold truncate'>{entry.title}</h1></div>
                <button type='button' disabled={!current} onClick={() => setShowDirectory(true)} className='h-9 shrink-0 px-3 rounded-full border border-slate-200 bg-white text-[10px] font-bold text-violet-600 flex items-center gap-1.5 disabled:opacity-30' aria-label='打开节目录'><ListBullets size={16} />节目录</button>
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
                    {current.userMessage && <section className='meeting-user-turn pl-4 border-l-2 border-violet-300'><div className='meeting-user-label text-[9px] tracking-[.16em] font-bold text-violet-500'>你写下</div><p className='meeting-prose mt-2 text-sm leading-7 text-slate-600 whitespace-pre-wrap'>{current.userMessage.content}</p></section>}
                    <StoryOutput content={current.message.content} affinityInputs={affinityInputsFromMessage(current.message, actors)} forceReading />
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

        {showDirectory && sections && <div className='fixed inset-0 z-[75] flex items-end bg-slate-900/30' onClick={() => setShowDirectory(false)} role='presentation'>
            <div className='story-safe-sheet flex max-h-[65vh] w-full flex-col rounded-t-3xl bg-stone-100 px-5 pt-4 shadow-2xl' onClick={event => event.stopPropagation()} role='dialog' aria-modal='true' aria-labelledby='extras-directory-title'>
                <div className='mx-auto mb-3 h-1 w-9 rounded-full bg-slate-300' />
                <div className='flex items-center justify-between gap-4 pb-2'>
                    <div><div className='text-[9px] tracking-[.18em] font-bold text-violet-500'>节目录</div><p id='extras-directory-title' className='mt-1 text-xs text-slate-500'>共 {sections.length} 节</p></div>
                    <button type='button' onClick={() => setShowDirectory(false)} className='w-8 h-8 rounded-full grid place-items-center text-slate-400' aria-label='关闭节目录'><X size={16} /></button>
                </div>
                <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-slate-200'>
                    {sections.map((section, index) => <button type='button' key={section.id} onClick={() => { setSectionIndex(index); setShowDirectory(false); }} className={`w-full py-3.5 flex items-center gap-3 text-left border-b border-slate-200 ${index === sectionIndex ? 'text-violet-700' : 'text-slate-700'}`}>
                        <span className='min-w-0 flex-1 text-xs font-semibold'>第 {index + 1} 节</span>
                        {index === sectionIndex && <span className='shrink-0 text-[9px] text-violet-500'>正在阅读</span>}
                        <CaretRight size={13} className='shrink-0 text-slate-300' />
                    </button>)}
                </div>
            </div>
        </div>}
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

    useEffect(() => { void load(); }, [load]);
    const selected = entries?.find(entry => entry.id === selectedId);
    if (selected) return <ExtrasReader key={selected.id} entry={selected} masks={masks} onBack={() => setSelectedId(null)} />;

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
                                <span className='min-w-0 flex-1'><strong className='block font-serif text-base font-semibold truncate'>{entry.title}</strong><span className='block mt-1 text-[10px] text-slate-400 truncate'>{cast.map(character => character.name).join('、') || '原剧情角色'} · 完结于 {new Date(entry.completedAt || entry.updatedAt).toLocaleDateString('zh-CN')}</span></span>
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
