/**
 * TA 在听：角色此刻按日程在听的歌（歌名、歌手、选这首的心境）。封面按聊天主题色画成渐变加音符。
 * 2×2 封面和歌名在上、心境在下；2×1 小封面加一行歌名。点击切到这个角色打开聊天。
 */
import React from 'react';
import { MusicNotes } from '@phosphor-icons/react';
import { AppID } from '../../../types';
import { useOS } from '../../../context/OSContext';
import type { LauncherWidgetProps } from '../widgetTypes';
import { WidgetAppHeader, WidgetAvatar, WidgetCard, WidgetPlaceholder, useWidgetAccent } from '../WidgetCard';
import { useWidgetCharacter } from '../widgetData';
import { useCharListening, useOpenCharacterApp } from '../widgetData/life';
import { chatCharacterDisplayName } from '../../../utils/characterRemark';

const KIND = 'charListening';

const Cover = ({ accent, className }: { accent?: string; className: string }) => (
    <span className={`shrink-0 flex items-center justify-center rounded-xl text-white ${className}`} aria-hidden="true"
        style={{ background: `linear-gradient(135deg, ${accent || 'currentColor'}, color-mix(in srgb, ${accent || 'currentColor'} 45%, #1f2937))`, textShadow: 'none' }}>
        <MusicNotes className="w-1/2 h-1/2" weight="fill" />
    </span>
);

const CharListeningWidget: React.FC<LauncherWidgetProps> = ({ size, config, editing, staticPreview }) => {
    const { openApp } = useOS();
    const char = useWidgetCharacter(config);
    const displayName = char ? chatCharacterDisplayName(char) : '';
    const openCharApp = useOpenCharacterApp();
    const accent = useWidgetAccent(AppID.Chat);
    const listening = useCharListening(char, staticPreview);
    const compact = size.h < 2;

    if (!char) {
        return (
            <WidgetCard kind={KIND} size={size} label="还没有角色，去创建" editing={editing} onClick={() => openApp(AppID.Character)}
                className="flex flex-col items-center justify-center gap-2 p-4 text-center">
                {!compact && <WidgetAvatar char={null} className="w-10 h-10 text-base" />}
                <WidgetPlaceholder>还没有角色</WidgetPlaceholder>
            </WidgetCard>
        );
    }

    const open = () => openCharApp(char.id, AppID.Chat);
    const song = listening && (
        <span className="flex-1 min-w-0 flex flex-col gap-0.5">
            <span className="sully-widget-title block truncate text-[13.5px] font-bold leading-tight">{listening.songName}</span>
            <span className="sully-widget-meta block truncate text-[11px] opacity-65">{listening.artists}</span>
        </span>
    );
    const idle = listening === null && <WidgetPlaceholder className="flex-1 min-w-0">TA 现在没在听歌</WidgetPlaceholder>;

    if (compact) {
        return (
            <WidgetCard kind={KIND} size={size} editing={editing} onClick={open} className="flex items-center gap-2.5 px-3">
                <Cover accent={accent} className="w-11 h-11" />
                <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                    <WidgetAppHeader app={AppID.Chat} title={`${displayName} 在听`} />
                    {song}{idle}
                </span>
            </WidgetCard>
        );
    }

    return (
        <WidgetCard kind={KIND} size={size} editing={editing} onClick={open} className="flex flex-col gap-2 p-3.5">
            <WidgetAppHeader app={AppID.Chat} title={`${displayName} 在听`} />
            <span className="flex items-center gap-2.5 min-w-0">
                <Cover accent={accent} className="w-12 h-12" />
                {song}{idle}
            </span>
            {listening?.vibe && <span className="sully-widget-text flex-1 min-h-0 text-[11.5px] leading-relaxed line-clamp-2 break-words opacity-80">{listening.vibe}</span>}
        </WidgetCard>
    );
};

export default CharListeningWidget;
