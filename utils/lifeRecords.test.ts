/**
 * 生活记录：生理期状态机 + [[LIFE:...]] 代记指令执行 + 卡片裁决回滚。
 * IndexedDB 由 test-setup 的 fake-indexeddb 提供，走真实 DB 层。
 */
import { describe, it, expect, afterAll } from 'vitest';
import {
    buildLifeRecordInjection, buildMonthSummary, buildYearMilkTeaMonths, buildYearSummary, computePeriodStatus, executeLifeDirectives,
    getPeriodIntervals, lifeToday, monthLabelCN, parseExerciseMinutes, resolveLifeRecordCard, shiftMonthKey,
} from './lifeRecords';
import { DB } from './db';
import { CharacterProfile, LifeRecord, LifeRecordModule, Message } from '../types';

const noToast = () => {};

const mkPeriod = (kind: 'start' | 'end', date: string, extra?: Partial<LifeRecord>): LifeRecord => ({
    id: `t-${kind}-${date}-${Math.random()}`,
    module: 'period', kind, date,
    timestamp: new Date(`${date}T08:00:00Z`).getTime(),
    payload: {}, recordedBy: 'user', reviewStatus: 'confirmed', ...extra,
});

const mkChar = (overrides?: Partial<CharacterProfile>): CharacterProfile => ({
    id: `char-${Math.random().toString(36).slice(2, 8)}`,
    name: '江屿',
    lifeRecordEnabled: true,
    ...overrides,
} as unknown as CharacterProfile);

const mkRec = (module: LifeRecordModule, kind: string, date: string, payload: Record<string, any> = {}): LifeRecord => ({
    id: `t-${module}-${date}-${Math.random()}`,
    module, kind, date,
    timestamp: new Date(`${date}T09:00:00Z`).getTime(),
    payload, recordedBy: 'user', reviewStatus: 'confirmed',
});

describe('computePeriodStatus 生理期状态机', () => {
    it('只有 start：在经期中，天数 1-based', () => {
        const st = computePeriodStatus([mkPeriod('start', '2026-07-01')], null, '2026-07-03');
        expect(st.inPeriod).toBe(true);
        expect(st.dayN).toBe(3);
        expect(st.nextPredicted).toBe('2026-07-29'); // 默认 28 天周期
    });

    it('start + 之后的 end：不在经期', () => {
        const st = computePeriodStatus(
            [mkPeriod('start', '2026-07-01'), mkPeriod('end', '2026-07-05')],
            null, '2026-07-06',
        );
        expect(st.inPeriod).toBe(false);
        expect(st.lastEnd).toBe('2026-07-05');
    });

    it('被否决的 start 不算数', () => {
        const st = computePeriodStatus(
            [mkPeriod('start', '2026-07-01', { reviewStatus: 'rejected' })],
            null, '2026-07-03',
        );
        expect(st.inPeriod).toBe(false);
    });

    it('忘记记结束：超过兜底天数后自动视为已结束', () => {
        const st = computePeriodStatus([mkPeriod('start', '2026-06-01')], null, '2026-07-03');
        expect(st.inPeriod).toBe(false);
    });

    it('自定义周期长度影响预测', () => {
        const st = computePeriodStatus(
            [mkPeriod('start', '2026-07-01')],
            { id: 'main', cycleLength: 30 }, '2026-07-02',
        );
        expect(st.nextPredicted).toBe('2026-07-31');
    });

    it('排卵期预测：排卵日 = 下次经期 − 14 天，排卵期窗口 −5 ~ +1', () => {
        const st = computePeriodStatus([mkPeriod('start', '2026-07-01')], null, '2026-07-08');
        expect(st.nextPredicted).toBe('2026-07-29');
        expect(st.ovulationDate).toBe('2026-07-15');
        expect(st.ovulationStart).toBe('2026-07-10');
        expect(st.ovulationEnd).toBe('2026-07-16');
    });
});

