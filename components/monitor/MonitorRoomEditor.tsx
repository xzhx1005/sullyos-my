import React, { useEffect, useRef, useState } from 'react';
import type { APIConfig, CharacterProfile, MonitorLocation, MonitorRoom } from '../../types';
import Modal from '../os/Modal';
import TokenImg from '../os/TokenImg';
import { createLocalId } from '../../utils/localId.js';
import { DB } from '../../utils/db';
import { putImageBlobDeduped } from '../../utils/blobRef';
import { isImageGenApiReady } from '../../utils/chatImageGen';
import { formatMonitorCamLabel, generateMonitorEmptyRoomImage } from '../../utils/monitor';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';

interface Props {
    open: boolean;
    initial: MonitorRoom | null;
    defaultLocationId?: string;
    locations: MonitorLocation[];
    nextOrder: number;
    char: CharacterProfile | null;
    apiConfig: APIConfig;
    onClose: () => void;
    onSaved: (room: MonitorRoom) => void;
    onDeleted: (id: string) => void;
}

const parseKeywords = (value: string): string[] => value
    .split(/[,，、\s]+/)
    .map(item => item.trim())
    .filter(Boolean);

/** 新建 / 编辑一个监控房间：名称、匹配关键词、机位描述与空房画面；CAM 编号随排序自动生成。 */
export default function MonitorRoomEditor({
    open, initial, defaultLocationId, locations, nextOrder, char, apiConfig, onClose, onSaved, onDeleted,
}: Props) {
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
    const [locationId, setLocationId] = useState('');
    const [name, setName] = useState('');
    const [keywords, setKeywords] = useState('');
    const [installDescription, setInstallDescription] = useState('');
    const [order, setOrder] = useState(0);
    const [emptyImage, setEmptyImage] = useState<string | undefined>(undefined);
    const [saving, setSaving] = useState(false);
    const [genBusy, setGenBusy] = useState(false);
    const [genError, setGenError] = useState<string | null>(null);
    const [uploadError, setUploadError] = useState<string | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const resetKeyRef = useRef<string | null>(null);

    useEffect(() => {
        if (!open) { resetKeyRef.current = null; return; }
        // 只在打开弹窗 / 切换编辑目标时回填一次；父组件重渲染导致 props 换引用时不能清掉正在填的内容。
        const resetKey = initial?.id || '__new__';
        if (resetKeyRef.current === resetKey) return;
        resetKeyRef.current = resetKey;
        setLocationId(initial?.locationId || defaultLocationId || locations[0]?.id || '');
        setName(initial?.name || '');
        setKeywords((initial?.keywords || []).join('，'));
        setInstallDescription(initial?.installDescription || '');
        setOrder(initial?.order ?? nextOrder);
        setEmptyImage(initial?.emptyImage);
        setGenError(null);
        setUploadError(null);
        setSaving(false);
        setGenBusy(false);
    }, [open, initial, defaultLocationId, locations, nextOrder]);

    const uploadImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        setUploadError(null);
        try {
            const { token } = await putImageBlobDeduped(file);
            setEmptyImage(token);
        } catch {
            setUploadError('这张图读不出来，换一张试试');
        }
    };

    const generateEmpty = async () => {
        if (genBusy) return;
        if (!char) {
            setGenError('还没有角色，无法生成空房画面');
            return;
        }
        if (!isImageGenApiReady(apiConfig.imageGenApi)) {
            setGenError('生图接口还没接入');
            return;
        }
        setGenBusy(true);
        setGenError(null);
        try {
            const roomDraft: MonitorRoom = {
                id: initial?.id || 'draft',
                locationId,
                name: name.trim() || '未命名房间',
                keywords: parseKeywords(keywords),
                installDescription: installDescription.trim() || undefined,
                camLabel: formatMonitorCamLabel(initial?.order ?? nextOrder),
                order: initial?.order ?? nextOrder,
                emptyImage: undefined,
                createdAt: initial?.createdAt ?? Date.now(),
                updatedAt: Date.now(),
            };
            const location = locations.find(item => item.id === locationId) || null;
            const result = await generateMonitorEmptyRoomImage({ room: roomDraft, location, char, apiConfig });
            setEmptyImage(result.token);
        } catch (error: any) {
            setGenError(String(error?.message || '空房画面生成失败，可以再试一次'));
        } finally {
            setGenBusy(false);
        }
    };

    const save = async () => {
        const trimmedName = name.trim();
        if (!trimmedName) return;
        if (!locationId) return;
        setSaving(true);
        try {
            const now = Date.now();
            const room: MonitorRoom = {
                id: initial?.id || createLocalId(),
                locationId,
                name: trimmedName,
                keywords: parseKeywords(keywords),
                emptyImage,
                installDescription: installDescription.trim() || undefined,
                camLabel: formatMonitorCamLabel(order),
                order,
                createdAt: initial?.createdAt ?? now,
                updatedAt: now,
            };
            await DB.saveMonitorRoom(room);
            onSaved(room);
            onClose();
        } finally {
            setSaving(false);
        }
    };

    const remove = async () => {
        if (!initial) return;
        const ok = await requestConfirm({
            title: '删除这个房间？',
            message: `「${initial.name}」的摄像头、空房画面和出镜设置会一起删除，已抓拍的记录会保留。`,
            confirmText: '删除',
            variant: 'danger',
        });
        if (!ok) return;
        await DB.deleteMonitorRoom(initial.id);
        onDeleted(initial.id);
        onClose();
    };

    return (
        <>
            <Modal
                isOpen={open}
                title={initial ? '编辑房间' : '添加房间'}
                onClose={onClose}
                footer={(
                    <>
                        {initial && (
                            <button
                                type="button"
                                onClick={remove}
                                className="px-4 py-3 rounded-2xl bg-rose-50 text-rose-600 text-sm font-bold active:scale-95 transition-transform"
                            >
                                删除
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={save}
                            disabled={!name.trim() || !locationId || saving}
                            className="flex-1 py-3 rounded-2xl bg-primary text-white text-sm font-bold active:scale-[0.99] transition-transform disabled:opacity-50"
                        >
                            {saving ? '保存中…' : '保存'}
                        </button>
                    </>
                )}
            >
                <div className="space-y-3 text-sm">
                    <label className="block space-y-1">
                        <span className="text-xs text-slate-500">地点</span>
                        <select
                            value={locationId}
                            onChange={event => setLocationId(event.target.value)}
                            className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 outline-none"
                        >
                            {locations.map(location => (
                                <option key={location.id} value={location.id}>{location.name}</option>
                            ))}
                        </select>
                    </label>
                    <label className="block space-y-1">
                        <span className="text-xs text-slate-500">房间名称</span>
                        <input
                            value={name}
                            onChange={event => setName(event.target.value)}
                            placeholder="客厅 / 卧室 / 书房"
                            className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 outline-none placeholder:text-slate-300"
                        />
                    </label>
                    <label className="block space-y-1">
                        <span className="text-xs text-slate-500">匹配关键词</span>
                        <input
                            value={keywords}
                            onChange={event => setKeywords(event.target.value)}
                            placeholder="客厅，沙发，追剧"
                            className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 outline-none placeholder:text-slate-300"
                        />
                        <span className="block text-[11px] text-slate-400">日程里的地点、活动或描述包含这些词时，角色会出现在这个房间。</span>
                    </label>
                    <label className="block space-y-1">
                        <span className="text-xs text-slate-500">安装位置描述</span>
                        <input
                            value={installDescription}
                            onChange={event => setInstallDescription(event.target.value)}
                            placeholder="墙角高处，俯拍沙发"
                            className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 outline-none placeholder:text-slate-300"
                        />
                    </label>
                    <label className="block space-y-1">
                        <span className="text-xs text-slate-500">排序（数字越小越靠前，CAM 编号按排序自动生成）</span>
                        <input
                            type="number"
                            value={order}
                            onChange={event => setOrder(Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : 0)}
                            className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-slate-700 outline-none"
                        />
                        <span className="block text-[11px] text-slate-400">摄像头编号会自动显示为 {formatMonitorCamLabel(order)}，不需要手动填写。</span>
                    </label>

                    <div className="space-y-2">
                        <span className="block text-xs text-slate-500">空房画面</span>
                        <div className="rounded-2xl overflow-hidden bg-slate-100 border border-slate-200 h-40 flex items-center justify-center">
                            {emptyImage ? (
                                <TokenImg value={emptyImage} alt="空房画面" className="w-full h-full object-cover" />
                            ) : (
                                <span className="text-xs text-slate-400">{genBusy ? '正在生成空房画面…' : '还没有空房画面'}</span>
                            )}
                        </div>
                        <div className="flex gap-2">
                            <button
                                type="button"
                                onClick={() => fileInputRef.current?.click()}
                                className="flex-1 py-2 rounded-xl bg-slate-100 text-slate-600 text-xs font-bold active:scale-95 transition-transform"
                            >
                                上传图片
                            </button>
                            <button
                                type="button"
                                onClick={generateEmpty}
                                disabled={genBusy}
                                className="flex-1 py-2 rounded-xl bg-slate-100 text-slate-600 text-xs font-bold active:scale-95 transition-transform disabled:opacity-50"
                            >
                                {genBusy ? '生成中…' : emptyImage ? '重新生成' : '生成空房图'}
                            </button>
                        </div>
                        <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={uploadImage} />
                        {(genError || uploadError) && (
                            <p className="text-[11px] text-rose-600 break-words">{genError || uploadError}</p>
                        )}
                    </div>
                </div>
            </Modal>
            {confirmDialog}
        </>
    );
}
