import { withReplyCancellation, type ReplyRun } from './chatReplyCancellation';

import { todoCoversDate } from './timeContract';
import { DB } from './db';
import { CharacterProfile, LifeRecord, LifeRecordModule, LifeRecordSettings, Message } from '../types';
import { addLocalDays, getLocalDateKey } from './localDate';

/**
 * 生活记录（档案 App：待办 / 锻炼 / 生理期 / 自定义便签）
 *
 * 三条链路都收在这个文件里：
 *  1. 注入（读路径）：buildLifeRecordInjection —— 按角色开关把今日摘要 + 潜意识约束 +
 *     [[LIFE:...]] 指令说明 + 否决反馈拼成 system prompt section（chatPrompts 调用）。
 *  2. 代记（写路径）：executeLifeDirectives —— 解析角色输出里的 [[LIFE:...]] 指令，
 *     去重后落库并插入可交互的 life_card 消息（chatParser 调用，本地 / 云端回复共用）。
 *  3. 裁决：resolveLifeRecordCard —— 用户点卡片「确认 / 否决」，否决时回滚
 *     并给代记角色挂一条一次性反馈（Chat.tsx 调用）。
 */

// ─── 开关 ───
// 总开关 opt-in（默认关）；小开关默认开、受总开关统辖（开了总开关不用再逐个点四下）。
export const isLifeRecordOn = (char: CharacterProfile): boolean => char.lifeRecordEnabled === true;

export const isLifeModuleOn = (char: CharacterProfile, module: LifeRecordModule): boolean => {
    if (!isLifeRecordOn(char)) return false;
    switch (module) {
        case 'todo': return char.lifeRecordTodoEnabled !== false;
        case 'exercise': return char.lifeRecordExerciseEnabled !== false;
        case 'period': return char.lifeRecordPeriodEnabled !== false;
        // 奶茶：跟随自己的小开关（默认开）；长按页签隐藏仍是全局优先级更高的拦截
        case 'milkTea': return char.lifeRecordMilkTeaEnabled !== false;
        case 'custom': return char.lifeRecordCustomEnabled !== false;
    }
};

/** 全局隐藏的模块集合（长按页签隐藏；优先级高于角色小开关，注入与代记一律跳过） */
export const getHiddenLifeModules = (settings: LifeRecordSettings | null | undefined): Set<LifeRecordModule> =>
    new Set(settings?.hiddenModules || []);

// ─── 日期工具（与 BankApp 同口径：toISOString 取日期段） ───
export const lifeToday = (): string => getLocalDateKey();

const parseDate = (s: string): number => new Date(`${s}T00:00:00Z`).getTime();
const DAY_MS = 24 * 60 * 60 * 1000;
/** b - a 的整天数（a、b 均为 YYYY-MM-DD） */
const diffDays = (a: string, b: string): number => Math.round((parseDate(b) - parseDate(a)) / DAY_MS);
const addDays = (s: string, n: number): string => addLocalDays(s, n);
/** 面板日历等 UI 侧复用的日期工具 */
export const lifeDiffDays = diffDays;
export const lifeAddDays = addDays;
const fmtCN = (s: string): string => {
    const [, m, d] = s.split('-');
    return `${parseInt(m, 10)}月${parseInt(d, 10)}日`;
};

/** 有效记录 = 未被用户否决的记录（active / confirmed 都算数） */
const effective = (records: LifeRecord[]): LifeRecord[] => records.filter(r => r.reviewStatus !== 'rejected');

// ─── 生理期状态机 ───
export const DEFAULT_CYCLE_LENGTH = 28;
export const DEFAULT_PERIOD_LENGTH = 5;
/** 只有 start 没有 end 时，超过这个天数就不再视为"仍在经期"（忘记记结束的兜底） */
const PERIOD_AUTO_CLOSE_DAYS = 10;

export interface PeriodStatus {
    inPeriod: boolean;
    /** 经期第几天（1-based，仅 inPeriod 时有意义） */
    dayN?: number;
    lastStart?: string;
    lastEnd?: string;
    /** 预测的下次经期开始日（有历史 start 才有） */
    nextPredicted?: string;
    /** 距预测日还有几天（可为负 = 已推迟） */
    daysUntilNext?: number;
    /**
     * 排卵期预测（标准日历法：排卵日 ≈ 下次经期开始日 − 14 天；
     * 排卵期窗口 = 排卵日前 5 天 ~ 排卵日后 1 天）。
     * 仅作为身体周期信息呈现（状态感知用），措辞不做任何生育导向；估算仅供参考。
     */
    ovulationDate?: string;
    ovulationStart?: string;
    ovulationEnd?: string;
}

export const computePeriodStatus = (
    records: LifeRecord[],
    settings: LifeRecordSettings | null,
    today: string = lifeToday(),
): PeriodStatus => {
    const cycle = settings?.cycleLength || DEFAULT_CYCLE_LENGTH;
    const evts = effective(records)
        .filter(r => r.module === 'period' && r.date <= today)
        .sort((a, b) => a.date === b.date ? a.timestamp - b.timestamp : (a.date < b.date ? -1 : 1));
    const lastStartRec = [...evts].reverse().find(r => r.kind === 'start');
    if (!lastStartRec) return { inPeriod: false };
    const lastStart = lastStartRec.date;
    const endAfter = [...evts].reverse().find(r => r.kind === 'end' && r.date >= lastStart
        && !(r.date === lastStart && r.timestamp < lastStartRec.timestamp));
    const sinceStart = diffDays(lastStart, today);
    const inPeriod = !endAfter && sinceStart >= 0 && sinceStart < PERIOD_AUTO_CLOSE_DAYS;
    const nextPredicted = addDays(lastStart, cycle);
    const ovulationDate = addDays(nextPredicted, -14);
    return {
        inPeriod,
        dayN: inPeriod ? sinceStart + 1 : undefined,
        lastStart,
        lastEnd: endAfter?.date,
        nextPredicted,
        daysUntilNext: diffDays(today, nextPredicted),
        ovulationDate,
        ovulationStart: addDays(ovulationDate, -5),
        ovulationEnd: addDays(ovulationDate, 1),
    };
};

