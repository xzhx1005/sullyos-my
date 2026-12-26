import { useEffect, useState } from 'react';
import type { DialogueApiConfig } from '../../types';
import Modal from '../os/Modal';
import ApiSlotEditor from '../settings/ApiSlotEditor';
import { MONITOR_API_CHANGED_EVENT, getRawMonitorApiSlot, setMonitorApi } from '../../utils/monitorApi';

interface Props {
    open: boolean;
    onClose: () => void;
}

/** 监控 App 独立 API 设置：空房描述、抓拍画面描述与对讲共用。 */
export default function MonitorApiSettingsModal({ open, onClose }: Props) {
    const [slot, setSlot] = useState<DialogueApiConfig | null>(() => getRawMonitorApiSlot());

    useEffect(() => {
        if (!open) return;
        const sync = () => setSlot(getRawMonitorApiSlot());
        sync();
        window.addEventListener(MONITOR_API_CHANGED_EVENT, sync);
        window.addEventListener('sully:api-preset-updated', sync);
        return () => {
            window.removeEventListener(MONITOR_API_CHANGED_EVENT, sync);
            window.removeEventListener('sully:api-preset-updated', sync);
        };
    }, [open]);

    return (
        <Modal isOpen={open} title="监控 · API 设置" onClose={onClose}>
            <ApiSlotEditor
                slotName="监控"
                value={slot}
                onCommit={(next) => {
                    setMonitorApi(next ?? null);
                    setSlot(next ?? null);
                }}
                followButtonLabel="恢复跟随角色与全局设置"
                helperText="空房画面描述、抓拍画面描述和对讲共用此设置。未单独设置时按「角色独立 API → 全局主对话 API」自动选择；生图仍使用全局生图槽位。"
                meta={{ appId: 'monitor', appName: '监控' }}
            />
        </Modal>
    );
}
