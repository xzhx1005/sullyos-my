import { useEffect, useState } from 'react';
import type { DialogueApiConfig } from '../../types';
import Modal from '../os/Modal';
import ApiSlotEditor from '../settings/ApiSlotEditor';
import { DATE_API_CHANGED_EVENT, getRawDateApiSlot, setDateApi } from '../../utils/dateApi';

interface Props {
    open: boolean;
    onClose: () => void;
}

/** 见面（陪伴 + 剧情共用）独立 API 设置。 */
export default function DateApiSettingsModal({ open, onClose }: Props) {
    const [slot, setSlot] = useState<DialogueApiConfig | null>(() => getRawDateApiSlot());

    useEffect(() => {
        if (!open) return;
        const sync = () => setSlot(getRawDateApiSlot());
        sync();
        window.addEventListener(DATE_API_CHANGED_EVENT, sync);
        window.addEventListener('sully:api-preset-updated', sync);
        return () => {
            window.removeEventListener(DATE_API_CHANGED_EVENT, sync);
            window.removeEventListener('sully:api-preset-updated', sync);
        };
    }, [open]);

    return (
        <Modal isOpen={open} title="见面 · API 设置" onClose={onClose}>
            <ApiSlotEditor
                slotName="见面"
                value={slot}
                onCommit={(next) => {
                    setDateApi(next ?? null);
                    setSlot(next ?? null);
                }}
                followButtonLabel="恢复跟随角色与全局设置"
                helperText="陪伴和剧情剧场正文共用此设置。未单独设置时，陪伴按「角色独立 API → 全局主对话 API」、剧情按全局主对话 API 自动选择；剧情事件盒摘要与归档、离开提醒仍跟随全局主对话配置。"
                meta={{ appId: 'date', appName: '见面' }}
            />
        </Modal>
    );
}