/** 经期区间（供日历渲染）：start/end 事件配对；未闭合的区间以"今天或自动收口日"为界 */
export interface PeriodInterval { start: string; end: string; open?: boolean }

export const getPeriodIntervals = (records: LifeRecord[], today: string = lifeToday()): PeriodInterval[] => {
    const evts = effective(records)
        .filter(r => r.module === 'period' && r.date <= today)
        .sort((a, b) => a.date === b.date ? a.timestamp - b.timestamp : (a.date < b.date ? -1 : 1));
    const intervals: PeriodInterval[] = [];
    const minDate = (a: string, b: string) => (a < b ? a : b);
    const maxDate = (a: string, b: string) => (a > b ? a : b);
    let open: string | null = null;
    for (const e of evts) {
        if (e.kind === 'start') {
            if (open) {
                // 上一段没记结束就又开始了：上一段收口在「自动收口日」和「新开始前一天」的较早者
                const cap = minDate(addDays(open, PERIOD_AUTO_CLOSE_DAYS - 1), addDays(e.date, -1));
                intervals.push({ start: open, end: maxDate(open, cap) });
            }
            open = e.date;
        } else if (e.kind === 'end' && open) {
            intervals.push({ start: open, end: maxDate(open, e.date) });
            open = null;
        }
    }
    if (open) {
        const cap = addDays(open, PERIOD_AUTO_CLOSE_DAYS - 1);
        intervals.push({ start: open, end: today < cap ? today : cap, open: true });
    }
    return intervals;
};

// ─── 摘要文案（卡片 & 注入共用） ───
export const summarizeLifeRecord = (module: LifeRecordModule, kind: string, payload: Record<string, any>): string => {
    switch (module) {
        case 'todo': return '个人待办';
        case 'period': return kind === 'start' ? '生理期开始' : '生理期结束';
        case 'milkTea': return '奶茶 · 1 杯';
        case 'exercise': {
            if (kind === 'band_summary') {
                const parts = [
                    payload.steps ? `${payload.steps}步` : '',
                    payload.activeKcal ? `${payload.activeKcal}kcal` : '',
                    payload.duration ? `${payload.duration}` : '',
                ].filter(Boolean).join(' · ');
                return `手环活动 · ${parts || payload.activity || '今日活动'}`;
            }
            const mins = exerciseMinutesOf({ payload } as LifeRecord);
            const act = payload.activity || '运动';
            return mins > 0 ? `锻炼 · ${act} ${mins}分钟` : `锻炼 · ${act}`;
        }
        case 'custom':
            return `${payload.name || '日常记录'} · ${payload.value ?? '已打卡'}${payload.unit || ''}`;
    }
};

export const LIFE_MODULE_LABELS: Record<LifeRecordModule, string> = {
    todo: '待办', exercise: '锻炼', period: '生理期', milkTea: '奶茶', custom: '自定义',
};

// ═══════════════════════════════════════════════════════════
// 1. 注入（读路径）
// ═══════════════════════════════════════════════════════════

/**
 * absolute = 只写「哪天发生了什么」，不写「今天 / 第 N 天 / 还有几天」。
 *
 * 主动消息的提示词是提前打包好上云的，到点才渲染——中间隔了几小时甚至几天。相对说法
 * 在打包那一刻算出来就冻住了，角色到点会照着念（用户五天没聊天，五天的主动消息都在说
 * 「你现在生理期第二天」）。绝对日期永不过期，离现在多久由角色对着当前时间自己判断。
 */
const buildPeriodSummary = (
    records: LifeRecord[], settings: LifeRecordSettings | null, today: string, absolute = false,
): string => {
    const st = computePeriodStatus(records, settings, today);
    if (!st.lastStart) return '- 生理期：暂无记录。';
    if (st.inPeriod) {
        return absolute
            ? `- 生理期：本轮于 ${fmtCN(st.lastStart)} 开始，尚未记录结束。`
            : `- 生理期：**第 ${st.dayN} 天**（${fmtCN(st.lastStart)}开始）。`;
    }
    let s = `- 生理期：当前不在经期（上次 ${fmtCN(st.lastStart)}${st.lastEnd ? ` ~ ${fmtCN(st.lastEnd)}` : ''}）`;
    if (st.nextPredicted && st.daysUntilNext !== undefined) {
        if (absolute) s += `；按周期预测下次约在 ${fmtCN(st.nextPredicted)}`;
        else s += st.daysUntilNext >= 0
            ? `；预测下次约在 ${fmtCN(st.nextPredicted)}（还有约 ${st.daysUntilNext} 天）`
            : `；按周期预测已推迟约 ${-st.daysUntilNext} 天`;
        // 排卵期只在预测窗口还有意义时给（日历法估算，注明仅供参考）
        if (st.ovulationDate && st.ovulationEnd && st.ovulationEnd >= today) {
            s += `；估算排卵期约 ${fmtCN(st.ovulationStart!)}~${fmtCN(st.ovulationEnd)}（这只是 TA 身体周期的背景信息，通常伴随激素波动，可能影响状态与情绪）`;
        }
        s += '。以上为日历法估算，仅供参考。';
    } else s += '。';
    return s;
};

