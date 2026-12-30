/**
 * 待办清单：今天的个人待办（起始日到截止日覆盖今天，含已完成的）。
 * 2×2 抬头加 4 条；4×2 左边是待办数和已完成数，右边 5 条。点击打开生活记录的待办页。
 */
import { appShortcutLaunch } from '../../../utils/appShortcutLaunch';
import React from 'react';
import { AppID } from '../../../types';
import { useOS } from '../../../context/OSContext';
import type { LauncherWidgetProps } from '../widgetTypes';
import { WidgetAppHeader, WidgetCard, WidgetPlaceholder, useWidgetAccent } from '../WidgetCard';
import { useTodayTasks } from '../widgetData/life';
import { useLocalDateKey } from '../../../hooks/useLocalDateKey';
import { taskDateText, type WidgetTask } from '../../../utils/launcherWidgetData/life';

const KIND = 'taskList';
const DIVIDER = 'color-mix(in srgb, currentColor 14%, transparent)';

const TaskRow = ({ task, todayKey, accent }: { task: WidgetTask; todayKey: string; accent?: string }) => {
    return (
        <span className="sully-widget-row flex items-center gap-1.5 min-w-0 py-1 border-b last:border-b-0" style={{ borderColor: DIVIDER }}>
            <span className={`sully-widget-text flex-1 min-w-0 truncate text-[12px] font-medium ${task.done ? 'line-through opacity-55' : ''}`}>{task.title}</span>
            {task.done
                ? <span className="sully-widget-time shrink-0 text-[10px] font-bold" style={{ color: accent }}>已完成</span>
                : task.date && <span className="sully-widget-time shrink-0 text-[10px] font-medium opacity-60 tabular-nums">{taskDateText(task.date, todayKey)}</span>}
        </span>
    );
};

const TaskListWidget: React.FC<LauncherWidgetProps> = ({ size, editing, staticPreview }) => {
    const { openApp } = useOS();
    const accent = useWidgetAccent(AppID.LifeRecord);
    const todayKey = useLocalDateKey();
    const tasks = useTodayTasks(staticPreview);
    const wide = size.w >= 4;
    const shown = (tasks || []).slice(0, wide ? 5 : 4);
    const done = tasks?.filter(task => task.done).length || 0;
    const open = () => {
        appShortcutLaunch.request({ appId: AppID.LifeRecord, entryId: 'life_todo' });
        openApp(AppID.LifeRecord);
    };
    const list = tasks && (tasks.length
        ? <span className="flex-1 min-w-0 min-h-0 flex flex-col justify-center">{shown.map(task => <TaskRow key={task.id} task={task} todayKey={todayKey} accent={accent} />)}</span>
        : <WidgetPlaceholder>今天没有待办</WidgetPlaceholder>);

    if (wide) {
        return (
            <WidgetCard kind={KIND} size={size} editing={editing} onClick={open} className="flex gap-4 p-3.5">
                <span className="shrink-0 w-[30%] flex flex-col">
                    <WidgetAppHeader app={AppID.LifeRecord} title="待办" />
                    <span className="flex-1" />
                    <span className="sully-widget-value block text-[34px] font-bold leading-none tabular-nums" style={{ opacity: tasks ? undefined : 0.35 }}>{tasks?.length ?? 0}</span>
                    <span className="sully-widget-label block mt-1 text-[10.5px] font-semibold opacity-65">项待办</span>
                    {done > 0 && <span className="sully-widget-meta block text-[10.5px] font-bold" style={{ color: accent }}>已完成 {done} 项</span>}
                </span>
                {list}
            </WidgetCard>
        );
    }

    return (
        <WidgetCard kind={KIND} size={size} editing={editing} onClick={open} className="flex flex-col gap-1 p-3.5">
            <WidgetAppHeader app={AppID.LifeRecord} title="待办"
                right={tasks && tasks.length > 0 && <span className="sully-widget-value shrink-0 text-[11.5px] font-bold tabular-nums opacity-65">{tasks.length}</span>} />
            {list}
        </WidgetCard>
    );
};

export default TaskListWidget;
