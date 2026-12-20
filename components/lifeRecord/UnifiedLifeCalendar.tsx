import React, { useMemo, useState } from 'react';
import type { LifeRecord, LifeRecordModule, LifeRecordSettings, Task } from '../../types';
import { DEFAULT_PERIOD_LENGTH, computePeriodStatus, getPeriodIntervals, lifeAddDays } from '../../utils/lifeRecords';
import { todoCoversDate } from '../../utils/timeContract';
import { useHorizontalDragScroll } from '../../hooks/useHorizontalDragScroll';
import { LifeIcons } from './OrnatePrimitives';

export interface UnifiedLifeCalendarProps {
    selectedDate: string;
    today: string;
    onSelectDate: (date: string) => void;
    records: LifeRecord[];
    tasks: Task[];
    settings: LifeRecordSettings | null;
    hiddenModules: LifeRecordModule[];
    activeCharacterCount: number;
    onPeriodDayTap?: (date: string) => void;
}

const WEEK_LABELS = ['一', '二', '三', '四', '五', '六', '日'] as const;

export const UnifiedLifeCalendar: React.FC<UnifiedLifeCalendarProps> = ({
    selectedDate,
    today,
    onSelectDate,
    records,
    tasks,
    settings,
    hiddenModules,
    activeCharacterCount,
    onPeriodDayTap,
}) => {
    const [layerFilter, setLayerFilter] = useState<'all' | LifeRecordModule>('all');
    // 月历改为常驻展开：月份完全由选中日期决定（过去月份由面板顶部月份条接管，进总结页）
    const viewMonth = selectedDate.slice(0, 7);

    const { dragScrollProps: layerDragProps } = useHorizontalDragScroll<HTMLDivElement>();

    const hiddenSet = useMemo(() => new Set(hiddenModules), [hiddenModules]);
    const effective = useMemo(() => records.filter(r => r.reviewStatus !== 'rejected'), [records]);

    const periodStatus = useMemo(() => computePeriodStatus(records, settings, today), [records, settings, today]);
    const periodIntervals = useMemo(() => getPeriodIntervals(records, today), [records, today]);

    const monthCells = useMemo(() => {
        const [y, m] = viewMonth.split('-').map(n => parseInt(n, 10));
        const first = `${viewMonth}-01`;
        const firstDow = new Date(`${first}T00:00:00Z`).getUTCDay();
        const lead = (firstDow + 6) % 7;
        const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
        const cells: (string | null)[] = Array.from({ length: lead }, () => null);
        for (let d = 1; d <= daysInMonth; d++) {
            cells.push(`${viewMonth}-${String(d).padStart(2, '0')}`);
        }
        while (cells.length % 7 !== 0) cells.push(null);
        return cells;
    }, [viewMonth]);

    const visibleDays = useMemo(() => monthCells.filter((d): d is string => d !== null), [monthCells]);
    const todoDays = useMemo(() => new Set(hiddenSet.has('todo') ? [] :
        visibleDays.filter(date => tasks.some(task => todoCoversDate(task, date)))), [hiddenSet, tasks, visibleDays]);

    const periodDaySet = useMemo(() => {
        const set = new Set<string>();
        if (hiddenSet.has('period')) return set;
        let i = 0;
        for (const date of visibleDays) {
            while (i < periodIntervals.length && periodIntervals[i].end < date) i++;
            if (i < periodIntervals.length && periodIntervals[i].start <= date) set.add(date);
        }
        return set;
    }, [periodIntervals, visibleDays, hiddenSet]);

    const predictedDaySet = useMemo(() => {
        const first = periodStatus.nextPredicted;
        if (!first || hiddenSet.has('period')) return new Set<string>();
        const last = lifeAddDays(first, (settings?.periodLength || DEFAULT_PERIOD_LENGTH) - 1);
        return new Set(visibleDays.filter(d => first <= d && d <= last));
    }, [periodStatus.nextPredicted, settings?.periodLength, visibleDays, hiddenSet]);

    // 排卵期预测窗口（下次经期开始日前 14 天为排卵日，前 5 天～后 1 天为排卵窗）
    const ovulationDaySet = useMemo(() => {
        const set = new Set<string>();
        if (hiddenSet.has('period')) return set;
        if (periodStatus.ovulationStart && periodStatus.ovulationEnd) {
            for (let d = periodStatus.ovulationStart; d <= periodStatus.ovulationEnd; d = lifeAddDays(d, 1)) {
                set.add(d);
            }
        }
        return set;
    }, [periodStatus, hiddenSet]);

    const markersByDate = useMemo(() => {
        const map = new Map<string, {
            exercise: boolean;
            custom: boolean;
            milkTea: boolean;
        }>();
        const ensure = (d: string) => {
            let cur = map.get(d);
            if (!cur) {
                cur = { exercise: false, custom: false, milkTea: false };
                map.set(d, cur);
            }
            return cur;
        };
        for (const r of effective) {
            if (!r.date) continue;
            const entry = ensure(r.date);
            if (r.module === 'exercise') entry.exercise = true;
            else if (r.module === 'custom') entry.custom = true;
            else if (r.module === 'milkTea') entry.milkTea = true;
        }
        return map;
    }, [effective]);

    const layerOptions = useMemo(() => {
        const all: Array<[typeof layerFilter, string]> = [
            ['all', '全部'],
            ['todo', '待办'],
            ['exercise', '锻炼'],
            ['milkTea', '奶茶'],
            ['period', '生理期与排卵'],
            ...((settings?.customTrackers?.length || 0) > 0 ? [['custom', '自定义'] as [typeof layerFilter, string]] : []),
        ];
        return all.filter(([k]) => k === 'all' || !hiddenSet.has(k));
    }, [hiddenSet, settings?.customTrackers?.length]);

    const isTodaySelected = selectedDate === today;

    // ─── 展开态：清透浮起整月矩阵面板（含经期、预测经期与排卵期窗口） ───
    const renderMonthCell = (dateStr: string | null, idx: number) => {
        if (!dateStr) return <span key={`empty-${idx}`} className="min-h-[44px]" />;

        const dayNum = parseInt(dateStr.split('-')[2], 10);
        const isSel = dateStr === selectedDate;
        const isToday = dateStr === today;
        const f = layerFilter;

        const showPeriod = !hiddenSet.has('period') && (f === 'all' || f === 'period') && periodDaySet.has(dateStr);
        const showPred = !hiddenSet.has('period') && (f === 'all' || f === 'period') && !showPeriod && predictedDaySet.has(dateStr);
        const showOvul = !hiddenSet.has('period') && (f === 'all' || f === 'period') && !showPeriod && ovulationDaySet.has(dateStr);
        const isExactOvulDay = showOvul && periodStatus.ovulationDate === dateStr;
        const hasTodo = !hiddenSet.has('todo') && (f === 'all' || f === 'todo') && todoDays.has(dateStr);

        const mk = markersByDate.get(dateStr);
        const showEx = !hiddenSet.has('exercise') && (f === 'all' || f === 'exercise') && !!mk?.exercise;
        const showCustom = !hiddenSet.has('custom') && (f === 'all' || f === 'custom') && !!mk?.custom;
        const showTea = !hiddenSet.has('milkTea') && (f === 'all' || f === 'milkTea') && !!mk?.milkTea;
        const anyDot = showEx || showCustom;

        return (
            <button
                key={dateStr}
                type="button"
                aria-label={dateStr}
                aria-pressed={isSel}
                onClick={() => {
                    onSelectDate(dateStr);
                    if (layerFilter === 'period' && dateStr <= today && onPeriodDayTap) {
                        onPeriodDayTap(dateStr);
                    }
                }}
                className="relative rounded-xl py-1.5 px-0.5 min-h-[44px] flex flex-col items-center justify-between active:scale-95"
                style={isSel ? {
                    background: 'var(--lf-chip-active-bg)',
                    color: '#ffffff',
                    boxShadow: '0 4px 12px -4px var(--lf-rule-strong)',
                } : showPeriod ? {
                    background: '#fff1f5',
                    color: '#c46c86',
                    border: '1px solid #f4c4d2',
                } : showOvul ? {
                    background: '#f5f0ff',
                    color: '#7a66b5',
                    border: isExactOvulDay ? '1.5px solid #a996e4' : '1px dashed #d3c6f4',
                } : {
                    background: isToday ? 'var(--lf-chip-bg)' : 'transparent',
                    color: 'var(--lf-ink)',
                    border: showPred
                        ? '1.5px dashed #e6a4b7'
                        : isToday
                            ? '1px solid var(--lf-rule-strong)'
                            : '1px solid transparent',
                }}
            >
                <span className="text-xs font-bold leading-none tabular-nums flex items-center gap-0.5">
                    {dayNum}
                    {showTea && (
                        <span aria-label="这天喝了奶茶" className="inline-flex items-center">
                            {LifeIcons.milkTea(isSel ? '#ffffff' : 'var(--lf-crimson)', 13)}
                        </span>
                    )}
                    {isExactOvulDay && !isSel && <small className="text-[8px]">✦</small>}
                </span>

                {hasTodo ? (
                    <span
                        aria-hidden
                        className="w-3/5 h-[2.5px] rounded-full my-0.5"
                        style={{ background: isSel ? '#ffffff' : 'var(--lf-slate)' }}
                    />
                ) : (
                    <span aria-hidden className="h-[2.5px] my-0.5" />
                )}

                <span className="flex items-center justify-center gap-1 h-1.5">
                    {anyDot && (
                        <i
                            className="w-1.5 h-1.5 rounded-full inline-block"
                            style={{ background: isSel ? '#ffffff' : 'var(--lf-chip-active-bg)' }}
                        />
                    )}
                </span>
            </button>
        );
    };

    return (
        <section aria-label="全景生活总历" className="lf-ticket-plaque !p-3.5">
            {!isTodaySelected && (
                <div className="flex items-center justify-end mb-1.5">
                    <button
                        type="button"
                        onClick={() => onSelectDate(today)}
                        className="text-[10.5px] font-bold px-2.5 py-1 rounded-full lf-btn-brass"
                    >
                        回今天
                    </button>
                </div>
            )}

            <div {...layerDragProps} className="lf-drag-strip flex gap-1.5 pb-2 mb-1">
                {layerOptions.map(([key, label]) => {
                    const active = layerFilter === key;
                    return (
                        <button
                            key={key}
                            type="button"
                            onClick={() => setLayerFilter(key)}
                            className={`shrink-0 px-2.5 py-1 text-[10.5px] ${active ? 'lf-btn-primary' : 'lf-btn-brass'}`}
                        >
                            {label}
                        </button>
                    );
                })}
            </div>

            <div className="grid grid-cols-7 text-center mb-1">
                {WEEK_LABELS.map(w => (
                    <span key={w} className="text-[10px] font-semibold" style={{ color: 'var(--lf-faint)' }}>{w}</span>
                ))}
            </div>

            <div className="grid grid-cols-7 gap-1">
                {monthCells.map((d, i) => renderMonthCell(d, i))}
            </div>

            {/* 经期 / 预测经期 / 排卵期 清晰图例 */}
            <div
                className="flex flex-wrap items-center justify-between gap-2 mt-2.5 pt-2 text-[10px] border-t border-dashed"
                style={{ borderColor: 'var(--lf-rule)', color: 'var(--lf-muted)' }}
            >
                <div className="flex flex-wrap items-center gap-2.5">
                    {!hiddenSet.has('period') && (
                        <>
                            <span className="inline-flex items-center gap-1">
                                <i className="w-2.5 h-2.5 rounded inline-block" style={{ background: '#fff1f5', border: '1px solid #f0b8c8' }} />经期
                            </span>
                            <span className="inline-flex items-center gap-1">
                                <i className="w-2.5 h-2.5 rounded inline-block" style={{ border: '1.5px dashed #e6a4b7' }} />预测经期
                            </span>
                            <span className="inline-flex items-center gap-1">
                                <i className="w-2.5 h-2.5 rounded inline-block" style={{ background: '#f5f0ff', border: '1px dashed #cabcf0' }} />排卵期(✦排卵日)
                            </span>
                        </>
                    )}
                    {!hiddenSet.has('milkTea') && (
                        <span className="inline-flex items-center gap-1">
                            {LifeIcons.milkTea('var(--lf-crimson)', 10)}奶茶
                        </span>
                    )}
                </div>
                <span>
                    {layerFilter === 'period'
                        ? '点过去日期可补记经期'
                        : activeCharacterCount > 0
                            ? `${activeCharacterCount} 位角色感知中`
                            : '点任意日期查阅'}
                </span>
            </div>
        </section>
    );
};

export default React.memo(UnifiedLifeCalendar);