describe('getPeriodIntervals 日历区间', () => {
    it('start+end 配对成闭区间；未闭合区间截到今天', () => {
        const ivs = getPeriodIntervals([
            mkPeriod('start', '2026-06-01'), mkPeriod('end', '2026-06-05'),
            mkPeriod('start', '2026-06-29'),
        ], '2026-07-02');
        expect(ivs).toHaveLength(2);
        expect(ivs[0]).toMatchObject({ start: '2026-06-01', end: '2026-06-05' });
        expect(ivs[1]).toMatchObject({ start: '2026-06-29', end: '2026-07-02', open: true });
    });

    it('连续两个 start：上一段在新开始前一天收口', () => {
        const ivs = getPeriodIntervals([
            mkPeriod('start', '2026-06-01'), mkPeriod('start', '2026-06-04'), mkPeriod('end', '2026-06-08'),
        ], '2026-07-02');
        expect(ivs[0]).toMatchObject({ start: '2026-06-01', end: '2026-06-03' });
        expect(ivs[1]).toMatchObject({ start: '2026-06-04', end: '2026-06-08' });
    });
});

describe('executeLifeDirectives 代记指令', () => {
    it('EXERCISE 指令：写记录 + 落 life_card + 剥 tag', async () => {
        const char = mkChar();
        const out = await executeLifeDirectives('好，我帮你记下了 [[LIFE:EXERCISE|游泳|40分钟]]', char, noToast);
        expect(out).toBe('好，我帮你记下了');

        const records = (await DB.getAllLifeRecords()).filter(r => r.recordedBy === char.id);
        expect(records).toHaveLength(1);
        expect(records[0].module).toBe('exercise');
        expect(records[0].payload.activity).toBe('游泳');
        expect(records[0].reviewStatus).toBe('active');

        const msgs = await DB.getMessagesByCharId(char.id, true);
        const card = msgs.find((m: Message) => m.type === 'life_card');
        expect(card).toBeTruthy();
        expect(card!.metadata.recordId).toBe(records[0].id);
    });

    it('同日同活动重复代记：不重复写库，卡片标 duplicate', async () => {
        const char = mkChar();
        await executeLifeDirectives('[[LIFE:EXERCISE|跳绳|15分钟]]', char, noToast);
        const char2 = mkChar({ name: '林深' });
        await executeLifeDirectives('[[LIFE:EXERCISE|跳绳]]', char2, noToast);

        const records = (await DB.getAllLifeRecords()).filter(r => r.module === 'exercise' && r.payload.activity === '跳绳');
        expect(records).toHaveLength(1); // 只有第一次写进去
        const msgs = await DB.getMessagesByCharId(char2.id, true);
        const card = msgs.find((m: Message) => m.type === 'life_card');
        expect(card!.metadata.duplicate).toBe(true);
    });

    // 主动消息是提前几小时打包的：打包时开着、送达前用户把开关关掉是常态。角色那句
    // 「我帮你记下了」已经说满，记录却静默蒸发，用户只会觉得功能坏了 —— 留一条系统提示。
    it('总开关关闭：不写库，但落一条系统提示说明没记成', async () => {
        const char = mkChar({ lifeRecordEnabled: false });
        const out = await executeLifeDirectives('记好了[[LIFE:EXERCISE|拉伸]]', char, noToast);
        expect(out).toBe('记好了');
        const records = (await DB.getAllLifeRecords()).filter(r => r.recordedBy === char.id);
        expect(records).toHaveLength(0);

        const msgs = await DB.getMessagesByCharId(char.id, true);
        expect(msgs.some((m: Message) => m.role === 'system' && m.content.includes('没记成')
            && m.content.includes('生活记录功能已关闭'))).toBe(true);
    });

    it('模块小开关关闭：不写库，同样留一条系统提示（带模块名）', async () => {
        const char = mkChar({ lifeRecordExerciseEnabled: false });
        const out = await executeLifeDirectives('[[LIFE:EXERCISE|跑步|30分钟]]', char, noToast);
        expect(out).toBe('');
        const records = (await DB.getAllLifeRecords()).filter(r => r.recordedBy === char.id);
        expect(records).toHaveLength(0);

        const msgs = await DB.getMessagesByCharId(char.id, true);
        const note = msgs.find((m: Message) => m.role === 'system');
        expect(note?.content).toContain('锻炼');
        expect(note?.content).toContain('没记成');
    });

    it('格式非法的指令仍然静默剥掉（模型手滑，没什么可交代的）', async () => {
        const char = mkChar();
        const out = await executeLifeDirectives('[[LIFE:EXERCISE|]]好', char, noToast);
        expect(out).toBe('好');
        const msgs = await DB.getMessagesByCharId(char.id, true);
        expect(msgs).toHaveLength(0);
    });

    it('已下线模块的残留标签：只剥掉，不写库也不报错', async () => {
        const char = mkChar();
        const out = await executeLifeDirectives('多喝水[[LIFE:WATER|300|柠檬水]]', char, noToast);
        expect(out).toBe('多喝水');
        const records = (await DB.getAllLifeRecords()).filter(r => r.recordedBy === char.id);
        expect(records).toHaveLength(0);
        const msgs = await DB.getMessagesByCharId(char.id, true);
        expect(msgs).toHaveLength(0);
    });

    it('传了 inheritMeta：生活卡和「没记成」提示都带上这条推送的标记', async () => {
        const meta = { source: 'active_msg_2', activeMsg2: { messageId: 'push-life' } };

        const charOn = mkChar({ name: '有开关' });
        await executeLifeDirectives('[[LIFE:EXERCISE|夜跑|20分钟]]', charOn, noToast, undefined, meta);
        const card = (await DB.getMessagesByCharId(charOn.id, true))
            .find((m: Message) => m.type === 'life_card');
        expect(card!.metadata.activeMsg2.messageId).toBe('push-life');
        expect(card!.metadata.recordId).toBeTruthy();   // 卡片自己的字段没被挤掉

        const charOff = mkChar({ name: '没开关', lifeRecordEnabled: false });
        await executeLifeDirectives('[[LIFE:EXERCISE|散步]]', charOff, noToast, undefined, meta);
        const note = (await DB.getMessagesByCharId(charOff.id, true))
            .find((m: Message) => m.role === 'system');
        expect(note!.metadata.activeMsg2.messageId).toBe('push-life');
    });

    it('不在经期时收到 PERIOD_END：按"无需记录"处理，不写库', async () => {
        const char = mkChar();
        await executeLifeDirectives('[[LIFE:PERIOD_END]]', char, noToast);
        const records = (await DB.getAllLifeRecords()).filter(r => r.recordedBy === char.id);
        expect(records).toHaveLength(0);
        const msgs = await DB.getMessagesByCharId(char.id, true);
        const card = msgs.find((m: Message) => m.type === 'life_card');
        expect(card!.metadata.duplicate).toBe(true);
    });

    it('PERIOD_START 后再次 START：判重；且状态机对今日生效', async () => {
        const charA = mkChar({ name: 'A' });
        await executeLifeDirectives('[[LIFE:PERIOD_START]]', charA, noToast);
        const st = computePeriodStatus(await DB.getAllLifeRecords(), null, lifeToday());
        expect(st.inPeriod).toBe(true);

        const charB = mkChar({ name: 'B' });
        await executeLifeDirectives('[[LIFE:PERIOD_START]]', charB, noToast);
        const starts = (await DB.getAllLifeRecords()).filter(r => r.module === 'period' && r.kind === 'start');
        expect(starts).toHaveLength(1);
    });

    it('start → 同日 end → 模型再发 START：同日兜底判重，不再重复入库（用户实报）', async () => {
        // 沿用上个用例写入的今日 start；补一条今日 end，把状态机推进「已不在经期」的盲区——
        // 旧逻辑此时会放行重复 start，真重复入库。
        const charC = mkChar({ name: 'C' });
        await executeLifeDirectives('[[LIFE:PERIOD_END]]', charC, noToast);
        const st = computePeriodStatus(await DB.getAllLifeRecords(), null, lifeToday());
        expect(st.inPeriod).toBe(false);

        const charD = mkChar({ name: 'D' });
        await executeLifeDirectives('[[LIFE:PERIOD_START]]', charD, noToast);
        const starts = (await DB.getAllLifeRecords()).filter(r => r.module === 'period' && r.kind === 'start');
        expect(starts).toHaveLength(1);
        const msgs = await DB.getMessagesByCharId(charD.id, true);
        expect(msgs.find((m: Message) => m.type === 'life_card')!.metadata.duplicate).toBe(true);
    });

    it('EXERCISE 同日同活动、时长写法不同：判重不重复入库（用户实报）', async () => {
        const charE = mkChar({ name: 'E' });
        await executeLifeDirectives('[[LIFE:EXERCISE|跑步|30分钟]]', charE, noToast);
        // 模型下一轮换个时长写法 / 干脆省略时长 —— 旧判据要求时长逐字一致，全都漏网
        const charF = mkChar({ name: 'F' });
        await executeLifeDirectives('[[LIFE:EXERCISE|跑步|半小时]]', charF, noToast);
        await executeLifeDirectives('[[LIFE:EXERCISE|跑步]]', charF, noToast);
        const runs = (await DB.getAllLifeRecords()).filter(r => r.module === 'exercise' && r.payload.activity === '跑步');
        expect(runs).toHaveLength(1);
        const msgs = await DB.getMessagesByCharId(charF.id, true);
        expect(msgs.filter((m: Message) => m.type === 'life_card' && m.metadata.duplicate)).toHaveLength(2);

        // 不同活动照常入库，不受影响
        await executeLifeDirectives('[[LIFE:EXERCISE|瑜伽]]', charF, noToast);
        const yoga = (await DB.getAllLifeRecords()).filter(r => r.module === 'exercise' && r.payload.activity === '瑜伽');
        expect(yoga).toHaveLength(1);
    });

    it('角色代记已取消：注入只保留摘要背景，不再附代记指令说明', async () => {
        const char = mkChar();
        const s = await buildLifeRecordInjection(char, '洛洛', { forFirePack: false });
        expect(s).not.toContain('代记工具');
        expect(s).not.toContain('一件事只记一次');
        expect(s).not.toContain('LIFE:');
    });
});

