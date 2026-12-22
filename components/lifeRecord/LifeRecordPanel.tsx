import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
    CustomLifeTracker,
    LIFE_RECORD_MODULES,
    LifeRecord,
    LifeRecordModule,
    LifeRecordSettings,
    LifeRecordThemeId,
    Task,
} from '../../types';
import { useOS } from '../../context/OSContext';
import { DB } from '../../utils/db';
import {
    DEFAULT_CYCLE_LENGTH,
    buildMonthSummary,
    buildYearMilkTeaMonths,
    buildYearSummary,
    computePeriodStatus,
    exerciseMinutesOf,
    exerciseRecordLabel,
    isLifeRecordOn,
    lifeAddDays,
    monthKeyOf,
    monthLabelCN,
    parseExerciseMinutes,
    shiftMonthKey,
    weekStartOf,
} from '../../utils/lifeRecords';
import { type ParsedBandSummary } from '../../utils/lifeAiParser';
import { isPersonalTodo, notifyTimeContractChanged, todoCoversDate } from '../../utils/timeContract';
import { isRecordableLifeDate } from '../../utils/localDate';
import { useLocalDateKey } from '../../hooks/useLocalDateKey';
import { useHorizontalDragScroll } from '../../hooks/useHorizontalDragScroll';
import { markAmsgStateDirtyForAll } from '../../utils/amsgStateSync';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { deleteBlobRefIfUnreferenced } from '../../utils/blobRef';
import { trackDiaryEvent } from '../../utils/analytics';
import PersonalTodoModule from './PersonalTodoModule';
import UnifiedLifeCalendar from './UnifiedLifeCalendar';
import BandScreenshotImportSheet from './BandScreenshotImportSheet';
import { AddCustomTabModal, CustomTrackerSheet } from './CustomTrackersPanel';
import {
    BotanicalSprig,
    CenteredEditorialHead,
    FourPointStar,
    LifeIcons,
    OrnateFanCard,
    OrnateSectionTitle,
    OrnateTicketPlaque,
    WaxSealStamp,
} from './OrnatePrimitives';

type BuiltinModule = Exclude<LifeRecordModule, 'custom'>;
type BinderTab = 'overview' | BuiltinModule | `custom:${string}`;

interface ModuleMeta {
    cn: string;
    icon: (color?: string) => React.ReactNode;
}

const MODULE_META: Record<BuiltinModule, ModuleMeta> = {
    milkTea: { cn: '奶茶', icon: LifeIcons.milkTea },
    exercise: { cn: '锻炼', icon: LifeIcons.exercise },
    todo: { cn: '待办', icon: LifeIcons.todo },
    period: { cn: '生理期', icon: LifeIcons.period },
};

const BUILTIN_ORDER: BuiltinModule[] = [
    'milkTea',
    'exercise',
    'todo',
    'period',
];

const VALID_THEMES = new Set<string>([
    'mizuiro',
    'lilac',
    'sakura',
    'mint',
    'peach',
    'butter',
    'starlight',
    'ios',
]);
const normalizeTheme = (raw?: string): LifeRecordThemeId =>
    (raw && VALID_THEMES.has(raw) ? raw : 'mizuiro') as LifeRecordThemeId;

const fmtCN = (s: string): string => {
    const p = (s || '').split('-');
    return p.length === 3 ? `${parseInt(p[1], 10)}月${parseInt(p[2], 10)}日` : s;
};
const fmtMD = (s: string): string => {
    const p = (s || '').split('-');
    return p.length === 3 ? `${parseInt(p[1], 10)}/${parseInt(p[2], 10)}` : s;
};

const newId = (prefix: string) => `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e4)}`;

const useLongPress = (onLongPress: () => void, ms = 700) => {
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const cleanupRef = useRef<(() => void) | null>(null);
    const clear = () => {
        if (timer.current) {
            clearTimeout(timer.current);
            timer.current = null;
        }
        if (cleanupRef.current) {
            cleanupRef.current();
            cleanupRef.current = null;
        }
    };
    useEffect(() => clear, []);
    return {
        onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
            if (e.button !== 0 && e.pointerType === 'mouse') return;
            const startX = e.clientX;
            const startY = e.clientY;
            const el = e.currentTarget;
            clear();

            const stripEl = el.closest('.lf-drag-strip');
            const onWinMove = (ev: MouseEvent | PointerEvent) => {
                if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 5 || el.closest('[data-dragging="true"]')) {
                    clear();
                }
            };
            const onWinEnd = () => clear();

            window.addEventListener('pointermove', onWinMove, { passive: true });
            window.addEventListener('mousemove', onWinMove, { passive: true });
            window.addEventListener('pointerup', onWinEnd);
            window.addEventListener('mouseup', onWinEnd);
            window.addEventListener('wheel', onWinEnd, { passive: true });
            stripEl?.addEventListener('scroll', onWinEnd, { passive: true });
            cleanupRef.current = () => {
                window.removeEventListener('pointermove', onWinMove);
                window.removeEventListener('mousemove', onWinMove);
                window.removeEventListener('pointerup', onWinEnd);
                window.removeEventListener('mouseup', onWinEnd);
                window.removeEventListener('wheel', onWinEnd);
                stripEl?.removeEventListener('scroll', onWinEnd);
            };

            timer.current = setTimeout(() => {
                if (el.closest('[data-dragging="true"]')) {
                    clear();
                    return;
                }
                clear();
                onLongPress();
            }, ms);
        },
        onPointerUp: clear,
        onPointerCancel: clear,
        onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    };
};

const DieCutBinderTab: React.FC<{
    label: string;
    icon?: React.ReactNode;
    active: boolean;
    onSelect: () => void;
    onLongPress?: () => void;
}> = ({ label, icon, active, onSelect, onLongPress }) => {
    const lp = useLongPress(() => { onLongPress?.(); });
    return (
        <button
            type="button"
            {...(onLongPress ? lp : {})}
            onClick={onSelect}
            aria-pressed={active}
            data-active={active ? 'true' : 'false'}
            className="lf-binder-tab select-none touch-manipulation"
        >
            {icon}
            <span>{label}</span>
        </button>
    );
};

export interface LifeRecordPanelProps {
    todoLaunch?: number;
    launchModule?: 'overview' | LifeRecordModule | null;
    externalBandTrigger?: number;
    onFutureDayChange?: (future: boolean) => void;
    onHiddenCountChange?: (count: number, openRestore: () => void) => void;
    onThemeSync?: (theme: LifeRecordThemeId, applyTheme: (next: LifeRecordThemeId) => void) => void;
}

