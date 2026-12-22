/**
 * 待办便签：把今天要做的个人待办写在一张便签上。今天没有待办就是一张空便签，一个字都不写。
 * 2×2 最多 4 行，4×2 最多 5 行；行数放不下时右下角写「还有 N 项」。点击打开生活记录的待办页。
 */
import { appShortcutLaunch } from '../../../utils/appShortcutLaunch';
import React from 'react';
import { AppID } from '../../../types';
import { useOS } from '../../../context/OSContext';
import type { LauncherWidgetProps } from '../widgetTypes';
import { WidgetCard } from '../WidgetCard';
import { useTodayTasks } from '../widgetData/life';
import type { WidgetTask } from '../../../utils/launcherWidgetData/life';

const KIND = 'taskList';
const INK = '#514326';
const OVERDUE = '#a3541f';

/** 便签纸：暖黄底、墨色字，和跟着主题走的卡片外观分开，一眼能认出是便签。 */
const NOTE_STYLE: React.CSSProperties = {
    background: 'linear-gradient(168deg, #fff8d2 0%, #fdf0b4 100%)',
    border: '1px solid rgba(176,146,62,0.24)',
    boxShadow: '0 7px 18px rgba(120,95,30,0.18), inset 0 1px 0 rgba(255,255,255,0.65)',
    color: INK,
    borderRadius: '1.05rem',
    textShadow: 'none',
};

const TaskLine = ({ task }: { task: WidgetTask }) => (
    <span className="sully-widget-row flex items-center gap-1.5 min-w-0 py-[3px]">
        <span aria-hidden="true" className="shrink-0 rounded-[2px]" style={{ width: 8, height: 8, border: `1.5px solid ${task.overdue ? OVERDUE : 'rgba(81,67,38,0.4)'}` }} />
        <span className="sully-widget-text flex-1 min-w-0 truncate text-[12.5px] font-semibold leading-snug"
            style={{ color: task.overdue ? OVERDUE : undefined }}>{task.title}</span>
        {task.overdue && <span className="sully-widget-time shrink-0 text-[10px] font-bold" style={{ color: OVERDUE }}>过期</span>}
    </span>
);

const TaskListWidget: React.FC<LauncherWidgetProps> = ({ size, editing, staticPreview }) => {
    const { openApp } = useOS();
    const tasks = useTodayTasks(staticPreview);
    const wide = size.w >= 4;
    const shown = (tasks || []).slice(0, wide ? 5 : 4);
    const more = tasks ? tasks.length - shown.length : 0;
    const open = () => {
        appShortcutLaunch.request({ appId: AppID.LifeRecord, entryId: 'life_todo' });
        openApp(AppID.LifeRecord);
    };
    const hasTasks = !!tasks && tasks.length > 0;

    return (
        <WidgetCard kind={KIND} size={size} label="待办便签" editing={editing} onClick={open}
            className="flex flex-col p-3.5" style={NOTE_STYLE}>
            {/* 便签顶上的胶带：空便签也留着，看起来就是一张贴着的纸 */}
            <span aria-hidden="true" className="absolute left-1/2 top-0 -translate-x-1/2 rounded-[2px] rotate-[-2deg]"
                style={{ width: 48, height: 10, background: 'rgba(255,255,255,0.62)', boxShadow: '0 1px 2px rgba(91,72,51,0.12)' }} />
            {hasTasks && (
                <span className="relative flex-1 min-h-0 flex flex-col justify-center pt-2">
                    {shown.map(task => <TaskLine key={task.id} task={task} />)}
                    {more > 0 && <span className="sully-widget-meta block pt-0.5 text-right text-[10px] font-semibold opacity-60">还有 {more} 项</span>}
                </span>
            )}
        </WidgetCard>
    );
};

export default TaskListWidget;