describe('resolveLifeRecordCard 卡片裁决', () => {
    it('否决：记录标 rejected 且欠角色一条一次性反馈', async () => {
        const char = mkChar({ name: '否决者' });
        await executeLifeDirectives('[[LIFE:EXERCISE|拳击|25分钟]]', char, noToast);
        const rec = (await DB.getAllLifeRecords()).find(r => r.recordedBy === char.id)!;
        const card = (await DB.getMessagesByCharId(char.id, true)).find((m: Message) => m.type === 'life_card')!;
        await resolveLifeRecordCard(card, 'rejected');
        const after = await DB.getLifeRecordById(rec.id);
        expect(after!.reviewStatus).toBe('rejected');
        expect(after!.pendingFeedback).toBe(true);
    });
});

describe('全局隐藏模块（长按页签隐藏）', () => {
    afterAll(async () => {
        // 复原，避免污染同文件其他潜在用例
        await DB.saveLifeRecordSettings({ id: 'main', hiddenModules: [] });
    });

    it('隐藏的模块：角色开关全开也不执行代记指令，只留一条系统提示', async () => {
        await DB.saveLifeRecordSettings({ id: 'main', hiddenModules: ['exercise'] });
        const char = mkChar();
        const out = await executeLifeDirectives('记下了[[LIFE:EXERCISE|爬楼]]', char, noToast);
        expect(out).toBe('记下了');
        const records = (await DB.getAllLifeRecords()).filter(r => r.recordedBy === char.id);
        expect(records).toHaveLength(0);

        const msgs = await DB.getMessagesByCharId(char.id, true);
        expect(msgs.some((m: Message) => m.role === 'system' && m.content.includes('锻炼'))).toBe(true);
    });

    it('隐藏的模块：注入里不出现对应数据与指令说明', async () => {
        await DB.saveLifeRecordSettings({ id: 'main', hiddenModules: ['period', 'exercise'] });
        const char = mkChar({ lifeRecordCustomEnabled: false });
        const text = await buildLifeRecordInjection(char, '小鱼', { forFirePack: false });
        expect(text).not.toContain('生理期：');
        expect(text).not.toContain('LIFE:PERIOD_START');
        expect(text).not.toContain('锻炼');
        expect(text).not.toContain('LIFE:EXERCISE');
    });

    it('全部模块隐藏：整段注入为空', async () => {
        await DB.saveLifeRecordSettings({ id: 'main', hiddenModules: ['period', 'exercise', 'custom', 'milkTea'] });
        const char = mkChar();
        const text = await buildLifeRecordInjection(char, '小鱼', { forFirePack: false });
        expect(text).toBe('');
    });
});