const LifeRecordPanel: React.FC<LifeRecordPanelProps> = ({
    todoLaunch,
    launchModule,
    externalBandTrigger,
    onFutureDayChange,
    onHiddenCountChange,
    onThemeSync,
}) => {
    const { addToast, characters, userProfile, groups, realtimeConfig, apiConfig } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
    const { dragScrollProps: binderDragProps } = useHorizontalDragScroll<HTMLDivElement>();

    const [tab, setTab] = useState<BinderTab>('overview');
    const [records, setRecords] = useState<LifeRecord[]>([]);
    const [settings, setSettings] = useState<LifeRecordSettings | null>(null);
    const [tasks, setTasks] = useState<Task[]>([]);
    const [loaded, setLoaded] = useState(false);
    const [yearView, setYearView] = useState<string | null>(null);
    const [loadFailed, setLoadFailed] = useState(false);

    const [shortcutTodo, setShortcutTodo] = useState(false);
    const [hideCandidate, setHideCandidate] = useState<BuiltinModule | null>(null);
    const [showRestore, setShowRestore] = useState(false);
    const [showBandSheet, setShowBandSheet] = useState(false);
    const [showAddCustomModal, setShowAddCustomModal] = useState(false);
    const [showHeroPicker, setShowHeroPicker] = useState(false);
    const [showQuickTodoModal, setShowQuickTodoModal] = useState(false);
    const [quickTodoText, setQuickTodoText] = useState('');
    const [quickTodoStart, setQuickTodoStart] = useState('');
    const [quickTodoEnd, setQuickTodoEnd] = useState('');
    const [quickTodoSlot, setQuickTodoSlot] = useState('');
    const [periodBackfillDay, setPeriodBackfillDay] = useState<string | null>(null);

    useEffect(() => {
        if (todoLaunch) {
            setShortcutTodo(true);
            setTab('todo');
        }
    }, [todoLaunch]);

    useEffect(() => {
        if (launchModule) {
            if (launchModule === 'todo') setShortcutTodo(true);
            if (launchModule === 'custom') {
                const first = settings?.customTrackers?.[0];
                if (first) setTab(`custom:${first.id}`);
                else setShowAddCustomModal(true);
            } else {
                setTab(launchModule);
            }
        }
    }, [launchModule]);

    useEffect(() => {
        if (externalBandTrigger) setShowBandSheet(true);
    }, [externalBandTrigger]);

    const today = useLocalDateKey();
    const [recordDate, setRecordDate] = useState(today);
    const recordDateLabel = recordDate === today
        ? '今日'
        : recordDate === lifeAddDays(today, -1)
            ? '昨日'
            : fmtCN(recordDate);

    const dirty = () => markAmsgStateDirtyForAll({ characters, userProfile, groups, realtimeConfig });
    const readRecords = async () => setRecords((await DB.getAllLifeRecords()).sort((a, b) => b.timestamp - a.timestamp));
    const readTasks = async () => setTasks(await DB.getAllTasks());
    const loadDiary = () => {
        setLoadFailed(false);
        void Promise.all([readRecords(), readTasks(),
            DB.getLifeRecordSettings().then(setSettings)]).then(() => setLoaded(true)).catch(() => {
            setLoadFailed(true);
        });
    };
    useEffect(() => {
        loadDiary();
        const onTasksChanged = () => { void readTasks().catch(() => addToast('待办读取失败', 'error')); };
        window.addEventListener('time-contract-changed', onTasksChanged);
        return () => window.removeEventListener('time-contract-changed', onTasksChanged);
    }, []);

    const saveSettings = async (patch: Partial<LifeRecordSettings>, mutated = true) => {
        const next = { id: 'main' as const, ...(settings || {}), ...patch };
        await DB.saveLifeRecordSettings(next);
        setSettings(next);
        if (mutated) dirty();
    };

    const currentTheme = normalizeTheme(settings?.uiTheme);
    useEffect(() => {
        if (!onThemeSync) return;
        onThemeSync(currentTheme, (nextTheme: LifeRecordThemeId) => {
            void saveSettings({ uiTheme: nextTheme }, false);
        });
    }, [currentTheme, settings, onThemeSync]);

    // 旧设置里可能留着已下线模块的 id（药盒/饮水/睡眠/饮食/记账），先过滤再展示，
    // 避免「已收」按钮和恢复弹窗出现已经没有意义的条目。
    const hiddenModules = useMemo(
        () => (settings?.hiddenModules || []).filter(m => LIFE_RECORD_MODULES.includes(m)),
        [settings],
    );
    const hiddenBuiltin = useMemo(
        () => hiddenModules.filter((m): m is BuiltinModule => m !== 'custom'),
        [hiddenModules],
    );
    const visibleModules = useMemo(
        () => BUILTIN_ORDER.filter(m => !hiddenModules.includes(m) || (m === 'todo' && shortcutTodo)),
        [hiddenModules, shortcutTodo],
    );
    const customTrackers = useMemo(() => settings?.customTrackers || [], [settings?.customTrackers]);

    useEffect(() => {
        onHiddenCountChange?.(hiddenBuiltin.length, () => setShowRestore(true));
    }, [hiddenBuiltin.length, onHiddenCountChange]);

    useEffect(() => {
        if (tab === 'overview') return;
        if (tab.startsWith('custom:')) {
            const cid = tab.slice('custom:'.length);
            if (!customTrackers.some(t => t.id === cid)) setTab('overview');
            return;
        }
        if (!visibleModules.includes(tab as BuiltinModule)) {
            setTab('overview');
        }
    }, [tab, visibleModules, customTrackers]);

    const activeCharCount = useMemo(() => characters.filter(isLifeRecordOn).length, [characters]);

    const confirmHide = async (m: BuiltinModule) => {
        const next = Array.from(new Set([...(settings?.hiddenModules || []), m]));
        if (m === 'todo') setShortcutTodo(false);
        await saveSettings({ hiddenModules: next });
        setHideCandidate(null);
        addToast(m === 'todo' ? '已收起待办便签' : '已收起该便签，不再注入给任何角色', 'success');
    };

    const restoreModule = async (m: BuiltinModule) => {
        await saveSettings({ hiddenModules: (settings?.hiddenModules || []).filter(x => x !== m) });
        addToast(`已恢复「${MODULE_META[m].cn}」便签`, 'success');
    };

    const effectiveRecords = useMemo(() => records.filter(r => r.reviewStatus !== 'rejected'), [records]);

    const addUserRecord = async (module: LifeRecordModule, kind: string, payload: Record<string, any>, extra?: Partial<LifeRecord>) => {
        const targetDate = extra?.date ?? recordDate;
        const rec: LifeRecord = {
            id: newId('life'),
            module,
            kind,
            date: targetDate,
            timestamp: Date.now(),
            payload,
            recordedBy: 'user',
            reviewStatus: 'confirmed',
            ...extra,
        };
        await DB.saveLifeRecord(rec);
        trackDiaryEvent('记录生活条目', { module });
        setRecords(current => [rec, ...current]);
        dirty();
        return rec;
    };

    const removeRecord = async (rec: LifeRecord) => {
        const label = rec.module === 'exercise'
            ? `${fmtCN(rec.date)} · ${rec.payload?.activity || '这条锻炼记录'}`
            : rec.module === 'custom'
                ? `${rec.payload?.name || '自定义记录'}（${rec.payload?.value ?? '已打卡'}）`
                : '这条记录';
        const confirmed = await requestConfirm({
            title: '删除这条记录？',
            message: `确定删除「${label}」吗？`,
            confirmText: '删除',
            variant: 'danger',
        });
        if (!confirmed) return;
        await DB.deleteLifeRecord(rec.id);
        if (rec.photoRef) await deleteBlobRefIfUnreferenced(rec.photoRef).catch(() => {});
        setRecords(current => current.filter(r => r.id !== rec.id));
        dirty();
        addToast('记录已删除', 'success');
    };

    const recordedByLabel = (r: LifeRecord) => r.recordedBy === 'user' ? '' : ` · ${r.recordedByName || '角色'}代记`;

    // ─── 各模块按选中日期过滤 ───
    const futureDay = recordDate > today;
    useEffect(() => { onFutureDayChange?.(futureDay); }, [futureDay, onFutureDayChange]);
    const dayRecords = useMemo(() => effectiveRecords.filter(r => r.date === recordDate), [effectiveRecords, recordDate]);
    const dayCustom = useMemo(() => dayRecords.filter(r => r.module === 'custom'), [dayRecords]);
    const dayAllTodos = useMemo(() => {
        const matched = tasks.filter(task => {
            if (!isPersonalTodo(task)) return false;
            const end = task.deadline?.slice(0, 10) || task.startDate;
            const start = task.startDate || end;
            if (start && end) return start <= recordDate && recordDate <= end;
            return !task.isCompleted && recordDate === today;
        });
        return matched.sort((a, b) => Number(a.isCompleted) - Number(b.isCompleted) || b.createdAt - a.createdAt);
    }, [tasks, recordDate, today]);
    const dayOpenTodoCount = useMemo(() => dayAllTodos.filter(t => !t.isCompleted).length, [dayAllTodos]);

    const handleToggleTodoItem = async (task: Task) => {
        const next: Task = {
            ...task,
            isCompleted: !task.isCompleted,
            completedAt: task.isCompleted ? undefined : Date.now(),
        };
        await DB.saveTask(next, task);
        notifyTimeContractChanged();
        markAmsgStateDirtyForAll({ characters, userProfile, groups, realtimeConfig });
        trackDiaryEvent('保存时光契约条目', { kind: 'task', action: 'update', outcome: 'success' });
    };

    const openQuickTodoModal = () => {
        setQuickTodoText('');
        setQuickTodoStart(recordDate);
        setQuickTodoEnd(recordDate);
        setQuickTodoSlot('');
        setShowQuickTodoModal(true);
    };

    const handleQuickAddTodo = async () => {
        const trimmed = quickTodoText.trim();
        if (!trimmed) {
            addToast('请先填写待办事项内容', 'error');
            return;
        }
        const s = quickTodoStart || recordDate;
        const e = quickTodoEnd || s;
        if (s && e && s > e) {
            addToast('开始日期不能晚于截止日期', 'error');
            return;
        }
        const created: Task = {
            id: crypto.randomUUID(),
            title: trimmed,
            pactKind: 'personal',
            supervisorId: '',
            tone: 'gentle',
            startDate: s !== e ? s : undefined,
            deadline: e || recordDate,
            timeSlot: quickTodoSlot.trim() || undefined,
            isCompleted: false,
            createdAt: Date.now(),
        };
        await DB.saveTask(created);
        setQuickTodoText('');
        setQuickTodoSlot('');
        setShowQuickTodoModal(false);
        notifyTimeContractChanged();
        markAmsgStateDirtyForAll({ characters, userProfile, groups, realtimeConfig });
        trackDiaryEvent('保存时光契约条目', { kind: 'task', action: 'create', outcome: 'success' });
        addToast(`已记入${recordDateLabel}待办`, 'success');
    };

    // ─── 自定义便签页签动作 ───
    const handleCreateCustomTab = async (tracker: CustomLifeTracker) => {
        await saveSettings({ customTrackers: [...customTrackers, tracker] });
        setTab(`custom:${tracker.id}`);
        addToast(`已添加「${tracker.name}」便签`, 'success');
    };

    const handleLogCustomTracker = async (tracker: CustomLifeTracker, value: string | number | boolean) => {
        const existing = dayCustom.find(r => r.payload?.trackerId === tracker.id);
        if (existing && (tracker.kind === 'choice' || tracker.kind === 'check')) {
            await DB.saveLifeRecord({
                ...existing,
                timestamp: Date.now(),
                payload: {
                    ...existing.payload,
                    trackerId: tracker.id,
                    name: tracker.name,
                    value,
                    ...(tracker.unit ? { unit: tracker.unit } : {}),
                },
            });
            await readRecords();
            dirty();
            addToast(`已记入：${tracker.name} · ${value}`, 'success');
            return;
        }
        await addUserRecord('custom', tracker.kind, {
            trackerId: tracker.id,
            name: tracker.name,
            value,
            ...(tracker.unit ? { unit: tracker.unit } : {}),
        }, { date: recordDate });
        addToast(`已记入：${tracker.name} · ${value}${tracker.unit || ''}`, 'success');
    };

    const handleDeleteCustomTrackerDef = async (tracker: CustomLifeTracker) => {
        const ok = await requestConfirm({
            title: `移除「${tracker.name}」便签？`,
            message: `确定从便签栏取下「${tracker.name}」吗？以往已记录的历史条目会保留。`,
            confirmText: '取下',
            variant: 'danger',
        });
        if (!ok) return;
        await saveSettings({
            customTrackers: customTrackers.filter(t => t.id !== tracker.id),
        });
        if (tab === `custom:${tracker.id}`) setTab('overview');
        addToast(`已取下「${tracker.name}」便签`, 'success');
    };

    // ─── 生理期 ───
    const periodStatus = useMemo(() => computePeriodStatus(records, settings, recordDate), [records, settings, recordDate]);
    const editingBoundaries = periodBackfillDay ? dayBoundaries(periodBackfillDay) : [];
    function dayBoundaries(date: string) {
        return effectiveRecords.filter(r => r.module === 'period' && r.date === date);
    }
    const periodBusy = useRef(false);
    const changePeriod = async (date: string, kind: 'start' | 'end' | 'clear', append = false) => {
        if (periodBusy.current || !isRecordableLifeDate(date)) return;
        const existing = dayBoundaries(date);
        if (append && existing.some(r => r.kind === kind)) {
            addToast('当天已记过这个节点，可以点「更正生理期记录」修改', 'info');
            return;
        }
        const label = kind === 'start' ? '开始' : kind === 'end' ? '结束' : '清除';
        periodBusy.current = true;
        try {
            const previousStart = kind === 'end' && effectiveRecords.some(r => r.module === 'period' && r.kind === 'start'
                && (r.date < date || (append && r.date === date)));
            const endNote = kind === 'end' && !previousStart ? '此前没有开始记录，只会保存结束日期。' : '';
            const ok = await requestConfirm({
                title: kind === 'clear' ? '清除当日生理期记录？' : '确认生理期日期',
                message: kind === 'clear' ? `清除 ${date} 的生理期开始和结束记录？`
                    : `${date} · ${!append && existing.length ? '将当天已有节点更正为' : '记录生理期'}${label}。${endNote}`,
                confirmText: kind === 'clear' ? '确认清除' : '确认保存',
                ...(kind === 'clear' ? { variant: 'danger' as const } : {}),
            });
            if (!ok) return;
            const replacement: LifeRecord | null = kind === 'clear' ? null : {
                id: newId('life'), module: 'period', kind, date, timestamp: Date.now(),
                payload: {}, recordedBy: 'user', reviewStatus: 'confirmed',
            };
            await DB.correctPeriodDay(date, existing.map(r => r.id), replacement, append);
            await readRecords();
            dirty();
            setPeriodBackfillDay(null);
            addToast(`已保存 ${date} 的更改`, 'success');
        } catch (error) {
            await readRecords();
            addToast(error instanceof Error ? error.message : '保存失败，请重试', 'error');
        } finally {
            periodBusy.current = false;
        }
    };

    // ─── 锻炼打卡：时长必填（分钟），项目选填 ───
    const [exActivity, setExActivity] = useState('');
    const [exMinutes, setExMinutes] = useState('');
    const exerciseRecords = useMemo(() => effectiveRecords.filter(r => r.module === 'exercise'), [effectiveRecords]);
    const sessionExerciseRecords = useMemo(() => exerciseRecords.filter(r => r.kind !== 'band_summary'), [exerciseRecords]);
    const dayBandRecord = useMemo(
        () => exerciseRecords.filter(r => r.kind === 'band_summary' && r.date === recordDate).pop(),
        [exerciseRecords, recordDate],
    );
    const weekStart = useMemo(() => weekStartOf(recordDate), [recordDate]);
    const weekEnd = useMemo(() => lifeAddDays(weekStart, 6), [weekStart]);
    const weekSessions = useMemo(
        () => sessionExerciseRecords.filter(r => r.date >= weekStart && r.date <= weekEnd).length,
        [sessionExerciseRecords, weekStart, weekEnd],
    );
    const weekGoal = settings?.exerciseWeeklyGoal || 0;
    const todayExerciseMinutes = useMemo(
        () => sessionExerciseRecords.filter(r => r.date === recordDate).reduce((sum, r) => sum + exerciseMinutesOf(r), 0),
        [sessionExerciseRecords, recordDate],
    );

    const handleAddExercise = async () => {
        if (!isRecordableLifeDate(recordDate)) return;
        const mins = parseExerciseMinutes(exMinutes);
        if (mins <= 0) { addToast('请填写锻炼时长（分钟）', 'error'); return; }
        await addUserRecord('exercise', 'session', {
            ...(exActivity.trim() ? { activity: exActivity.trim() } : {}),
            durationMin: mins,
        }, { date: recordDate });
        setExActivity('');
        setExMinutes('');
        addToast(recordDate === today ? '锻炼已打卡' : `已补记：${fmtCN(recordDate)} 锻炼`, 'success');
    };

    // ─── 奶茶：一天最多一杯，点一下就是一杯；跟随选中日期，可补记本月的过去某天 ───
    const teaMonth = monthKeyOf(recordDate);
    const monthTeaCups = useMemo(
        () => effectiveRecords.filter(r => r.module === 'milkTea' && (r.date || '').startsWith(teaMonth)).length,
        [effectiveRecords, teaMonth],
    );
    const dayTea = useMemo(
        () => effectiveRecords.find(r => r.module === 'milkTea' && r.date === recordDate) || null,
        [effectiveRecords, recordDate],
    );

    const handleTeaCheckIn = async () => {
        if (!isRecordableLifeDate(recordDate)) return;
        if (!dayTea) {
            await addUserRecord('milkTea', 'cup', {}, { date: recordDate });
            addToast(recordDate === today ? '今天的奶茶已打卡 ✓' : `已补记：${fmtCN(recordDate)} 奶茶 ✓`, 'success');
            return;
        }
        const ok = await requestConfirm({
            title: '取消这天的奶茶打卡？',
            message: `${fmtCN(recordDate)} 的这一杯会从当月杯数里减掉。`,
            confirmText: '取消打卡',
            variant: 'danger',
        });
        if (!ok) return;
        await DB.deleteLifeRecord(dayTea.id);
        setRecords(current => current.filter(r => r.id !== dayTea.id));
        dirty();
        addToast('已取消奶茶打卡', 'info');
    };

    // ─── 月份浏览：本月看日历，过去月份只看一句话总结 ───
    const viewMonth = monthKeyOf(recordDate);
    const currentMonth = monthKeyOf(today);
    const isPastMonth = viewMonth < currentMonth;
    const shiftViewMonth = (delta: number) => {
        const next = shiftMonthKey(viewMonth, delta);
        setRecordDate(next >= currentMonth ? today : `${next}-01`);
    };
    const monthSummaryText = useMemo(
        () => (isPastMonth ? buildMonthSummary(records, viewMonth, today) : ''),
        [isPastMonth, records, viewMonth, today],
    );
    const currentYear = today.slice(0, 4);
    const yearSummaryText = useMemo(
        () => (yearView ? buildYearSummary(records, yearView, today) : ''),
        [yearView, records, today],
    );
    const yearTeaMonths = useMemo(
        () => (yearView ? buildYearMilkTeaMonths(records, yearView) : []),
        [yearView, records],
    );

    // ─── 手环截图导入落库 ───
    const handleConfirmBandImport = async (summary: ParsedBandSummary) => {
        const targetDate = summary.date;
        if (!isRecordableLifeDate(targetDate)) throw new Error('请选择今天或更早的记录日期');
        const entries: LifeRecord[] = [];
        const collect = (module: LifeRecordModule, kind: string, payload: LifeRecord['payload']) => entries.push({
            id: newId('life'), module, kind, date: targetDate, timestamp: Date.now(), payload,
            recordedBy: 'user', reviewStatus: 'confirmed',
        });
        if (summary.steps || summary.activeKcal || summary.exerciseMinutes) {
            collect('exercise', summary.activityName ? 'session' : 'band_summary', {
                activity: summary.activityName || `${summary.sourceApp || '手环'}活动汇总`,
                ...(summary.steps ? { steps: summary.steps } : {}),
                ...(summary.activeKcal ? { activeKcal: summary.activeKcal } : {}),
                ...(summary.exerciseMinutes ? { duration: `${summary.exerciseMinutes}分钟` } : {}),
            });
        }
        if (!entries.length) throw new Error('请至少填写一项运动数据');
        await DB.saveLifeRecords(entries);
        setRecords(current => [...entries, ...current]);
        dirty();
        trackDiaryEvent('导入手环健康截图');
        setRecordDate(targetDate);
        addToast(`已将手环数据记入 ${fmtCN(targetDate)}`, 'success');
    };

    if (!loaded) {
        return (
            <div className="py-16 text-center text-xs" style={{ color: 'var(--lf-muted)' }}>
                {loadFailed ? <button type="button" onClick={loadDiary}>生活记录读取失败 · 点此重试</button> : '✦ 正在翻开手账页… ✦'}
            </div>
        );
    }

    const activeCustomTracker = tab.startsWith('custom:')
        ? customTrackers.find(t => t.id === tab.slice('custom:'.length)) || null
        : null;

    type HeroModuleKey = 'todo' | 'exercise';
    const heroCandidates = (
        [
            ['todo', '待办'],
            ['exercise', '运动'],
        ] as Array<[HeroModuleKey, string]>
    ).filter(([k]) => !hiddenModules.includes(k));

    const preferredHero = settings?.overviewHeroModule || 'todo';
    const effectiveHero: HeroModuleKey | null = heroCandidates.some(([k]) => k === preferredHero)
        ? preferredHero
        : (heroCandidates[0]?.[0] || null);
    const effectiveHeroLabel = heroCandidates.find(([k]) => k === effectiveHero)?.[1] || '待办';

    const renderHeroSwitcherBtn = () =>
        heroCandidates.length > 1 ? (
            <button
                type="button"
                onClick={() => setShowHeroPicker(v => !v)}
                className="px-2.5 py-0.5 rounded-full text-[10.5px] font-semibold lf-btn-brass"
                title="自选首页置顶主卡"
            >
                置顶 · {effectiveHeroLabel} ▾
            </button>
        ) : null;

    const renderHeroPickerRow = () =>
        showHeroPicker && heroCandidates.length > 1 ? (
            <div
                className="flex flex-wrap items-center justify-between gap-1.5 rounded-xl px-2.5 py-2 text-[11px]"
                style={{ background: 'var(--lf-card-alt)', border: '1px solid var(--lf-rule)' }}
            >
                <span style={{ color: 'var(--lf-muted)' }}>置顶主卡：</span>
                <div className="flex flex-wrap gap-1">
                    {heroCandidates.map(([k, lbl]) => (
                        <button
                            key={k}
                            type="button"
                            onClick={() => {
                                setShowHeroPicker(false);
                                void saveSettings({ overviewHeroModule: k }, false);
                            }}
                            className={`px-2.5 py-0.5 text-[10.5px] ${effectiveHero === k ? 'lf-btn-primary' : 'lf-btn-brass bg-white'}`}
                        >
                            {lbl}
                        </button>
                    ))}
                </div>
            </div>
        ) : null;

    const renderCeremonialTodoCard = (asHero: boolean) => (
        <div className={asHero ? 'lf-hero-note space-y-2.5' : 'lf-fan-card space-y-2.5'}>
            {asHero && <span aria-hidden className="lf-washi-tape" />}

            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                    <FourPointStar size={8} color="var(--lf-brass)" />
                    <span className="text-[13.5px] font-bold whitespace-nowrap" style={{ color: 'var(--lf-ink)' }}>
                        {recordDateLabel}待办
                    </span>
                    <span
                        className="text-[10.5px] px-2 py-0.5 rounded-full font-semibold tabular-nums whitespace-nowrap"
                        style={{ background: 'var(--lf-chip-bg)', color: 'var(--lf-crimson)' }}
                    >
                        {dayOpenTodoCount > 0 ? `${dayOpenTodoCount} 项待办` : (dayAllTodos.length > 0 ? '全部达成 ✓' : '轻手账')}
                    </span>
                    {asHero && !hiddenModules.includes('period') && periodStatus.inPeriod && (
                        <button
                            type="button"
                            onClick={() => setTab('period')}
                            className="px-2 py-0.5 rounded-full text-[10px] font-semibold whitespace-nowrap"
                            style={{ background: '#fff1f5', color: '#c96f89', border: '1px solid #f2c2d0' }}
                        >
                            经期 D{periodStatus.dayN}
                        </button>
                    )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                    {asHero && renderHeroSwitcherBtn()}
                    <button
                        type="button"
                        aria-label="新建待办"
                        onClick={openQuickTodoModal}
                        className="w-7 h-7 rounded-full flex items-center justify-center lf-btn-primary active:scale-90 transition-transform"
                        title="新建待办事项"
                    >
                        {LifeIcons.plus ? LifeIcons.plus('currentColor') : '+'}
                    </button>
                </div>
            </div>

            {asHero && renderHeroPickerRow()}

            {/* 仪式感编号横线手账清单 */}
            <div
                className="rounded-2xl px-3 py-1.5"
                style={{ background: 'var(--lf-card-alt)', border: '1px solid var(--lf-rule)' }}
            >
                {dayAllTodos.length > 0 ? (
                    dayAllTodos.slice(0, 5).map((task, idx) => (
                        <div
                            key={task.id}
                            className="flex items-center gap-2.5 py-2 border-b border-dashed last:border-0"
                            style={{ borderColor: 'var(--lf-rule-strong)' }}
                        >
                            <span
                                className="text-[11px] font-bold tabular-nums w-5 shrink-0"
                                style={{ color: task.isCompleted ? 'var(--lf-faint)' : 'var(--lf-rose)' }}
                            >
                                {String(idx + 1).padStart(2, '0')}.
                            </span>
                            <button
                                type="button"
                                disabled={futureDay}
                                onClick={() => void handleToggleTodoItem(task)}
                                className="flex items-center gap-2.5 flex-1 min-w-0 text-left group"
                            >
                                <span
                                    className="w-4 h-4 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0"
                                    style={task.isCompleted ? {
                                        background: 'var(--lf-chip-active-bg)',
                                        color: '#ffffff',
                                    } : {
                                        background: '#ffffff',
                                        border: '1.5px solid var(--lf-rule-strong)',
                                        color: 'transparent',
                                    }}
                                >
                                    ✓
                                </span>
                                <span
                                    className={`text-[13px] truncate ${task.isCompleted ? 'line-through' : 'font-semibold'}`}
                                    style={{ color: task.isCompleted ? 'var(--lf-faint)' : 'var(--lf-ink)' }}
                                >
                                    {task.title}
                                </span>
                            </button>
                            {task.timeSlot && (
                                <span
                                    className="text-[10px] px-2 py-0.5 rounded-full shrink-0"
                                    style={{ background: '#ffffff', color: 'var(--lf-muted)', border: '1px solid var(--lf-rule)' }}
                                >
                                    {task.timeSlot}
                                </span>
                            )}
                        </div>
                    ))
                ) : (
                    <button
                        type="button"
                        onClick={openQuickTodoModal}
                        className="w-full py-2.5 text-left"
                    >
                        <div
                            className="flex items-center gap-2 pb-2 border-b border-dashed text-xs"
                            style={{ borderColor: 'var(--lf-rule-strong)', color: 'var(--lf-muted)' }}
                        >
                            <span className="text-[11px] font-bold tabular-nums" style={{ color: 'var(--lf-rose)' }}>01.</span>
                            <span>{recordDateLabel}还没有排期，轻点「＋ 记待办」添一件小目标吧</span>
                        </div>
                    </button>
                )}
            </div>

            <div className="flex items-center justify-between pt-0.5 px-0.5">
                <span className="text-[10.5px]" style={{ color: 'var(--lf-faint)' }}>
                    {dayAllTodos.length > 5 ? `还有 ${dayAllTodos.length - 5} 项待办收在分册内` : '轻点圆圈即可勾选完成'}
                </span>
                <button
                    type="button"
                    onClick={() => setTab('todo')}
                    className="text-[11px] font-semibold"
                    style={{ color: 'var(--lf-crimson)' }}
                >
                    区间排期与闹钟 ›
                </button>
            </div>
        </div>
    );

    // 月份导航条：本月往左翻就进入「过去月份＝只看总结」的模式
    const renderMonthBar = () => (
        <div className="flex items-center justify-between gap-2 px-1">
            <button
                type="button"
                aria-label="上个月"
                onClick={() => shiftViewMonth(-1)}
                className="w-7 h-7 rounded-full flex items-center justify-center text-sm font-bold lf-btn-brass shrink-0"
            >
                ‹
            </button>
            <span className="text-[12.5px] font-bold tabular-nums truncate" style={{ color: 'var(--lf-ink)' }}>
                {monthLabelCN(viewMonth)}
                {isPastMonth && <span className="text-[10.5px] font-medium ml-1.5" style={{ color: 'var(--lf-muted)' }}>月总结</span>}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
                {isPastMonth && (
                    <button
                        type="button"
                        onClick={() => setRecordDate(today)}
                        className="text-[10.5px] font-bold px-2.5 py-1 rounded-full lf-btn-primary"
                    >
                        回本月
                    </button>
                )}
                <button
                    type="button"
                    aria-label="下个月"
                    onClick={() => shiftViewMonth(1)}
                    disabled={viewMonth >= currentMonth}
                    className="w-7 h-7 rounded-full flex items-center justify-center text-sm font-bold lf-btn-brass disabled:opacity-35"
                >
                    ›
                </button>
            </div>
        </div>
    );

    // 年度总结：从月总结页进入，只读一句话；年份可往前翻，今年标注「截至目前」
    if (yearView) {
        const canGoNextYear = yearView < currentYear;
        const teaMax = Math.max(1, ...yearTeaMonths);
        const teaTotal = yearTeaMonths.reduce((sum, cups) => sum + cups, 0);
        return (
            <div className="space-y-3.5">
                <div className="flex items-center justify-between gap-2 px-1">
                    <button
                        type="button"
                        aria-label="上一年"
                        onClick={() => setYearView(String(parseInt(yearView, 10) - 1))}
                        className="w-7 h-7 rounded-full flex items-center justify-center text-sm font-bold lf-btn-brass shrink-0"
                    >
                        ‹
                    </button>
                    <span className="text-[12.5px] font-bold tabular-nums truncate" style={{ color: 'var(--lf-ink)' }}>
                        {yearView} 年
                        <span className="text-[10.5px] font-medium ml-1.5" style={{ color: 'var(--lf-muted)' }}>年度总结</span>
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                        <button
                            type="button"
                            onClick={() => setYearView(null)}
                            className="text-[10.5px] font-bold px-2.5 py-1 rounded-full lf-btn-primary"
                        >
                            返回月份
                        </button>
                        <button
                            type="button"
                            aria-label="下一年"
                            onClick={() => setYearView(String(parseInt(yearView, 10) + 1))}
                            disabled={!canGoNextYear}
                            className="w-7 h-7 rounded-full flex items-center justify-center text-sm font-bold lf-btn-brass disabled:opacity-35"
                        >
                            ›
                        </button>
                    </div>
                </div>
                <OrnateFanCard className="space-y-3">
                    <OrnateSectionTitle title={`${yearView} 年度总结`} />
                    <p className="text-[15px] font-bold leading-relaxed text-center py-3" style={{ color: 'var(--lf-ink)' }}>
                        {yearSummaryText}
                    </p>
                    <div>
                        <div className="flex items-baseline justify-between gap-2 mb-2">
                            <span className="text-[11px] font-bold" style={{ color: 'var(--lf-muted)' }}>每月奶茶</span>
                            <span className="text-[10px] font-medium tabular-nums" style={{ color: 'var(--lf-faint)' }}>共 {teaTotal} 杯</span>
                        </div>
                        <div className="flex items-end gap-[3px] h-[84px]" role="group" aria-label={`${yearView} 年每月奶茶杯数`}>
                            {yearTeaMonths.map((cups, index) => (
                                <span key={index} className="flex-1 min-w-0 flex flex-col items-center justify-end gap-1"
                                    aria-label={`${index + 1}月 ${cups} 杯`}>
                                    {cups > 0 && <span className="text-[9px] leading-none font-bold tabular-nums" style={{ color: 'var(--lf-ink)' }}>{cups}</span>}
                                    <span className="w-full rounded-t-[3px]" style={{
                                        height: cups > 0 ? Math.max(8, Math.round((cups / teaMax) * 60)) : 2,
                                        background: cups > 0 ? 'var(--lf-brass)' : 'color-mix(in srgb, var(--lf-ink) 10%, transparent)',
                                    }} />
                                    <span className="text-[9px] leading-none tabular-nums" style={{ color: 'var(--lf-muted)' }}>{index + 1}</span>
                                </span>
                            ))}
                        </div>
                    </div>
                    <p className="text-[10.5px] text-center" style={{ color: 'var(--lf-faint)' }}>
                        只统计本机记录；待办不计入，也不调用任何 API。
                    </p>
                </OrnateFanCard>
            </div>
        );
    }

    // 过去月份：不显示日历、不做打卡，只留这一句话
    if (isPastMonth) {
        return (
            <div className="space-y-3.5">
                {renderMonthBar()}
                <OrnateFanCard className="space-y-3">
                    <OrnateSectionTitle title={`${monthLabelCN(viewMonth)}小结`} />
                    <p className="text-[15px] font-bold leading-relaxed text-center py-3" style={{ color: 'var(--lf-ink)' }}>
                        {monthSummaryText}
                    </p>
                    <p className="text-[10.5px] text-center" style={{ color: 'var(--lf-faint)' }}>
                        过去的月份只保留这句总结；待办不计入。
                    </p>
                    <button
                        type="button"
                        onClick={() => setYearView(viewMonth.slice(0, 4))}
                        className="w-full py-2.5 text-xs font-bold lf-btn-brass"
                    >
                        {viewMonth.slice(0, 4)} 年度总结 ›
                    </button>
                </OrnateFanCard>
            </div>
        );
    }

    return (
        <div className="space-y-3.5">
            {renderMonthBar()}
            {/* Layer 0：常驻整月矩阵（月份由顶部月份条控制） */}
            <UnifiedLifeCalendar
                selectedDate={recordDate}
                today={today}
                onSelectDate={setRecordDate}
                records={records}
                tasks={tasks}
                settings={settings}
                hiddenModules={hiddenModules}
                activeCharacterCount={activeCharCount}
                onPeriodDayTap={setPeriodBackfillDay}
            />

            {/* Layer 1：半透柔光活页纸面 + 顶部便签栏（末位带「＋」直建自定义便签） */}
            <div>
                <div
                    {...binderDragProps}
                    role="tablist"
                    aria-label="生活记录分册"
                    className="lf-drag-strip flex items-end gap-1.5 px-2 pt-1"
                >
                    <DieCutBinderTab
                        label="今日"
                        icon={LifeIcons.overview('currentColor')}
                        active={tab === 'overview'}
                        onSelect={() => setTab('overview')}
                    />
                    {visibleModules.map(m => (
                        <DieCutBinderTab
                            key={m}
                            label={MODULE_META[m].cn}
                            icon={MODULE_META[m].icon('currentColor')}
                            active={tab === m}
                            onSelect={() => {
                                if (m !== 'todo') setShortcutTodo(false);
                                setTab(m);
                            }}
                            onLongPress={() => setHideCandidate(m)}
                        />
                    ))}
                    {customTrackers.map(ct => (
                        <DieCutBinderTab
                            key={ct.id}
                            label={ct.name}
                            icon={LifeIcons.custom('currentColor')}
                            active={tab === `custom:${ct.id}`}
                            onSelect={() => setTab(`custom:${ct.id}`)}
                            onLongPress={() => void handleDeleteCustomTrackerDef(ct)}
                        />
                    ))}
                    <button
                        type="button"
                        aria-label="新建自定义便签"
                        onClick={() => setShowAddCustomModal(true)}
                        className="lf-binder-tab lf-binder-tab-add select-none touch-manipulation"
                        title="添加自定义便签页"
                    >
                        {LifeIcons.plus ? LifeIcons.plus('currentColor') : '+'}
                    </button>
                </div>

                {/* 柔雾活页纸面（承载浮起的纯白手贴卡片，形成鲜明的前后景深） */}
                <div
                    className="rounded-b-[24px] rounded-tr-[24px] rounded-tl-[16px] p-3.5 space-y-3.5"
                    style={{
                        background: 'var(--lf-sheet)',
                        border: '1px solid rgba(255, 255, 255, 0.85)',
                        boxShadow: 'var(--lf-sheet-shadow)',
                    }}
                >
                    {/* 非今日查阅/补记条 */}
                    {recordDate !== today && (
                        <div className="lf-luggage-tag flex items-center justify-between gap-2 text-xs">
                            <span className="lf-luggage-grommet" />
                            <span style={{ color: 'var(--lf-ink)' }}>
                                {recordDate < today
                                    ? `正在查阅 / 补记 ${fmtCN(recordDate)} 的记录`
                                    : `正在查看 ${fmtCN(recordDate)} 的排期`}
                            </span>
                            <button
                                type="button"
                                onClick={() => setRecordDate(today)}
                                className="px-3 py-1 text-[10.5px] font-bold lf-btn-primary shrink-0"
                            >
                                回今天
                            </button>
                        </div>
                    )}

                    {futureDay && tab !== 'todo' ? (
                        <div className="space-y-3">
                            {tab === 'overview' && !hiddenModules.includes('todo') && renderCeremonialTodoCard(false)}
                            <button type="button" disabled className="w-full rounded-xl py-3 text-xs lf-btn-brass opacity-60">待记录 · 当天可填写</button>
                        </div>
                    ) : <>
                    {/* ═════════ 分册 0：今日（默认置顶仪式感待办手账，也支持用户自选置顶运动打卡） ═════════ */}
                    {tab === 'overview' && (
                        <div className="space-y-3.5">
                            {/* ─── 1. 用户自选置顶主卡（默认：仪式感编号横线待办） ─── */}
                            {effectiveHero === 'todo' && !hiddenModules.includes('todo') && renderCeremonialTodoCard(true)}

                            {effectiveHero === 'exercise' && !hiddenModules.includes('exercise') && (
                                <div className="lf-hero-note space-y-3">
                                    <span aria-hidden className="lf-washi-tape" />
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-[13.5px] font-bold flex items-center gap-1.5" style={{ color: 'var(--lf-ink)' }}>
                                            {LifeIcons.exercise('var(--lf-crimson)')}
                                            <span>运动打卡</span>
                                        </span>
                                        {renderHeroSwitcherBtn()}
                                    </div>
                                    {renderHeroPickerRow()}
                                    <div className="flex items-center justify-between gap-3">
                                        <div className="min-w-0">
                                            <div className="text-sm font-bold truncate" style={{ color: 'var(--lf-ink)' }}>
                                                {todayExerciseMinutes > 0 ? `${recordDateLabel}已练 ${todayExerciseMinutes} 分钟` : `${recordDateLabel}还没打卡`}
                                            </div>
                                            <div className="text-xs mt-0.5" style={{ color: 'var(--lf-muted)' }}>
                                                本周已练 {weekSessions}{weekGoal ? ` / ${weekGoal}` : ''} 次 · 只填时长就能记
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setTab('exercise')}
                                            className="px-4 py-2 text-xs font-bold lf-btn-primary shrink-0"
                                        >
                                            去打卡 ›
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* ─── 2. 若置顶切到了锻炼，待办仍作为独立仪式感横格卡展示 ─── */}
                            {effectiveHero !== 'todo' && !hiddenModules.includes('todo') && renderCeremonialTodoCard(false)}

                            {/* ─── 3. 奶茶今日打卡（一天一杯，首页就能点） ─── */}
                            {!hiddenModules.includes('milkTea') && (
                                <div className="lf-vow-card flex items-center justify-between gap-3">
                                    <button
                                        type="button"
                                        onClick={() => setTab('milkTea')}
                                        className="flex items-center gap-3 min-w-0 flex-1 text-left"
                                    >
                                        <span
                                            className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
                                            style={{ background: 'var(--lf-chip-bg)', color: 'var(--lf-crimson)' }}
                                        >
                                            {LifeIcons.milkTea('currentColor')}
                                        </span>
                                        <span className="min-w-0 flex-1">
                                            <span className="flex items-center gap-1.5">
                                                <strong className="text-[13px] font-bold" style={{ color: 'var(--lf-ink)' }}>
                                                    奶茶
                                                </strong>
                                                <small className="text-[10.5px] tabular-nums" style={{ color: 'var(--lf-muted)' }}>
                                                    本月 {monthTeaCups} 杯
                                                </small>
                                            </span>
                                            <span className="block text-xs truncate mt-0.5" style={{ color: 'var(--lf-muted)' }}>
                                                {dayTea ? `${recordDateLabel}这一杯已记下 ✓` : '想喝就点一下，一天最多一杯'}
                                            </span>
                                        </span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={handleTeaCheckIn}
                                        className={`shrink-0 px-3.5 py-2 text-xs ${dayTea ? 'lf-btn-brass bg-white' : 'lf-btn-primary'}`}
                                    >
                                        {dayTea ? '已打卡 ✓' : '+1 杯'}
                                    </button>
                                </div>
                            )}

                            {/* ─── 4. 锻炼横版速览（已升为置顶主卡时不重复堆叠） ─── */}
                            {effectiveHero !== 'exercise' && !hiddenModules.includes('exercise') && (
                                <div className="lf-vow-card flex items-center justify-between gap-3">
                                    <button
                                        type="button"
                                        onClick={() => setTab('exercise')}
                                        className="flex items-center gap-3 min-w-0 flex-1 text-left"
                                    >
                                        <span
                                            className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
                                            style={{ background: 'var(--lf-chip-bg)', color: 'var(--lf-crimson)' }}
                                        >
                                            {LifeIcons.exercise('currentColor')}
                                        </span>
                                        <span className="min-w-0 flex-1">
                                            <span className="flex items-center gap-1.5">
                                                <strong className="text-[13px] font-bold" style={{ color: 'var(--lf-ink)' }}>
                                                    运动打卡
                                                </strong>
                                                <small className="text-[10.5px] tabular-nums" style={{ color: 'var(--lf-muted)' }}>
                                                    本周 {weekSessions}{weekGoal ? `/${weekGoal}` : ''} 次
                                                </small>
                                            </span>
                                            <span className="block text-xs truncate mt-0.5" style={{ color: 'var(--lf-muted)' }}>
                                                {todayExerciseMinutes > 0
                                                    ? `${recordDateLabel}已练 ${todayExerciseMinutes} 分钟`
                                                    : (dayBandRecord?.payload?.steps ? `${recordDateLabel} ${dayBandRecord.payload.steps} 步` : '只填时长也能打卡')}
                                            </span>
                                        </span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setTab('exercise')}
                                        className="shrink-0 px-3.5 py-2 text-xs lf-btn-brass bg-white"
                                    >
                                        去打卡 ›
                                    </button>
                                </div>
                            )}

                            {/* 若用户通过「＋」自建了便签页，独立展示一行快捷入口 */}
                            {customTrackers.length > 0 && (
                                <OrnateFanCard className="space-y-2">
                                    <div className="flex items-center justify-between">
                                        <span className="text-xs font-bold" style={{ color: 'var(--lf-crimson)' }}>
                                            我的自定义便签
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => setShowAddCustomModal(true)}
                                            className="text-[11px] font-semibold"
                                            style={{ color: 'var(--lf-muted)' }}
                                        >
                                            + 添加
                                        </button>
                                    </div>
                                    <div className="flex flex-wrap gap-1.5">
                                        {customTrackers.map(ct => {
                                            const hit = dayCustom.find(r => r.payload?.trackerId === ct.id || r.payload?.name === ct.name);
                                            return (
                                                <button
                                                    key={ct.id}
                                                    type="button"
                                                    onClick={() => setTab(`custom:${ct.id}`)}
                                                    className={`px-3 py-1.5 text-xs ${hit ? 'lf-btn-primary' : 'lf-btn-brass'}`}
                                                >
                                                    {ct.name}
                                                    {hit ? ` · ${hit.payload?.value ?? '✓'}${ct.unit || ''}` : ' ›'}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </OrnateFanCard>
                            )}

                        </div>
                    )}

                    {/* ═════════ 分册：奶茶（一天一杯，点一下就是一杯） ═════════ */}
                    {tab === 'milkTea' && visibleModules.includes('milkTea') && (
                        <OrnateFanCard className="space-y-4">
                            <OrnateSectionTitle title={`${recordDateLabel}奶茶打卡`} />
                            <div className="text-center py-2">
                                <div className="text-[11px]" style={{ color: 'var(--lf-muted)' }}>{monthLabelCN(teaMonth)}累计</div>
                                <div className="flex items-baseline justify-center gap-1.5 mt-1">
                                    <span className="text-[44px] font-extrabold leading-none tabular-nums" style={{ color: 'var(--lf-crimson)' }}>{monthTeaCups}</span>
                                    <span className="text-sm font-bold" style={{ color: 'var(--lf-ink)' }}>杯</span>
                                </div>
                                <div className="text-xs mt-2" style={{ color: 'var(--lf-muted)' }}>
                                    {dayTea
                                        ? `${recordDateLabel}已记下这一杯`
                                        : (recordDate === today ? '今天还没喝吗？点一下就是一整杯' : `${recordDateLabel}还没记，点一下补上`)}
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={handleTeaCheckIn}
                                className={`w-full py-3 text-sm font-bold ${dayTea ? 'lf-btn-brass' : 'lf-btn-primary'}`}
                            >
                                {dayTea ? '这日已打卡 ✓（点此可取消）' : (recordDate === today ? '＋1 杯 · 今日打卡' : '＋1 杯 · 补记这天')}
                            </button>
                            <div className="text-[10.5px] text-center" style={{ color: 'var(--lf-faint)' }}>
                                一天只记一杯；本月过去的日子可以补记，整月过去后只在月总结里出现。
                            </div>
                        </OrnateFanCard>
                    )}

                    {/* ═════════ 分册：锻炼打卡 ═════════ */}
                    {tab === 'exercise' && visibleModules.includes('exercise') && (
                        <div className="space-y-3.5">
                            <OrnateFanCard className="space-y-3">
                                <OrnateSectionTitle title={`${recordDateLabel}运动打卡与手环`} />
                                <div className="flex items-end gap-2">
                                    <input
                                        value={exMinutes}
                                        onChange={e => setExMinutes(e.target.value)}
                                        inputMode="numeric"
                                        placeholder="时长（分钟）"
                                        className="lf-ruled-input w-24 text-center"
                                    />
                                    <input
                                        value={exActivity}
                                        onChange={e => setExActivity(e.target.value)}
                                        placeholder="项目（选填：跑步 / 普拉提 / 散步…）"
                                        className="lf-ruled-input flex-1 min-w-0"
                                    />
                                    <button
                                        type="button"
                                        onClick={handleAddExercise}
                                        className="shrink-0 px-4 py-1.5 text-xs font-bold lf-btn-primary"
                                    >
                                        打卡
                                    </button>
                                </div>
                                <p className="text-[10.5px]" style={{ color: 'var(--lf-faint)' }}>
                                    只填时长就能打卡；项目留空也可以。
                                </p>
                                <div className="lf-luggage-tag flex items-center justify-between gap-2">
                                    <span className="lf-luggage-grommet" />
                                    <span className="text-[11.5px] flex items-center gap-1.5" style={{ color: 'var(--lf-ink)' }}>
                                        {LifeIcons.watch('var(--lf-crimson)')}
                                        <span>
                                            {dayBandRecord?.payload
                                                ? [
                                                    dayBandRecord.payload.steps ? `${dayBandRecord.payload.steps} 步` : '',
                                                    dayBandRecord.payload.activeKcal ? `${dayBandRecord.payload.activeKcal} kcal` : '',
                                                ].filter(Boolean).join(' · ')
                                                : '有运动手环或圆环截图？'}
                                        </span>
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => setShowBandSheet(true)}
                                        className="shrink-0 text-[10.5px] font-bold px-2.5 py-1 lf-btn-brass"
                                    >
                                        识图导入 ›
                                    </button>
                                </div>

                                {exerciseRecords.length > 0 && (
                                    <div className="space-y-1 pt-2 border-t border-dashed" style={{ borderColor: 'var(--lf-rule)' }}>
                                        {exerciseRecords.slice(0, 12).map(r => (
                                            <div
                                                key={r.id}
                                                className="flex items-center gap-2 py-1.5 text-xs border-b border-dashed last:border-0"
                                                style={{ borderColor: 'var(--lf-rule-soft)' }}
                                            >
                                                <FourPointStar size={7} color="var(--lf-chip-active-bg)" className="shrink-0" />
                                                <span className="flex-1 truncate" style={{ color: 'var(--lf-ink)' }}>
                                                    {fmtCN(r.date)} · {r.kind === 'band_summary'
                                                        ? [r.payload.steps ? `${r.payload.steps}步` : '', r.payload.activeKcal ? `${r.payload.activeKcal}kcal` : '', r.payload.duration].filter(Boolean).join(' ')
                                                        : exerciseRecordLabel(r)}
                                                    <span className="text-[10px]" style={{ color: 'var(--lf-faint)' }}>{recordedByLabel(r)}</span>
                                                </span>
                                                <button type="button" onClick={() => removeRecord(r)} className="px-1 opacity-60 hover:opacity-100" style={{ color: 'var(--lf-muted)' }}>✕</button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </OrnateFanCard>

                            <OrnateFanCard alt className="space-y-2">
                                <OrnateSectionTitle title="每周运动小目标（角色陪伴鼓励）" />
                                <div className="flex items-center justify-between">
                                    <span className="text-xs" style={{ color: 'var(--lf-muted)' }}>
                                        每周目标次数（本周已练 {weekSessions} 次）
                                    </span>
                                    <input
                                        type="number"
                                        min={0}
                                        max={21}
                                        defaultValue={weekGoal}
                                        onBlur={async e => {
                                            const n = parseInt(e.target.value, 10);
                                            if (!isNaN(n) && n >= 0 && n <= 21 && n !== weekGoal) await saveSettings({ exerciseWeeklyGoal: n });
                                        }}
                                        className="lf-ruled-input w-12 text-center font-bold tabular-nums !py-0.5"
                                    />
                                </div>
                                <textarea
                                    defaultValue={settings?.exercisePlanNote || ''}
                                    onBlur={async e => {
                                        const v = e.target.value.trim();
                                        if (v !== (settings?.exercisePlanNote || '')) await saveSettings({ exercisePlanNote: v });
                                    }}
                                    placeholder="写下每周运动约定（如：周二周四拉伸 / 周末散步）——开启注入的角色会自然陪伴督促"
                                    className="w-full h-16 text-xs leading-relaxed rounded-xl p-2.5 outline-none resize-none bg-white"
                                    style={{ color: 'var(--lf-ink)', border: '1px solid var(--lf-rule)' }}
                                />
                            </OrnateFanCard>
                        </div>
                    )}

                    {/* ═════════ 自定义便签独立页 ═════════ */}
                    {activeCustomTracker && (
                        <CustomTrackerSheet
                            tracker={activeCustomTracker}
                            dateLabel={recordDateLabel}
                            dayRecords={dayCustom.filter(
                                r => r.payload?.trackerId === activeCustomTracker.id || r.payload?.name === activeCustomTracker.name,
                            )}
                            allTrackerRecords={effectiveRecords.filter(
                                r => r.module === 'custom'
                                    && (r.payload?.trackerId === activeCustomTracker.id || r.payload?.name === activeCustomTracker.name),
                            )}
                            onLogValue={val => handleLogCustomTracker(activeCustomTracker, val)}
                            onDeleteRecord={removeRecord}
                            onToggleShareWithChar={async () => {
                                const next = customTrackers.map(t =>
                                    t.id === activeCustomTracker.id ? { ...t, injectToChar: !t.injectToChar } : t,
                                );
                                await saveSettings({ customTrackers: next });
                                addToast(
                                    !activeCustomTracker.injectToChar
                                        ? `已允许角色感知「${activeCustomTracker.name}」`
                                        : `已将「${activeCustomTracker.name}」设为仅自己可见`,
                                    'info',
                                );
                            }}
                            onDeleteTracker={() => handleDeleteCustomTrackerDef(activeCustomTracker)}
                            addToast={addToast}
                        />
                    )}

                    {/* ═════════ 分册 4：区间待办 ═════════ */}
                    {tab === 'todo' && visibleModules.includes('todo') && (
                        <OrnateTicketPlaque withTape>
                            <PersonalTodoModule allTasks={tasks} day={recordDate} onSelectDay={setRecordDate} />
                        </OrnateTicketPlaque>
                    )}

                    {/* ═════════ 分册：生理期 ═════════ */}
                    {tab === 'period' && visibleModules.includes('period') && (
                        <OrnateTicketPlaque withTape>
                            <CenteredEditorialHead label="身体周期与预测" en="CYCLE CARE" />
                            <div className="text-center py-2">
                                {periodStatus.inPeriod ? (
                                    <>
                                        <div className="text-xs mb-1" style={{ color: 'var(--lf-muted)' }}>
                                            {fmtCN(periodStatus.lastStart!)} 开始
                                        </div>
                                        <div style={{ color: 'var(--lf-crimson)' }}>
                                            <span className="text-sm mr-1">第</span>
                                            <span className="text-[40px] font-extrabold leading-none tabular-nums">{periodStatus.dayN}</span>
                                            <span className="text-sm ml-1">天</span>
                                        </div>
                                        <div className="mt-2">
                                            <WaxSealStamp text="生理期中 · 多喝温热饮" active />
                                        </div>
                                    </>
                                ) : periodStatus.lastStart ? (
                                    <>
                                        <div className="text-[15px] font-bold" style={{ color: 'var(--lf-ink)' }}>当前不在生理期</div>
                                        <div className="text-xs mt-1" style={{ color: 'var(--lf-muted)' }}>
                                            上次 {fmtCN(periodStatus.lastStart)}{periodStatus.lastEnd ? ` ～ ${fmtCN(periodStatus.lastEnd)}` : ''}
                                        </div>
                                    </>
                                ) : (
                                    <>
                                        <div className="text-[15px] font-bold" style={{ color: 'var(--lf-ink)' }}>尚无周期记录</div>
                                        <div className="text-xs mt-1" style={{ color: 'var(--lf-muted)' }}>来了轻点下方按钮即可；以前的日子也可补记</div>
                                    </>
                                )}

                                {periodStatus.lastStart && periodStatus.daysUntilNext !== undefined && (
                                    <div className="flex flex-wrap justify-center gap-1.5 mt-3">
                                        <span
                                            className="text-xs px-3 py-1 rounded-full font-semibold"
                                            style={{ color: 'var(--lf-crimson)', background: 'var(--lf-chip-bg)' }}
                                        >
                                            {periodStatus.daysUntilNext >= 0
                                                ? `下次经期约 ${fmtCN(periodStatus.nextPredicted!)} · ${periodStatus.daysUntilNext} 天后`
                                                : `较预测推迟 ${-periodStatus.daysUntilNext} 天`}
                                        </span>
                                        {periodStatus.ovulationDate && (
                                            <span
                                                className="text-xs px-3 py-1 rounded-full font-semibold"
                                                style={{ color: '#6b5aa8', background: '#f5f2ff', border: '1px solid #d5cef0' }}
                                            >
                                                排卵期预测 {fmtMD(periodStatus.ovulationStart!)}~{fmtMD(periodStatus.ovulationEnd!)}（✦排卵日 {fmtMD(periodStatus.ovulationDate)}）
                                            </span>
                                        )}
                                    </div>
                                )}

                                <div className="flex flex-wrap justify-center gap-2 mt-4">
                                    <button
                                        type="button"
                                        onClick={() => void changePeriod(recordDate, periodStatus.inPeriod ? 'end' : 'start', true)}
                                        className="px-6 py-2.5 text-xs font-bold lf-btn-primary"
                                    >
                                        {recordDateLabel} · 记录{periodStatus.inPeriod ? '结束' : '开始'}
                                    </button>
                                    <button
                                            type="button"
                                            onClick={() => setPeriodBackfillDay(recordDate)}
                                            className="px-4 py-2.5 text-xs font-bold lf-btn-brass"
                                        >
                                            更正生理期记录
                                    </button>
                                </div>
                            </div>

                            <div className="mt-4 pt-3 flex items-center justify-between border-t border-dashed" style={{ borderColor: 'var(--lf-rule)' }}>
                                <span className="text-xs" style={{ color: 'var(--lf-muted)' }}>平均周期天数（参考估算）</span>
                                <span className="flex items-baseline gap-1">
                                    <input
                                        type="number"
                                        defaultValue={settings?.cycleLength || DEFAULT_CYCLE_LENGTH}
                                        onBlur={e => {
                                            const n = parseInt(e.target.value, 10);
                                            if (!isNaN(n) && n >= 15 && n <= 90) void saveSettings({ cycleLength: n });
                                        }}
                                        className="lf-ruled-input w-12 text-center font-bold tabular-nums !py-0.5"
                                    />
                                    <span className="text-xs" style={{ color: 'var(--lf-muted)' }}>天</span>
                                </span>
                            </div>
                        </OrnateTicketPlaque>
                    )}

                    </>}
                </div>
            </div>

            {/* 轻巧页脚提示 */}
            <footer className="text-center space-y-1 pt-1 pb-2">
                <div className="flex items-center justify-center gap-2" style={{ color: 'var(--lf-rose)' }}>
                    <BotanicalSprig />
                    <span className="text-[10.5px]" style={{ color: 'var(--lf-muted)' }}>
                        点便签栏「＋」可自建任意日常页签 · 长按便签可收起
                    </span>
                    <BotanicalSprig flip />
                </div>
                {hiddenBuiltin.length > 0 && (
                    <button
                        type="button"
                        onClick={() => setShowRestore(true)}
                        className="text-[11px] font-semibold underline underline-offset-2"
                        style={{ color: 'var(--lf-crimson)' }}
                    >
                        已收起 {hiddenBuiltin.length} 枚便签 · 点击恢复
                    </button>
                )}
            </footer>

            {/* 新建自定义便签弹窗（点击便签栏末位「＋」） */}
            {showAddCustomModal && (
                <AddCustomTabModal
                    existingTrackers={customTrackers}
                    onClose={() => setShowAddCustomModal(false)}
                    onCreateTracker={handleCreateCustomTab}
                    addToast={addToast}
                />
            )}

            {/* 生理期过去日期补记弹窗 */}
            {periodBackfillDay && (
                <div
                    className="absolute inset-0 z-[105] flex items-center justify-center p-5 animate-fade-in"
                    style={{ background: 'var(--lf-overlay)', backdropFilter: 'blur(4px)' }}
                    onClick={() => setPeriodBackfillDay(null)}
                >
                    <div onClick={e => e.stopPropagation()} className="lf-hero-note w-[285px] text-center space-y-3">
                        <span aria-hidden className="lf-washi-tape" />
                        <div>
                            <h3 className="text-sm font-bold" style={{ color: 'var(--lf-ink)' }}>{fmtCN(periodBackfillDay)}</h3>
                            <p className="text-xs mt-0.5" style={{ color: 'var(--lf-muted)' }}>当前记录 · {editingBoundaries.length ? editingBoundaries.map(r => r.kind === 'start' ? '开始' : '结束').join('、') : '未记录'}</p>
                        </div>
                        <label className="block text-xs">要更正的日期 <input type="date" max={today} value={periodBackfillDay}
                            onChange={e => { if (isRecordableLifeDate(e.target.value)) setPeriodBackfillDay(e.target.value); }} /></label>
                        <div className="space-y-2">
                            <button
                                type="button"
                                onClick={() => changePeriod(periodBackfillDay, 'start')}
                                className="w-full py-2 text-xs font-bold lf-btn-primary"
                            >
                                记为生理期开始
                            </button>
                            <button
                                type="button"
                                onClick={() => changePeriod(periodBackfillDay, 'end')}
                                className="w-full py-2 text-xs font-bold lf-btn-brass"
                            >
                                记为生理期结束
                            </button>
                            {editingBoundaries.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => changePeriod(periodBackfillDay, 'clear')}
                                    className="w-full py-2 text-xs font-bold lf-btn-brass"
                                >
                                    清除当日记录
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => setPeriodBackfillDay(null)}
                                className="w-full py-1 text-xs"
                                style={{ color: 'var(--lf-faint)' }}
                            >
                                取消
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* 长按内置便签收起确认弹窗 */}
            {hideCandidate && (
                <div
                    className="absolute inset-0 z-[105] flex items-center justify-center p-5 animate-fade-in"
                    style={{ background: 'var(--lf-overlay)', backdropFilter: 'blur(4px)' }}
                    onClick={() => setHideCandidate(null)}
                >
                    <div onClick={e => e.stopPropagation()} className="lf-hero-note w-[295px] text-center space-y-3">
                        <span aria-hidden className="lf-washi-tape" />
                        <div className="flex justify-center" style={{ color: 'var(--lf-crimson)' }}>
                            {MODULE_META[hideCandidate].icon('currentColor')}
                        </div>
                        <h3 className="text-[15px] font-bold" style={{ color: 'var(--lf-ink)' }}>
                            收起「{MODULE_META[hideCandidate].cn}」便签？
                        </h3>
                        <p className="text-xs leading-relaxed" style={{ color: 'var(--lf-muted)' }}>
                            收起后便签栏与日历不再展示该模块，也不会向任何角色注入或代记。随时可在底部恢复。
                        </p>
                        <div className="flex gap-2">
                            <button
                                type="button"
                                onClick={() => setHideCandidate(null)}
                                className="flex-1 py-2 text-xs font-bold lf-btn-brass"
                            >
                                先留着
                            </button>
                            <button
                                type="button"
                                onClick={() => confirmHide(hideCandidate)}
                                className="flex-1 py-2 text-xs font-bold lf-btn-primary"
                            >
                                确认收起
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* 恢复已收起便签弹窗 */}
            {showRestore && (
                <div
                    className="absolute inset-0 z-[105] flex items-center justify-center p-5 animate-fade-in"
                    style={{ background: 'var(--lf-overlay)', backdropFilter: 'blur(4px)' }}
                    onClick={() => setShowRestore(false)}
                >
                    <div onClick={e => e.stopPropagation()} className="lf-hero-note w-[295px] space-y-3">
                        <span aria-hidden className="lf-washi-tape" />
                        <h3 className="text-sm font-bold text-center" style={{ color: 'var(--lf-ink)' }}>
                            已收起的便签模块
                        </h3>
                        <div className="space-y-2">
                            {hiddenBuiltin.map(m => (
                                <div
                                    key={m}
                                    className="flex items-center justify-between px-3 py-2 rounded-xl"
                                    style={{ background: 'var(--lf-card-alt)', border: '1px solid var(--lf-rule)' }}
                                >
                                    <span className="flex items-center gap-2 text-xs font-bold" style={{ color: 'var(--lf-ink)' }}>
                                        {MODULE_META[m]?.icon('var(--lf-crimson)')}
                                        <span>{MODULE_META[m]?.cn || m}</span>
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => restoreModule(m)}
                                        className="text-[11px] px-3 py-1 font-bold lf-btn-primary"
                                    >
                                        恢复
                                    </button>
                                </div>
                            ))}
                            {hiddenBuiltin.length === 0 && (
                                <p className="text-xs text-center py-2" style={{ color: 'var(--lf-muted)' }}>暂无已收起的便签</p>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => setShowRestore(false)}
                            className="w-full py-2 text-xs font-bold lf-btn-brass"
                        >
                            关闭
                        </button>
                    </div>
                </div>
            )}

            {/* 点击「＋ 记待办」弹出的新建待办手贴弹窗 */}
            {showQuickTodoModal && (
                <div
                    className="fixed inset-0 z-[108] flex items-center justify-center p-5 animate-fade-in"
                    style={{ background: 'var(--lf-overlay)', backdropFilter: 'blur(4px)' }}
                    onClick={() => setShowQuickTodoModal(false)}
                >
                    <div
                        role="dialog"
                        aria-modal="true"
                        aria-label="新建待办事项"
                        onClick={e => e.stopPropagation()}
                        className="lf-hero-note w-full max-w-[332px] space-y-3"
                    >
                        <span aria-hidden className="lf-washi-tape" />
                        <div className="flex items-center justify-between">
                            <span className="text-[14px] font-bold flex items-center gap-1.5" style={{ color: 'var(--lf-ink)' }}>
                                <FourPointStar size={8} color="var(--lf-brass)" />
                                <span>新建待办要事</span>
                            </span>
                            <button
                                type="button"
                                aria-label="关闭新建待办弹窗"
                                onClick={() => setShowQuickTodoModal(false)}
                                className="text-xs px-1.5 py-0.5 rounded-full hover:bg-black/5"
                                style={{ color: 'var(--lf-muted)' }}
                            >
                                ✕
                            </button>
                        </div>

                        <div className="space-y-2.5">
                            <input
                                autoFocus
                                value={quickTodoText}
                                onChange={e => setQuickTodoText(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') void handleQuickAddTodo(); }}
                                placeholder="写下一件想完成的小事…"
                                className="lf-ruled-input w-full !text-[13px] font-semibold"
                            />
                            <div className="grid grid-cols-2 gap-2 text-xs">
                                <label className="block">
                                    <span className="block text-[10px] mb-1" style={{ color: 'var(--lf-muted)' }}>开始日期</span>
                                    <input
                                        type="date"
                                        value={quickTodoStart}
                                        onChange={e => {
                                            const v = e.target.value;
                                            setQuickTodoStart(v);
                                            if (quickTodoEnd && v > quickTodoEnd) setQuickTodoEnd(v);
                                        }}
                                        className="lf-ruled-input w-full !text-xs"
                                    />
                                </label>
                                <label className="block">
                                    <span className="block text-[10px] mb-1" style={{ color: 'var(--lf-muted)' }}>截止日期</span>
                                    <input
                                        type="date"
                                        value={quickTodoEnd}
                                        onChange={e => setQuickTodoEnd(e.target.value)}
                                        className="lf-ruled-input w-full !text-xs"
                                    />
                                </label>
                            </div>
                            <label className="block text-xs">
                                <span className="block text-[10px] mb-1" style={{ color: 'var(--lf-muted)' }}>具体时段（选填）</span>
                                <input
                                    value={quickTodoSlot}
                                    onChange={e => setQuickTodoSlot(e.target.value)}
                                    onKeyDown={e => { if (e.key === 'Enter') void handleQuickAddTodo(); }}
                                    placeholder="如 14:30、午饭后、睡前"
                                    className="lf-ruled-input w-full !text-xs"
                                />
                            </label>
                        </div>

                        <div className="flex gap-2 pt-1">
                            <button
                                type="button"
                                onClick={() => setShowQuickTodoModal(false)}
                                className="flex-1 py-2 text-xs font-bold lf-btn-brass"
                            >
                                取消
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleQuickAddTodo()}
                                className="flex-1 py-2 text-xs font-bold lf-btn-primary"
                            >
                                添入待办
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* 手环截图识别弹窗 */}
            {showBandSheet && !futureDay && (
                <BandScreenshotImportSheet
                    defaultDate={recordDate}
                    apiConfig={apiConfig}
                    onClose={() => setShowBandSheet(false)}
                    onConfirmImport={handleConfirmBandImport}
                    addToast={addToast}
                />
            )}

            {confirmDialog}
        </div>
    );
};

export default LifeRecordPanel;
