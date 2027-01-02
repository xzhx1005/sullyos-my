// 角色来电的卡片。理由来自模型，只当纯文字放进节点。
import React, { useEffect } from 'react';
import { Phone, PhoneX } from '@phosphor-icons/react';
import { flushSync } from 'react-dom';
import { useOptionalOS } from '../../context/OSContext';
import { AppID, type Message } from '../../types';
import { readCharInvite } from '../../utils/charInviteCard';
import { settleCharInvite } from '../../utils/charInvites';
import { warmApp } from '../os/appPreload';

const CALL_TITLES = { missed: '未接来电', accepted: '来电已接听', declined: '来电已拒接', returned: '来电已回拨' } as const;

const ACTION = 'min-w-0 flex-1 truncate rounded-xl px-3 py-2 text-[12px] font-semibold ring-1 ring-current sully-chat-card-action';

const InviteCard: React.FC<{ message: Message; selectionMode?: boolean }> = ({ message, selectionMode = false }) => {
    // 装扮预览在没有 OSContext 的静态渲染里画卡片
    const os = useOptionalOS();
    const invite = readCharInvite(message);
    const canReturnCall = invite?.kind === 'call' && (invite.status === 'missed' || invite.status === 'declined');
    // 回拨同样要在点按里挂载电话页（见 IncomingCallHost），卡片出现时先加载好；失败了点按时会再试
    useEffect(() => {
        if (canReturnCall && os) warmApp(AppID.Call).catch(error => console.warn('[inviteCard] 电话页预先加载失败', error));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [canReturnCall]);
    if (!invite) return null;

    const act = (run: () => void) => (event: React.MouseEvent) => { event.stopPropagation(); run(); };
    const Icon = canReturnCall ? PhoneX : Phone;
    return (
        <div className="sully-chat-card-face w-60 rounded-2xl overflow-hidden border border-slate-200/80 bg-white text-slate-800 shadow-sm">
            <div className="px-3.5 py-3.5 sully-chat-card-body">
                <div className="flex items-center gap-2.5 sully-chat-card-header">
                    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full sully-chat-card-icon ${canReturnCall ? 'bg-red-50 text-red-500' : 'bg-slate-100 text-slate-600'}`}>
                        <Icon size={18} weight="fill" />
                    </span>
                    <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-semibold sully-chat-card-title">{CALL_TITLES[invite.status]}</div>
                    </div>
                </div>
                {canReturnCall && (
                    <button type="button" disabled={selectionMode} className={`${ACTION} mt-3 w-full bg-primary-fill text-on-primary active:bg-primary-fill-focus`}
                        onClick={act(() => flushSync(() => { os?.startCallWithChar({ charId: message.charId, messageId: message.id, origin: 'returned' }); }))}>
                        回拨
                    </button>
                )}
            </div>
        </div>
    );
};

export default InviteCard;