// 主动消息的提示词是提前打包上云、到点才渲染的，中间可能隔几小时甚至几天。相对说法
// （生理期第 N 天 / 今日已练）在打包那一刻就冻住了，角色到点会照着念成过时的事实。
// 所以 fire_pack 里一律写绝对日期。
describe('buildLifeRecordInjection — fire_pack 写绝对日期', () => {
    afterAll(async () => {
        await DB.saveLifeRecordSettings({ id: 'main', hiddenModules: [] });
    });

    it('经期中：前台写「第 N 天」，fire_pack 写起始日期', async () => {
        await DB.saveLifeRecordSettings({ id: 'main', hiddenModules: [] });
        // 同文件前面的用例往共享库里写过今天的 PERIOD_END，清干净再造一条今天开始的经期，
        // 否则状态机判成「已结束」，前台也不会出现「第 N 天」，这条就验不到东西了。
        const existing = await DB.getAllLifeRecords();
        await Promise.all(existing.filter(r => r.module === 'period').map(r => DB.deleteLifeRecord(r.id)));
        await DB.saveLifeRecord(mkPeriod('start', lifeToday()));
        const char = mkChar();

        const live = await buildLifeRecordInjection(char, '小鱼', { forFirePack: false });
        const packed = await buildLifeRecordInjection(char, '小鱼', { forFirePack: true });

        expect(live).toContain('生理期：**第');
        expect(packed).toContain('本轮于');
        // 注意别用宽泛的 /第 \d+ 天/：开头那段人设说明里有「生理期第 2 天」的举例，
        // 那是固定文案不是数据，两种模式下都在。
        expect(packed).not.toContain('生理期：**第');
        expect(packed).toContain('以上记录截至');
    });

    it('fire_pack 里不出现任何「今日 X」式的断言', async () => {
        await DB.saveLifeRecordSettings({ id: 'main', hiddenModules: [] });
        const packed = await buildLifeRecordInjection(mkChar(), '小鱼', { forFirePack: true });

        for (const stale of ['今日用户待办', '今日已练', '今日还没练', '今日暂无']) {
            expect(packed, `fire_pack 不该出现会过期的「${stale}」`).not.toContain(stale);
        }
    });
});

