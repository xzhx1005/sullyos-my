import React, { useMemo, useState } from 'react';
import type { CharacterProfile } from '../../types';
import BackButton from '../os/BackButton';
import TokenImg from '../os/TokenImg';
import { CaretRight } from '@phosphor-icons/react';
import { buildWorldbookSceneUsage, type WorldbookSceneUsage } from '../../utils/worldbookSceneUsage';

const numberFormat = new Intl.NumberFormat('zh-CN');
const fmt = (value: number): string => numberFormat.format(Math.round(value));

/**
 * 世界书 → 总览：某个角色挂载的世界书，在各生成场景里各带多少字 / 多少估算 token。
 *
 * 只看这个角色自己的挂载（世界书是按角色挂的，不同角色互不影响），
 * 所以顶部先选角色，再按场景从多到少排；点开一行看这条场景由哪些条目组成。
 */
const WorldbookSceneOverview: React.FC<{
    characters: CharacterProfile[];
    activeCharacterId?: string;
    onClose: () => void;
}> = ({ characters, activeCharacterId, onClose }) => {
    const [charId, setCharId] = useState(() => (
        characters.find(char => char.id === activeCharacterId)?.id || characters[0]?.id || ''
    ));
    const [expanded, setExpanded] = useState<string | null>(null);

    const character = useMemo(
        () => characters.find(char => char.id === charId) || characters[0] || null,
        [characters, charId],
    );
    const rows = useMemo(
        () => buildWorldbookSceneUsage(character?.mountedWorldbooks || []),
        [character],
    );
    const totalCharacters = rows.reduce((sum, row) => sum + row.characters, 0);
    const maxCharacters = rows.reduce((max, row) => Math.max(max, row.characters), 0);
    const barWidth = (row: WorldbookSceneUsage): string => (
        maxCharacters > 0 ? `${Math.max(4, Math.round((row.characters / maxCharacters) * 100))}%` : '0%'
    );

    return (
        <div className="absolute inset-0 z-30 bg-slate-50 text-slate-800 flex flex-col">
            <header
                className="shrink-0 bg-white/80 backdrop-blur-md border-b border-slate-100"
                style={{ paddingTop: 'var(--chrome-top)' }}
            >
                <div className="flex items-center gap-2 px-4 py-3">
                    <BackButton onClick={onClose} />
                    <h1 className="text-lg font-medium tracking-wide flex-1">总览</h1>
                </div>
            </header>

            <div className="flex-1 overflow-y-auto px-4 py-3 pb-10 space-y-3">
                {characters.length === 0 ? (
                    <div className="rounded-2xl bg-white border border-white/60 shadow-sm h-44 flex items-center justify-center px-6">
                        <p className="text-sm text-slate-400">还没有角色</p>
                    </div>
                ) : (
                    <>
                        {characters.length > 1 && (
                            <div className="flex gap-2 overflow-x-auto pb-1">
                                {characters.map(char => (
                                    <button
                                        key={char.id}
                                        type="button"
                                        onClick={() => { setCharId(char.id); setExpanded(null); }}
                                        className={`shrink-0 flex items-center gap-1.5 pl-1 pr-3 py-1 rounded-full border text-xs transition-colors ${
                                            char.id === character?.id
                                                ? 'bg-primary text-white border-primary'
                                                : 'bg-white text-slate-600 border-slate-200'
                                        }`}
                                    >
                                        <span className="w-5 h-5 rounded-full overflow-hidden bg-slate-100 shrink-0">
                                            {char.avatar && (
                                                <TokenImg value={char.avatar} alt={char.name} className="w-full h-full object-cover" />
                                            )}
                                        </span>
                                        {char.name}
                                    </button>
                                ))}
                            </div>
                        )}

                        {rows.length === 0 ? (
                            <div className="rounded-2xl bg-white border border-white/60 shadow-sm h-44 flex items-center justify-center px-6 text-center">
                                <p className="text-sm text-slate-400">{character?.name || 'TA'}还没有挂载世界书</p>
                            </div>
                        ) : (
                            <>
                                <p className="px-1 text-[11px] text-slate-400">
                                    共 {fmt(totalCharacters)} 字
                                </p>
                                <div className="rounded-2xl bg-white border border-white/60 shadow-sm divide-y divide-slate-100 overflow-hidden">
                                    {rows.map(row => {
                                        const open = expanded === row.sceneId;
                                        return (
                                            <div key={row.sceneId}>
                                                <button
                                                    type="button"
                                                    onClick={() => setExpanded(open ? null : row.sceneId)}
                                                    aria-expanded={open}
                                                    className="w-full px-4 py-3 text-left active:bg-slate-50"
                                                >
                                                    <div className="flex items-baseline gap-2">
                                                        <span className="text-sm font-bold text-slate-700 flex-1 min-w-0 truncate">{row.label}</span>
                                                        <span className="text-sm font-bold text-slate-800 shrink-0">{fmt(row.characters)} 字</span>
                                                        <CaretRight
                                                            size={13}
                                                            className={`shrink-0 text-slate-300 transition-transform ${open ? 'rotate-90' : ''}`}
                                                        />
                                                    </div>
                                                    <div className="mt-1.5 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                                                        <div className="h-full rounded-full bg-primary/70" style={{ width: barWidth(row) }} />
                                                    </div>
                                                    <div className="mt-1.5 flex items-baseline gap-2 text-[10px] text-slate-400">
                                                        <span className="flex-1 min-w-0 truncate">{row.categoryLabel}</span>
                                                        <span className="shrink-0">≈ {fmt(row.tokens)} tok · {row.entries.length} 条</span>
                                                    </div>
                                                </button>

                                                {open && (
                                                    <div className="px-4 pb-2">
                                                        {row.entries.map(entry => (
                                                            <div
                                                                key={entry.id}
                                                                className="flex items-baseline gap-2 rounded-xl bg-slate-50 px-3 py-2 mb-1.5"
                                                            >
                                                                <span className="flex-1 min-w-0 text-xs text-slate-600 truncate">{entry.title}</span>
                                                                <span className="shrink-0 text-[10px] text-slate-400">{entry.constant ? '常驻' : '关键词'}</span>
                                                                <span className="shrink-0 text-xs font-medium text-slate-700">{fmt(entry.characters)} 字</span>
                                                            </div>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            </>
                        )}
                    </>
                )}
            </div>
        </div>
    );
};

export default WorldbookSceneOverview;