/** 按日期倒序分组取最近几天，用于 absolute 模式下的「最近 X」列表。 */
const groupRecentByDate = <T>(
    items: T[], dateOf: (item: T) => string, today: string, days: number,
): Array<{ date: string; items: T[] }> => {
    const byDate = new Map<string, T[]>();
    for (const item of items) {
        const d = dateOf(item);
        if (!d || d > today) continue;   // 未来日期不算「最近发生过」
        const arr = byDate.get(d) ?? [];
        arr.push(item);
        byDate.set(d, arr);
    }
    return [...byDate.keys()].sort().reverse().slice(0, days)
        .map(date => ({ date, items: byDate.get(date)! }));
};

/** 本周（周一起算）的起始日 */
export const weekStartOf = (today: string): string => {
    const d = new Date(`${today}T00:00:00Z`);
    const dow = d.getUTCDay(); // 0=周日
    return addDays(today, -((dow + 6) % 7));
};

// ─── 月份工具（月份键 = YYYY-MM） ───
export const monthKeyOf = (date: string): string => (date || '').slice(0, 7);

/** 月份键前后平移，用于「上个月小结」与月历翻页 */
export const shiftMonthKey = (monthKey: string, delta: number): string => {
    const [y, m] = monthKey.split('-').map(n => parseInt(n, 10));
    const d = new Date(Date.UTC(y, m - 1 + delta, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

/** 「2026年11月」，给月历标题与总结卡共用 */
export const monthLabelCN = (monthKey: string): string =>
    `${parseInt(monthKey.slice(0, 4), 10)}年${parseInt(monthKey.slice(5, 7), 10)}月`;

/**
 * 把「30分钟 / 半小时 / 1.5小时 / 1h30m / 45min / 30」都折算成分钟数。
 * 打卡面板存的是数字（durationMin），但角色代记和历史数据里是自由文本，
 * 月总结要按分钟求和，所以这里统一兜底一次。
 */
export const parseExerciseMinutes = (raw: unknown): number => {
    if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
    const text = String(raw ?? '').trim();
    if (!text) return 0;
    const hour = text.match(/(\d+(?:\.\d+)?)\s*(?:小时|钟头|h(?:ours?)?)/i);
    const min = text.match(/(\d+(?:\.\d+)?)\s*(?:分钟|分|min(?:utes?)?|m\b)/i);
    if (hour || min) {
        const total = (hour ? parseFloat(hour[1]) * 60 : 0) + (min ? parseFloat(min[1]) : 0);
        return Math.round(total);
    }
    if (/半\s*(?:小时|钟头)/.test(text)) return 30;
    const plain = text.match(/\d+(?:\.\d+)?/);
    return plain ? Math.round(parseFloat(plain[0])) : 0;
};

/** 某条锻炼记录的分钟数：优先数字字段，否则从旧文本解析 */
export const exerciseMinutesOf = (rec: { payload?: Record<string, any> }): number => {
    const p = rec.payload || {};
    const direct = Number(p.durationMin);
    if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
    return parseExerciseMinutes(p.duration);
};

/** 一条锻炼记录的展示文案：有项目写项目，只填时长就只写时长 */
export const exerciseRecordLabel = (rec: { payload?: Record<string, any> }): string => {
    const act = String(rec.payload?.activity || '').trim();
    const mins = exerciseMinutesOf(rec);
    if (act && mins > 0) return `${act} · ${mins}分钟`;
    if (act) return act;
    return mins > 0 ? `${mins}分钟` : '锻炼';
};

/**
 * 某月的一句话总结（历史月份页面 + 注入给角色的「上个月小结」共用）。
 * 纯本地相加与拼接，不调用任何 API。
 */
export interface MonthSummaryFlags {
    milkTea?: boolean;
    exercise?: boolean;
    period?: boolean;
}

export const buildMonthSummary = (
    records: LifeRecord[],
    monthKey: string,
    today: string = lifeToday(),
    flags: MonthSummaryFlags = {},
): string => {
    const { milkTea = true, exercise = true, period = true } = flags;
    const inMonth = effective(records).filter(r => (r.date || '').startsWith(monthKey));
    const parts: string[] = [];
    if (milkTea) parts.push(`共喝奶茶${inMonth.filter(r => r.module === 'milkTea').length}杯`);
    if (exercise) {
        const mins = inMonth.reduce((sum, r) => sum + (r.module === 'exercise' ? exerciseMinutesOf(r) : 0), 0);
        parts.push(`锻炼${mins}分钟`);
    }
    if (period) {
        // 跨月的经期区间只要和目标月有交集就算进来（7/30~8/3 在 8 月总结里也要出现）
        const segs = getPeriodIntervals(records, today)
            .filter(s => s.start.slice(0, 7) <= monthKey && monthKey <= s.end.slice(0, 7));
        parts.push(segs.length > 0
            ? `生理期${segs.map(s => `${fmtCN(s.start)}到${fmtCN(s.end)}`).join('、')}`
            : '本月无生理期');
    }
    return `${parseInt(monthKey.slice(5, 7), 10)}月${parts.join('，')}。`;
};

/** 该月是否有任何可总结的记录（没有就不往提示词里塞「0 杯 0 分钟」） */
export const monthHasSummaryData = (records: LifeRecord[], monthKey: string): boolean =>
    records.some(r => r.reviewStatus !== 'rejected' && (r.date || '').startsWith(monthKey)
        && (r.module === 'milkTea' || r.module === 'exercise' || r.module === 'period'));

/**
 * 某年的一句话总结（月总结页底部的「年度总结」入口用；纯本地计算，不调 API）。
 * 经期按「与该年有交集的区间」计数，天数也只算落在该年内的部分——
 * 12/30~1/3 这样的跨年经期，两年各自只记属于自己的那几天。
 */
export const buildYearSummary = (records: LifeRecord[], year: string, today: string = lifeToday()): string => {
    const inYear = effective(records).filter(r => (r.date || '').startsWith(year));
    const cups = inYear.filter(r => r.module === 'milkTea').length;
    const mins = inYear.reduce((sum, r) => sum + (r.module === 'exercise' ? exerciseMinutesOf(r) : 0), 0);
    const yearStart = `${year}-01-01`;
    const yearEnd = `${year}-12-31`;
    const segs = getPeriodIntervals(records, today)
        .map(s => ({ start: s.start < yearStart ? yearStart : s.start, end: s.end > yearEnd ? yearEnd : s.end }))
        .filter(s => s.start <= s.end && s.start.slice(0, 4) === year);
    const days = segs.reduce((sum, s) => sum + diffDays(s.start, s.end) + 1, 0);
    const prefix = year === today.slice(0, 4) ? `${year}年截至目前` : `${year}年`;
    return `${prefix}共喝奶茶${cups}杯，锻炼${mins}分钟，生理期${segs.length}次（共${days}天）。`;
};

/**
 * 某年 12 个月的奶茶杯数（下标 0 是 1 月）。口径和年度总结一致：只算生效记录，
 * 被否决的不算；日期写错的月份跳过，不会把记录塞到别的月份。
 */
export const buildYearMilkTeaMonths = (records: LifeRecord[], year: string): number[] => {
    const months = Array.from({ length: 12 }, () => 0);
    for (const record of effective(records)) {
        if (record.module !== 'milkTea' || !(record.date || '').startsWith(year)) continue;
        const month = parseInt(record.date.slice(5, 7), 10);
        if (month >= 1 && month <= 12) months[month - 1] += 1;
    }
    return months;
};

/** absolute 见 buildPeriodSummary 的说明：列最近几次锻炼的日期，不写「今日 / 本周」。 */
const buildExerciseSummary = (
    records: LifeRecord[], settings: LifeRecordSettings | null, today: string, absolute = false,
): string => {
    const allEx = effective(records).filter(r => r.module === 'exercise');
    const ex = allEx.filter(r => r.kind !== 'band_summary');
    const band = allEx.filter(r => r.kind === 'band_summary');
    const goalNum = settings?.exerciseWeeklyGoal;
    const planNote = (settings?.exercisePlanNote || '').trim();
    if (absolute) {
        const recent = groupRecentByDate(ex, r => r.date, today, 5);
        const detail = recent
            .map(g => `${fmtCN(g.date)} ${g.items.map(r => exerciseRecordLabel(r)).join('、')}`)
            .join('；');
        let s = recent.length > 0 ? `- 最近锻炼：${detail}` : '- 最近锻炼：近期没有记录';
        if (goalNum) s += `（周目标 ${goalNum} 次）`;
        s += '。';
        const recentBand = groupRecentByDate(band, r => r.date, today, 2);
        if (recentBand.length > 0) {
            const bandStr = recentBand.map(g => {
                const last = g.items[g.items.length - 1]?.payload || {};
                return `${fmtCN(g.date)} ${[last.steps ? `${last.steps}步` : '', last.activeKcal ? `活动消耗${last.activeKcal}kcal` : ''].filter(Boolean).join('、')}`;
            }).filter(Boolean).join('；');
            if (bandStr) s += `手环记录：${bandStr}。`;
        }
        if (planNote) s += `TA 的每周锻炼规划：「${planNote}」。`;
        if (goalNum || planNote) {
            s += `这份计划 TA 希望你帮忙盯着执行：对着上面的日期和当前时间估一下进度，落后时按你的方式自然地督促、约练或鼓励（有温度地推一把，不是教练查岗）；跟上了就替 TA 高兴。`;
        }
        return s;
    }
    const todayEx = ex.filter(r => r.date === today);
    const todayBand = band.filter(r => r.date === today).pop();
    const ws = weekStartOf(today);
    const weekSessions = ex.filter(r => r.date >= ws && r.date <= today).length;
    const todayPart = todayEx.length > 0
        ? `今日已练：${todayEx.map(r => exerciseRecordLabel(r)).join('、')}`
        : '今日还没练';
    let s = `- 锻炼：${todayPart}；本周已练 ${weekSessions} 次`;
    const goal = settings?.exerciseWeeklyGoal;
    const plan = (settings?.exercisePlanNote || '').trim();
    if (goal || plan) {
        if (goal) s += `（周目标 ${goal} 次${weekSessions >= goal ? '，已达标' : `，还差 ${goal - weekSessions} 次`}）`;
        s += '。';
        if (plan) s += `TA 的每周锻炼规划：「${plan}」。`;
        s += `这份计划 TA 希望你帮忙盯着执行：进度落后时按你的方式自然地督促、约练或鼓励（有温度地推一把，不是教练查岗）；达标了就替 TA 高兴。`;
    } else {
        s += '。';
    }
    if (todayBand?.payload) {
        const bp = [
            todayBand.payload.steps ? `${todayBand.payload.steps} 步` : '',
            todayBand.payload.activeKcal ? `活动消耗 ${todayBand.payload.activeKcal} kcal` : '',
        ].filter(Boolean).join('、');
        if (bp) s += `今日手环数据：${bp}。`;
    }
    return s;
};

const buildCustomSummary = (
    records: LifeRecord[], settings: LifeRecordSettings | null, today: string, absolute = false,
): string | null => {
    const sharedTrackers = (settings?.customTrackers || []).filter(t => t.injectToChar === true);
    if (sharedTrackers.length === 0) return null;
    const sharedIds = new Set(sharedTrackers.map(t => t.id));
    // Legacy rows only have a name. An ambiguous name must never expose a private tracker.
    const allTrackers = settings?.customTrackers || [];
    const sharedNames = new Set(sharedTrackers.filter(t => allTrackers.filter(other => other.name === t.name).length === 1).map(t => t.name));
    const items = effective(records).filter(
        r => r.module === 'custom' && (r.payload?.trackerId ? sharedIds.has(r.payload.trackerId) : sharedNames.has(r.payload?.name)),
    );
    if (absolute) {
        const recent = groupRecentByDate(items, r => r.date, today, 3);
        if (recent.length === 0) return null;
        return `- 自定义日常记录：${recent.map(g => `${fmtCN(g.date)} ${g.items.map(r => `${r.payload.name}:${r.payload.value ?? '已打卡'}${r.payload.unit || ''}`).join('、')}`).join('；')}。`;
    }
    const todayHits = items.filter(r => r.date === today);
    if (todayHits.length === 0) return null;
    return `- 今日自定义记录：${todayHits.map(r => `${r.payload.name}（${r.payload.value ?? '已打卡'}${r.payload.unit || ''}）`).join('、')}。`;
};

/** 奶茶：当月杯数 + 今天是否已打卡（一天最多一杯，所以就是 0/1） */
const buildMilkTeaSummary = (records: LifeRecord[], today: string): string => {
    const mk = monthKeyOf(today);
    const cups = effective(records).filter(r => r.module === 'milkTea' && (r.date || '').startsWith(mk)).length;
    const todayCup = effective(records).some(r => r.module === 'milkTea' && r.date === today);
    return `- 奶茶：本月已喝 ${cups} 杯${todayCup ? '（今天这杯已打卡）' : '（今天还没打卡）'}。`;
};

/** 医疗 / 生理期话题的分寸引导（生理期开启时注入） */
const MEDICAL_TONE_GUIDE = `**关于健康话题的分寸**：
- 你对生理期 / 健康话题的了解程度和表达方式，以你自己的人设为准——懂得多的可以直接说，懂得少的可以现查现学（搜一下、问 AI、问学医的朋友）再回来说，知识程度不设上限，只要你的人设解释得通。
- **核心原则：你的反应强度必须如实匹配你对严重程度的真实判断——既不夸大也不淡化。你是对方重要的判断依据之一，这个责任不能规避。**
  - 小事（熬夜、累了、常见的小难受）：就当小事。可以吐槽两句、顺口关心一下，但别反复念叨、别说教式催早睡。
  - 常见情况：按常见情况如实对待，不渲染成急症、不吓人——除非你真的判断它不寻常。
  - 你判断真的不对劲：不许打马虎眼糊弄过去。镇定地、包容地、用符合你人设的口吻明确提醒对方重视或就医。语气可以有人设，判断不能有水分。
- 若你本身是 AI / 机器人设定，无需装作不懂，按你的设定自然发挥。`;

/**
 * 构建「生活记录」system prompt section。
 * 总开关关闭返回 ''（连指令说明都不给角色看）。
 * 会顺带取走该角色名下的否决反馈（注入一次后清除 pendingFeedback）。
 */
export const buildLifeRecordInjection = async (
    char: CharacterProfile,
    userName: string,
    // forFirePack = 这份注入是给主动消息打包的（模板提前打好、到点才渲染）。摘要数据照给，
    // 但两块跟「用户此刻在说话」绑定的内容要拿掉：
    //  - 代记工具说明：后台没有用户新说的话，那时候输出的指令只会把旧事再记一遍；
    //  - 否决反馈：这段是注入即消费的（读完就把 pendingFeedback 清掉）。打包时读一次，
    //    用户下次真正聊天时就看不到了——那句「我理解错了」永远没人说出口。
    opts: { forFirePack: boolean },
): Promise<string> => {
    const forFirePack = opts.forFirePack;
    if (!isLifeRecordOn(char)) return '';
    const today = lifeToday();

    // 全局隐藏优先级高于角色小开关：隐藏的模块数据、指令说明、医疗引导一律不注入
    const settings = await DB.getLifeRecordSettings().catch(() => undefined);
    if (settings === undefined) return '';
    const hidden = getHiddenLifeModules(settings);
    const moduleActive = (m: LifeRecordModule) => isLifeModuleOn(char, m) && !hidden.has(m);
    const ALL_MODULES: LifeRecordModule[] = ['todo', 'exercise', 'period', 'milkTea', 'custom'];
    const NON_TODO_MODULES = ['exercise', 'period', 'milkTea', 'custom'] as const;
    if (!ALL_MODULES.some(moduleActive)) return '';

    const [records, tasks] = await Promise.all([
        NON_TODO_MODULES.some(moduleActive) ? DB.getAllLifeRecords().catch(() => [] as LifeRecord[]) : [],
        moduleActive('todo') ? DB.getAllTasks().catch(() => []) : [],
    ]);

    let s = `\n### ${userName} 的生活记录（潜意识背景）\n`;
    s += `以下是 ${userName} 的近期生活状态。这些信息沉淀在你的潜意识里，是你理解 TA 的身体、情绪与状态的背景依据——**不要主动点破、不要逐条复述、不要表现得像在看报表**。只在自然的时机让关心自然流露。\n\n`;

    // fire_pack 里一律写绝对日期：这份摘要是打包那一刻存下来的，到点渲染时可能已经隔了
    // 几小时甚至几天，「第 N 天」那种说法会被角色照着念成过时的事实。
    const dataLines: string[] = [];
    const todos = tasks.filter(t=>todoCoversDate(t,today)).map(t=>{
        const end = t.deadline?.slice(0,10) || t.startDate;
        const range = t.startDate && t.startDate !== end ? '（预计 ' + t.startDate.slice(5).replace('-','/') + '–' + end?.slice(5).replace('-','/') + '）' : '';
        return (t.timeSlot ? t.timeSlot + ' ' : '') + t.title + range;
    });
    if (todos.length) dataLines.push((forFirePack ? today + ' 用户待办：' : '今日用户待办：') + todos.join('；'));
    else if (!NON_TODO_MODULES.some(moduleActive)) return '';
    if (moduleActive('period')) dataLines.push(buildPeriodSummary(records, settings, today, forFirePack));
    if (moduleActive('exercise')) dataLines.push(buildExerciseSummary(records, settings, today, forFirePack));
    if (moduleActive('milkTea')) dataLines.push(buildMilkTeaSummary(records, today));
    // 上个月一句话小结：奶茶 / 锻炼 / 生理期各自按可见开关裁剪，隐藏的模块连数字都不出现；
    // 整月没有任何相关记录时不塞「0 杯 0 分钟」这种废话。
    const prevMonth = shiftMonthKey(monthKeyOf(today), -1);
    const prevFlags = {
        milkTea: moduleActive('milkTea'),
        exercise: moduleActive('exercise'),
        period: moduleActive('period'),
    };
    if (Object.values(prevFlags).some(Boolean) && monthHasSummaryData(records, prevMonth)) {
        dataLines.push(`- 上月小结（${monthLabelCN(prevMonth)}）：${buildMonthSummary(records, prevMonth, today, prevFlags)}`);
    }
    if (moduleActive('custom')) {
        const customLine = buildCustomSummary(records, settings, today, forFirePack);
        if (customLine) dataLines.push(customLine);
    }
    if (dataLines.length === 0) return '';
    s += `${dataLines.join('\n')}\n`;
    if (forFirePack) {
        s += `\n（以上记录截至 ${fmtCN(today)}。请对照当前时间自行判断这些事离现在有多久，不要默认它们就发生在今天。）\n`;
    }
    s += '\n';

    if (moduleActive('period')) {
        s += `${MEDICAL_TONE_GUIDE}\n\n`;
    }

    // 代记指令说明（按小开关裁剪；关掉的模块连用法都不教）
    const tools: string[] = [];
    if (moduleActive('period')) {
        tools.push(`- TA 明确说生理期来了 → \`[[LIFE:PERIOD_START]]\`；明确说结束了 → \`[[LIFE:PERIOD_END]]\``);
    }
    if (moduleActive('exercise')) tools.push(`- TA 明确说做了什么运动 → \`[[LIFE:EXERCISE|运动项目|时长分钟]]\`（项目可以省略，例如 \`[[LIFE:EXERCISE||30]]\` 表示只记 30 分钟；时长尽量写成分钟数）`);
    if (tools.length > 0 && !forFirePack) {
        s += `**代记工具**：只有当 ${userName} 在对话中**明确说出**以下事实时，才单独起一行输出对应指令、帮 TA 顺手记一笔（一次一条）：\n${tools.join('\n')}\n`;
        s += `TA 只是暗示、开玩笑、或在说过去 / 别人的事时，一律不要记录。记录成功后系统会插入一张卡片，TA 可以确认或否决；被否决说明你理解错了。平时不要把这些指令挂在嘴边，也不要替 TA 补记你只是猜测的事。\n`;
        s += `**一件事只记一次**：上面摘要里已经出现的状态（如「生理期第 N 天」「今日已练」）都说明这件事**已经记过了**——不要再输出指令重复记，也不要因为翻到 TA 之前提过这件事就补记。聊天记录里出现过的 [生活记录：…] 卡片就是你之前记的。只有 TA 明确说**又**发生了新的一次（比如「晚上又跑了一次」），才再记一条。\n`;
    }

    // 否决反馈（一次性）：上次代记被用户否决 → 告诉角色它弄错了，注入后即清除
    const pendingFb = forFirePack
        ? []
        : records.filter(r => moduleActive(r.module) && r.recordedBy === char.id && r.reviewStatus === 'rejected' && r.pendingFeedback);
    if (pendingFb.length > 0) {
        s += `\n**【记录反馈】**你之前帮 ${userName} 记的这些被 TA **否决**了——你理解错了，这些事并没有发生（记录已撤销）：\n`;
        pendingFb.forEach(r => { s += `- ${summarizeLifeRecord(r.module, r.kind, r.payload)}（${fmtCN(r.date)}）\n`; });
        s += `修正你的认知，接下来视语境自然地认个错或带过即可，不要长篇道歉。\n`;
        // 注入即消费：失败也不重试（下轮还会再取到就重复念叨，宁可丢）
        pendingFb.forEach(r => { DB.saveLifeRecord({ ...r, pendingFeedback: false }).catch(() => {}); });
    }

    return s;
};

// ═══════════════════════════════════════════════════════════
// 2. 代记（写路径）：解析并执行 [[LIFE:...]] 指令
// ═══════════════════════════════════════════════════════════

const LIFE_TAG_RE = /\[\[LIFE:([A-Z_]+)((?:\|[^\]|]*)*)\]\]/;
const LIFE_TAG_GLOBAL_RE = /\[\[LIFE:[^\]]*\]\]/g;

interface LifeDirective {
    module: Exclude<LifeRecordModule, 'todo'>;
    kind: string;
    payload: Record<string, any>;
}

const parseLifeDirective = (verb: string, args: string[]): LifeDirective | null => {
    switch (verb) {
        case 'PERIOD_START': return { module: 'period', kind: 'start', payload: {} };
        case 'PERIOD_END': return { module: 'period', kind: 'end', payload: {} };
        case 'EXERCISE': {
            const a0 = (args[0] || '').trim();
            const a1 = (args[1] || '').trim();
            // 项目可省略：只有一段且整段就是时长写法（30 / 30分钟 / 半小时 / 1h）时，
            // 把它当时长，活动留空，月总结照样能按分钟累加。
            const durationOnly = !a1 && /^\s*(\d+(?:\.\d+)?\s*(分钟|分|min(?:utes?)?|小时|钟头|h(?:ours?)?|m)?|半\s*(小时|钟头))\s*$/i.test(a0);
            const activity = durationOnly ? '' : a0;
            const durationText = durationOnly ? a0 : a1;
            const durationMin = parseExerciseMinutes(durationText);
            if (!activity && durationMin <= 0) return null;
            return {
                module: 'exercise', kind: 'session',
                payload: {
                    ...(activity ? { activity } : {}),
                    ...(durationMin > 0 ? { durationMin, duration: durationText } : {}),
                },
            };
        }
        case 'CUSTOM': {
            const name = (args[0] || '').trim();
            const value = (args[1] || '已完成').trim();
            return name ? { module: 'custom', kind: 'choice', payload: { name, value } } : null;
        }
        // 已下线模块（MEAL/WATER/SLEEP/MED/EXPENSE/INCOME 等）的残留指令：静默丢弃。
        // 老对话历史里可能还留着这些标签，剥掉就好，不要落库也不要报错。
        default: return null;
    }
};

/** 去重结果：null = 无重复；否则给出"已由谁记过"的展示名 */
const findDuplicate = async (
    d: LifeDirective,
    records: LifeRecord[],
    today: string,
): Promise<{ byName: string } | null> => {
    const byName = (r: LifeRecord) => ({ byName: r.recordedBy === 'user' ? '你自己' : (r.recordedByName || '其他角色') });
    const eff = effective(records);
    switch (d.module) {
        case 'period': {
            // 同日同类兜底（先于状态机）：今天已经有同类事件就绝不再写一条。
            // 状态机有判不出重复的盲区——比如 start → 误记了同日 end → 模型下轮又发
            // start，此时 inPeriod=false、旧逻辑放行 → 真重复入库（用户实报）。
            const sameDay = eff.filter(r => r.module === 'period' && r.kind === d.kind && r.date === today).pop();
            if (sameDay) return byName(sameDay);
            const settings = await DB.getLifeRecordSettings().catch(() => null);
            const st = computePeriodStatus(records, settings, today);
            if (d.kind === 'start' && st.inPeriod) {
                const rec = eff.filter(r => r.module === 'period' && r.kind === 'start' && r.date === st.lastStart).pop();
                return rec ? byName(rec) : { byName: '已有记录' };
            }
            // 不在经期收到 END：也按"无需记录"处理（卡片提示，不写库、不算角色记错）
            if (d.kind === 'end' && !st.inPeriod) return { byName: '当前并不在经期中' };
            return null;
        }
        case 'exercise': {
            // 只按「同日 + 同活动」判重，不再要求时长逐字一致——模型下一轮把「30分钟」
            // 写成「半小时」或干脆省略是常态，旧判据一漏就真重复入库（用户实报）。
            // 项目留空的记录只有一条也算重复：同一天再报一次「只记了 N 分钟」多半是复读。
            const act = String(d.payload.activity || '').trim();
            const rec = eff.filter(r => r.module === 'exercise' && r.date === today
                && String(r.payload.activity || '').trim() === act).pop();
            return rec ? byName(rec) : null;
        }
        case 'custom': {
            const rec = eff.filter(r => r.module === 'custom' && r.date === today
                && r.payload.name === d.payload.name
                && String(r.payload.value ?? '') === String(d.payload.value ?? '')).pop();
            return rec ? byName(rec) : null;
        }
        default: return null;
    }
};

/**
 * 解析并执行角色输出里的 [[LIFE:...]] 指令（chatParser 调用）。
 * - 指令格式非法 → 只剥 tag，静默丢弃（模型手滑，没什么可交代的）。
 * - 生活记录已关 / 模块被隐藏 → 不写库，落一条系统提示说明这笔没记成（角色的话已经说出去了）。
 * - 重复 → 不写库，落一张"已有记录，无需重复"的成功态卡片（角色不算记错）。
 * - 成功 → 写库 + 落可交互 life_card。
 * 返回剥掉所有 LIFE tag 的文本。
 */
export const executeLifeDirectives = async (
    aiContent: string,
    char: CharacterProfile,
    addToast: (msg: string, type: 'info' | 'success' | 'error') => void,
    /** 这一轮消息该落的时间戳（离线补收时是原始发送时刻）；不传按写库当刻。 */
    messageTimestamp?: number,
    /** 这一轮消息统一继承的 metadata（主动消息 2.0 的标记，见 chatParser 的同名参数）。 */
    inheritMeta?: Record<string, any>,
    replyRun?: ReplyRun,
): Promise<string> => {
    /** 生活卡跟同一条消息的正文气泡共用一个时间戳，别一条消息两个时间。 */
    const replyStep = <T>(operation: () => Promise<T>) => withReplyCancellation(replyRun, operation);
    replyRun?.check();
    const stamp = messageTimestamp != null ? { timestamp: messageTimestamp } : {};
    /** 卡片自己的字段优先，inheritMeta 只补它没有的键。 */
    const withInherited = (meta: Record<string, any>) => (inheritMeta ? { ...inheritMeta, ...meta } : meta);
    let content = aiContent;
    if (!content.includes('[[LIFE:')) return content;

    const today = lifeToday();
    let executed = 0;
    const MAX_PER_MESSAGE = 4; // 防 LLM 发疯连打十几条
    // 全局隐藏的模块：即使角色开关全开也不记（用户长按隐藏 = 不想看到这类内容），但会留条提示
    const settings = await replyStep(async () => DB.getLifeRecordSettings().catch(() => undefined));
    if (settings === undefined) return content.replace(new RegExp(LIFE_TAG_RE.source, 'g'), '').trim();
    const hidden = getHiddenLifeModules(settings);

    /**
     * 想记但没记成（开关关了 / 模块被隐藏）时留一条系统提示。
     *
     * 主动消息是提前几小时打包的，打包时开着、送达前用户关掉是常态；角色那句「我帮你记下了」
     * 已经说满了，动作却静默蒸发，用户只会觉得这功能坏了。写不进去也不拦着后面的指令。
     */
    const noteSkipped = async (summary: string, reason: string) => {
        try {
            await replyStep(async () => (replyRun?.saveMessage ?? DB.saveMessage)({
                ...stamp,
                charId: char.id, role: 'system', type: 'text',
                content: `[系统: ${char.name}想帮你记「${summary}」，但${reason}，这次没记成]`,
                metadata: withInherited({ lifeRecordSkipped: true }),
            }));
        } catch (e) {
            replyRun?.check();
            console.warn('[LifeRecord] 记不成的提示也没落进去:', e);
        }
    };

    let m: RegExpMatchArray | null;
    while ((m = content.match(LIFE_TAG_RE)) !== null) {
        const [tag, verb, argStr] = m;
        content = content.replace(tag, '').trim();
        if (executed >= MAX_PER_MESSAGE) continue;

        const args = argStr ? argStr.split('|').slice(1).map(s => s.trim()) : [];
        const d = parseLifeDirective(verb, args);
        if (!d) continue;
        // 记不成的也计数：连打十几条时提示同样会刷屏
        executed++;

        const skipSummary = summarizeLifeRecord(d.module, d.kind, d.payload);
        if (!isLifeRecordOn(char)) {
            await replyStep(async () => noteSkipped(skipSummary, '生活记录功能已关闭'));
            continue;
        }
        if (!isLifeModuleOn(char, d.module) || hidden.has(d.module)) {
            await replyStep(async () => noteSkipped(skipSummary, `「${LIFE_MODULE_LABELS[d.module]}」已关闭`));
            continue;
        }

        if (d.module === 'custom') {
            const matches = settings?.customTrackers?.filter(t => t.name === d.payload.name) || [];
            if (matches.length !== 1 || !matches[0].injectToChar) continue;
            d.payload.trackerId = matches[0].id;
        }

        try {
            const records = await replyStep(async () => DB.getAllLifeRecords());
            const dup = await replyStep(async () => findDuplicate(d, records, today));
            const summary = summarizeLifeRecord(d.module, d.kind, d.payload);

            if (dup) {
                await replyStep(async () => (replyRun?.saveMessage ?? DB.saveMessage)({
                    ...stamp,
                    charId: char.id, role: 'assistant', type: 'life_card',
                    content: `[生活记录：${summary}（已有记录，未重复添加）]`,
                    metadata: withInherited({
                        module: d.module, kind: d.kind, summary, dateStr: today,
                        recordedByName: char.name, duplicate: true, duplicateBy: dup.byName,
                    }),
                }));
                addToast(`${char.name} 想记「${summary}」，已有记录`, 'info');
                continue;
            }

            const record: LifeRecord = {
                id: `life-${Date.now()}-${Math.floor(Math.random() * 1e4)}`,
                module: d.module, kind: d.kind, date: today, timestamp: Date.now(),
                payload: d.payload,
                recordedBy: char.id, recordedByName: char.name,
                reviewStatus: 'active',
            };
            await replyStep(async () => DB.saveLifeRecord(record));

            await replyStep(async () => (replyRun?.saveMessage ?? DB.saveMessage)({
                ...stamp,
                charId: char.id, role: 'assistant', type: 'life_card',
                content: `[生活记录：${summary}]`,
                metadata: withInherited({
                    recordId: record.id, module: d.module, kind: d.kind, summary,
                    dateStr: today, recordedByName: char.name, reviewStatus: 'active',
                }),
            }));
            addToast(`${char.name} 帮你记录了「${summary}」`, 'success');
        } catch (e) {
            replyRun?.check();
            console.error('[LifeRecord] directive failed:', verb, e);
        }
    }

    // 同类残留 tag 全清（包括格式没匹配上主正则的畸形 tag）
    return content.replace(LIFE_TAG_GLOBAL_RE, '').trim();
};

// ═══════════════════════════════════════════════════════════
// 3. 卡片裁决（Chat.tsx 调用）
// ═══════════════════════════════════════════════════════════

/**
 * 用户点卡片「确认 / 否决」。
 * 否决：记录标记 rejected（不再计入注入摘要）+ 欠角色一条一次性反馈。
 */
export const resolveLifeRecordCard = async (
    msg: Message,
    action: 'confirmed' | 'rejected',
): Promise<void> => {
    const recordId: string | undefined = msg.metadata?.recordId;
    if (recordId) {
        const record = await DB.getLifeRecordById(recordId);
        if (record && record.reviewStatus !== action) {
            await DB.saveLifeRecord({
                ...record,
                reviewStatus: action,
                pendingFeedback: action === 'rejected' ? true : record.pendingFeedback,
            });
        }
    }
    await DB.updateMessageMetadata(msg.id, (prev: any) => ({
        ...(prev || {}), reviewStatus: action, resolvedAt: Date.now(),
    }));
};