describe('奶茶打卡与月总结（纯本地计算，不调 API）', () => {
    it('parseExerciseMinutes 吃得下各种时长写法', () => {
        expect(parseExerciseMinutes('30分钟')).toBe(30);
        expect(parseExerciseMinutes('半小时')).toBe(30);
        expect(parseExerciseMinutes('1.5小时')).toBe(90);
        expect(parseExerciseMinutes('1h30m')).toBe(90);
        expect(parseExerciseMinutes('45')).toBe(45);
        expect(parseExerciseMinutes(40)).toBe(40);
        expect(parseExerciseMinutes('')).toBe(0);
    });

    it('月总结：奶茶杯数 + 锻炼分钟 + 生理期区间', () => {
        const rows: LifeRecord[] = [
            mkRec('milkTea', 'cup', '2026-06-02'),
            mkRec('milkTea', 'cup', '2026-06-09'),
            mkRec('exercise', 'session', '2026-06-03', { durationMin: 30 }),
            mkRec('exercise', 'session', '2026-06-10', { activity: '跑步', duration: '半小时' }),
            mkRec('period', 'start', '2026-06-05'),
            mkRec('period', 'end', '2026-06-09'),
        ];
        expect(buildMonthSummary(rows, '2026-06', '2026-06-20'))
            .toBe('6月共喝奶茶2杯，锻炼60分钟，生理期6月5日到6月9日。');
        expect(buildMonthSummary(rows.filter(r => r.module !== 'period'), '2026-06', '2026-06-20'))
            .toBe('6月共喝奶茶2杯，锻炼60分钟，本月无生理期。');
    });

    it('跨月的经期区间在两个月的总结里都出现', () => {
        const rows = [mkRec('period', 'start', '2026-06-29'), mkRec('period', 'end', '2026-07-03')];
        expect(buildMonthSummary(rows, '2026-06', '2026-07-20')).toContain('生理期6月29日到7月3日');
        expect(buildMonthSummary(rows, '2026-07', '2026-07-20')).toContain('生理期6月29日到7月3日');
    });

    it('年度总结：总数汇总，跨年经期按天归属，今年标注「截至目前」', () => {
        const rows = [
            mkRec('milkTea', 'cup', '2025-01-05'),
            mkRec('milkTea', 'cup', '2025-12-30'),
            mkRec('exercise', 'session', '2025-02-02', { durationMin: 40 }),
            mkRec('period', 'start', '2025-12-30'),
            mkRec('period', 'end', '2026-01-03'),
        ];
        expect(buildYearSummary(rows, '2025', '2026-01-10'))
            .toBe('2025年共喝奶茶2杯，锻炼40分钟，生理期1次（共2天）。');
        expect(buildYearSummary(rows, '2026', '2026-01-10'))
            .toBe('2026年截至目前共喝奶茶0杯，锻炼0分钟，生理期1次（共3天）。');
    });

    it('年度奶茶柱状图：按 12 个月分桶，否决记录和别年的记录不算', () => {
        const rows = [
            mkRec('milkTea', 'cup', '2026-01-05'),
            mkRec('milkTea', 'cup', '2026-03-02'),
            mkRec('milkTea', 'cup', '2026-03-18'),
            mkRec('milkTea', 'cup', '2026-12-31'),
            { ...mkRec('milkTea', 'cup', '2026-05-05'), reviewStatus: 'rejected' as const },
            mkRec('milkTea', 'cup', '2025-03-03'),
        ];
        expect(buildYearMilkTeaMonths(rows, '2026')).toEqual([1, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
        expect(buildYearMilkTeaMonths(rows, '2025')).toEqual([0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        expect(buildYearMilkTeaMonths([], '2026')).toHaveLength(12);
    });

    it('注入：本月奶茶杯数 + 上个月一句话小结；隐藏奶茶后两处都不再出现', async () => {
        await DB.saveLifeRecordSettings({ id: 'main' });
        const prev = shiftMonthKey(lifeToday().slice(0, 7), -1);
        await DB.saveLifeRecords([
            mkRec('milkTea', 'cup', lifeToday()),
            mkRec('milkTea', 'cup', `${prev}-10`),
            mkRec('exercise', 'session', `${prev}-11`, { duration: '半小时' }),
        ]);
        const char = mkChar();
        const s = await buildLifeRecordInjection(char, '小鱼', { forFirePack: false });
        expect(s).toContain('奶茶：本月已喝 1 杯（今天这杯已打卡）');
        expect(s).toContain(`上月小结（${monthLabelCN(prev)}）：`);
        expect(s).toContain('共喝奶茶1杯，锻炼30分钟');

        await DB.saveLifeRecordSettings({ id: 'main', hiddenModules: ['milkTea'] });
        const hidden = await buildLifeRecordInjection(char, '小鱼', { forFirePack: false });
        expect(hidden).not.toContain('奶茶：本月已喝');
        expect(hidden).not.toContain('共喝奶茶');
        await DB.saveLifeRecordSettings({ id: 'main' });

        // 角色小开关同样管用：关掉奶茶后，本月杯数与上月小结里的奶茶数字都消失
        const off = mkChar({ lifeRecordMilkTeaEnabled: false });
        const closed = await buildLifeRecordInjection(off, '小鱼', { forFirePack: false });
        expect(closed).not.toContain('奶茶：本月已喝');
        expect(closed).not.toContain('共喝奶茶');
    });
});

it('never injects private or ambiguous same-name tracker values', async () => {
    const settings = await DB.getLifeRecordSettings();
    const rows = ['public', 'private', 'legacy'].map(id => ({
        id: 'scope-' + id, module: 'custom' as const, kind: 'choice', date: lifeToday(), timestamp: 1,
        payload: {name:'同名便签', value:id + '-value', ...(id === 'legacy' ? {} : {trackerId:id})},
        reviewStatus: 'confirmed' as const, recordedBy:'user',
    }));
    try {
        await DB.saveLifeRecordSettings({id:'main',customTrackers:[
            {id:'public',name:'同名便签',kind:'choice',injectToChar:true},
            {id:'private',name:'同名便签',kind:'choice',injectToChar:false},
        ]});
        await DB.saveLifeRecords(rows);
        for (const forFirePack of [false,true]) {
            const text = await buildLifeRecordInjection(mkChar(),'用户',{forFirePack});
            expect(text).toContain('public-value');
            expect(text).not.toContain('private-value');
            expect(text).not.toContain('legacy-value');
        }
    } finally {
        for (const row of rows) await DB.deleteLifeRecord(row.id);
        await DB.saveLifeRecordSettings(settings || {id:'main'});
    }
});
