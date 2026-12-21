import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useOS } from '../context/OSContext';
import { AppID, BuyApprovalLog, BuyApprovalVerdict, CharacterProfile } from '../types';
import { DB } from '../utils/db';
import { createLocalId } from '../utils/localId.js';
import BackButton from '../components/os/BackButton';
import TokenImg from '../components/os/TokenImg';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import { requestSettingsFocus } from '../utils/settingsNavigation';
import { processImage } from '../utils/file';
import { resolveDialogueApi } from '../utils/characterApi';
import {
    BUY_APPROVAL_ALTERNATIVE_LIMIT,
    BUY_APPROVAL_IMAGE_LIMIT,
    BUY_APPROVAL_ITEM_LIMIT,
    BUY_APPROVAL_PRICE_MAX,
    BUY_APPROVAL_REASON_LIMIT,
    formatCny,
    isBuyApprovalApiReady,
    requestBuyApproval,
} from '../utils/buyApproval';
import { Plus, Trash, ArrowsClockwise, CaretRight, X } from '@phosphor-icons/react';

interface Draft {
    item: string;
    price: string;
    reasons: string;
    alternative: string;
    images: string[];
    charId: string;
}

type View = { kind: 'list' } | { kind: 'form' } | { kind: 'detail'; id: string };

const emptyDraft = (charId: string): Draft => ({
    item: '', price: '', reasons: '', alternative: '', images: [], charId,
});

const formatWhen = (timestamp: number): string => {
    const date = new Date(timestamp);
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** 输入价格时只留数字和一个小数点，小数最多两位。 */
const sanitizePrice = (raw: string): string => {
    const cleaned = raw.replace(/[^\d.]/g, '');
    const [whole, ...rest] = cleaned.split('.');
    const next = rest.length ? `${whole}.${rest.join('').slice(0, 2)}` : whole;
    return next.slice(0, 10);
};

const VerdictTag: React.FC<{ verdict?: BuyApprovalVerdict }> = ({ verdict }) => {
    if (verdict === 'approved') {
        return <span className="shrink-0 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600 border border-emerald-200 text-[11px] font-bold">通过</span>;
    }
    if (verdict === 'rejected') {
        return <span className="shrink-0 px-2 py-0.5 rounded-full bg-rose-50 text-rose-600 border border-rose-200 text-[11px] font-bold">驳回</span>;
    }
    return <span className="shrink-0 px-2 py-0.5 rounded-full bg-amber-50 text-amber-600 border border-amber-200 text-[11px] font-bold">待审批</span>;
};

/**
 * 买了吗：把一个想买的东西交给角色审批。
 *
 * 这个 App 里的东西只存在本地这张表里：审批单不写聊天、不进记忆；
 * 生成时读这个角色的人设、挂载到本场景的世界书和这一单的信息（见 utils/buyApproval.ts）。
 */
const BuyApprovalApp: React.FC = () => {
    const { closeApp, characters, activeCharacterId, userProfile, apiConfig, addToast, openApp } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });

    const [records, setRecords] = useState<BuyApprovalLog[] | null>(null);
    const [view, setView] = useState<View>({ kind: 'list' });
    const [draft, setDraft] = useState<Draft | null>(null);
    const [pickerOpen, setPickerOpen] = useState(false);
    const [approvingId, setApprovingId] = useState<string | null>(null);
    const [approvalError, setApprovalError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const abortRef = useRef<AbortController | null>(null);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const apiReady = (char?: CharacterProfile | null) =>
        isBuyApprovalApiReady(char ? resolveDialogueApi(apiConfig, char) : apiConfig);

    const reload = async () => {
        try {
            const all = await DB.getAllBuyApprovals();
            setRecords([...all].sort((a, b) => b.createdAt - a.createdAt));
        } catch (failure) {
            console.warn('[买了吗] 读取审批记录失败', failure);
            setRecords([]);
            addToast('审批记录没读出来', 'error');
        }
    };

    useEffect(() => { void reload(); }, []);
    // 离开 App 时中止还在跑的审批，避免后台继续扣费。
    useEffect(() => () => { abortRef.current?.abort(); }, []);

    const defaultCharId = useMemo(
        () => characters.find(char => char.id === activeCharacterId)?.id || characters[0]?.id || '',
        [characters, activeCharacterId],
    );
    const draftChar = useMemo(
        () => characters.find(char => char.id === draft?.charId) || characters[0] || null,
        [characters, draft?.charId],
    );
    const viewing = view.kind === 'detail' ? records?.find(item => item.id === view.id) || null : null;

    const goApiSettings = () => {
        requestSettingsFocus('api');
        openApp(AppID.Settings);
    };

    const openForm = () => {
        setApprovalError(null);
        setPickerOpen(false);
        setDraft(emptyDraft(defaultCharId));
        setView({ kind: 'form' });
    };

    const patchDraft = (patch: Partial<Draft>) => setDraft(current => (current ? { ...current, ...patch } : current));

    const backToList = () => {
        abortRef.current?.abort();
        abortRef.current = null;
        setApprovingId(null);
        setApprovalError(null);
        setView({ kind: 'list' });
    };

    const pickImages = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files || []);
        event.target.value = '';
        if (!files.length) return;
        const room = BUY_APPROVAL_IMAGE_LIMIT - (draft?.images.length || 0);
        if (room <= 0) {
            addToast(`最多 ${BUY_APPROVAL_IMAGE_LIMIT} 张图`, 'info');
            return;
        }
        if (files.length > room) addToast(`最多 ${BUY_APPROVAL_IMAGE_LIMIT} 张图，多的先不加`, 'info');
        try {
            const urls = await Promise.all(files.slice(0, room).map(file => processImage(file, { maxWidth: 1200, quality: 0.85 })));
            setDraft(current => current ? { ...current, images: [...current.images, ...urls].slice(0, BUY_APPROVAL_IMAGE_LIMIT) } : current);
        } catch {
            addToast('这几张图读不出来，换一张试试', 'error');
        }
    };

    const removeImage = (index: number) => {
        setDraft(current => current ? { ...current, images: current.images.filter((_, i) => i !== index) } : current);
    };

    const runApproval = async (record: BuyApprovalLog) => {
        const char = characters.find(item => item.id === record.charId);
        if (!char) {
            addToast('这个审批角色已经不在神经链接里了', 'error');
            return;
        }
        if (!apiReady(char)) {
            goApiSettings();
            return;
        }
        const controller = new AbortController();
        abortRef.current = controller;
        setApprovingId(record.id);
        setApprovalError(null);
        try {
            const result = await requestBuyApproval({
                apiConfig,
                char,
                user: userProfile,
                item: record.item,
                price: record.price,
                reasons: record.reasons,
                alternative: record.alternative,
                images: record.images,
                signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            await DB.saveBuyApproval({
                ...record,
                verdict: result.verdict,
                comment: result.comment,
                updatedAt: Date.now(),
            });
            await reload();
        } catch (failure: any) {
            if (controller.signal.aborted) return;
            setApprovalError(String(failure?.message || '这次没审批出来，可以再试一次'));
        } finally {
            if (abortRef.current === controller) abortRef.current = null;
            setApprovingId(null);
        }
    };

    const submit = async () => {
        if (!draft || saving) return;
        const item = draft.item.trim();
        const price = Number(draft.price);
        const reasons = draft.reasons.trim();
        if (!item) {
            addToast('先写想买什么', 'error');
            return;
        }
        if (!Number.isFinite(price) || price <= 0) {
            addToast('先填一个价格', 'error');
            return;
        }
        if (!reasons) {
            addToast('写一下买与不买的理由', 'error');
            return;
        }
        if (!draftChar) {
            addToast('先去神经链接建一个角色', 'error');
            return;
        }

        const now = Date.now();
        const record: BuyApprovalLog = {
            id: createLocalId(),
            item: item.slice(0, BUY_APPROVAL_ITEM_LIMIT),
            price: Math.min(price, BUY_APPROVAL_PRICE_MAX),
            reasons: reasons.slice(0, BUY_APPROVAL_REASON_LIMIT),
            alternative: draft.alternative.trim().slice(0, BUY_APPROVAL_ALTERNATIVE_LIMIT) || undefined,
            images: draft.images.slice(0, BUY_APPROVAL_IMAGE_LIMIT),
            charId: draftChar.id,
            charName: draftChar.name,
            createdAt: now,
            updatedAt: now,
        };

        setSaving(true);
        try {
            await DB.saveBuyApproval(record);
        } catch (failure) {
            console.warn('[买了吗] 保存审批单失败', failure);
            addToast('审批单没存上', 'error');
            setSaving(false);
            return;
        }
        setSaving(false);
        setDraft(null);
        setView({ kind: 'detail', id: record.id });
        await reload();
        void runApproval(record);
    };

    const remove = async (record: BuyApprovalLog) => {
        const ok = await requestConfirm({
            title: `删除「${record.item || '这张审批单'}」？`,
            message: '这张审批单和角色的结论会一起删掉。',
            confirmText: '删除',
            variant: 'danger',
        });
        if (!ok) return;
        try {
            await DB.deleteBuyApproval(record.id);
            if (view.kind === 'detail' && view.id === record.id) setView({ kind: 'list' });
            await reload();
            addToast('已删除', 'success');
        } catch (failure) {
            console.warn('[买了吗] 删除失败', failure);
            addToast('没删掉', 'error');
        }
    };

    const header = (title: string, extra?: React.ReactNode) => (
        <div
            className="bg-white/70 backdrop-blur-md border-b border-white/40 shrink-0 sticky top-0 z-10"
            style={{ paddingTop: 'var(--chrome-top)' }}
        >
            <div className="flex items-center gap-2 px-4 py-3">
                <BackButton
                    onClick={() => {
                        if (view.kind === 'form') {
                            setDraft(null);
                            setPickerOpen(false);
                            setView({ kind: 'list' });
                            return;
                        }
                        if (view.kind === 'detail') {
                            backToList();
                            return;
                        }
                        closeApp();
                    }}
                />
                <h1 className="text-xl font-medium text-slate-700 tracking-wide flex-1 truncate">{title}</h1>
                {extra}
            </div>
        </div>
    );

    if (view.kind === 'form' && draft) {
        return (
            <div className="h-full w-full bg-slate-50 flex flex-col text-slate-800">
                {confirmDialog}
                {header('发起审批')}

                <div className="flex-1 overflow-y-auto px-4 py-4 pb-10 space-y-3">
                    {!apiReady(draftChar) && (
                        <div className="rounded-2xl bg-amber-50 border border-amber-200/70 px-4 py-3 flex items-center gap-3">
                            <p className="flex-1 text-xs leading-5 text-amber-800">对话 API 还没配好，提交后审批不了</p>
                            <button
                                type="button"
                                onClick={goApiSettings}
                                className="shrink-0 px-3 py-1.5 rounded-full bg-white text-amber-700 border border-amber-200 text-xs font-bold active:scale-95 transition-transform"
                            >
                                去配置
                            </button>
                        </div>
                    )}

                    <section className="rounded-2xl bg-white border border-white/60 shadow-sm overflow-hidden">
                        <div className="px-4 pt-3.5 pb-2.5">
                            <label className="text-xs font-bold text-slate-400">想买什么</label>
                            <input
                                value={draft.item}
                                onChange={event => patchDraft({ item: event.target.value.slice(0, BUY_APPROVAL_ITEM_LIMIT) })}
                                placeholder="降噪耳机、某双鞋、一次体检…"
                                className="mt-1 w-full bg-transparent text-sm outline-none placeholder:text-slate-300"
                            />
                        </div>
                        <div className="border-t border-slate-100 px-4 py-2.5 flex items-center gap-2">
                            <label className="text-xs font-bold text-slate-400">价格</label>
                            <span className="text-sm font-medium text-slate-500">¥</span>
                            <input
                                value={draft.price}
                                inputMode="decimal"
                                onChange={event => patchDraft({ price: sanitizePrice(event.target.value) })}
                                placeholder="0"
                                className="flex-1 min-w-0 bg-transparent text-sm outline-none placeholder:text-slate-300"
                            />
                        </div>
                    </section>

                    <section className="rounded-2xl bg-white border border-white/60 shadow-sm px-4 py-3">
                        <div className="flex items-baseline justify-between">
                            <label className="text-xs font-bold text-slate-400">买与不买的理由</label>
                            <span className="text-[11px] text-slate-300">{draft.reasons.length}/{BUY_APPROVAL_REASON_LIMIT}</span>
                        </div>
                        <textarea
                            value={draft.reasons}
                            onChange={event => patchDraft({ reasons: event.target.value.slice(0, BUY_APPROVAL_REASON_LIMIT) })}
                            rows={4}
                            placeholder="想买的原因、犹豫的地方都写上：现在缺什么、能用多久、这个月还买了什么…"
                            className="mt-1.5 w-full resize-none bg-transparent text-sm leading-6 outline-none placeholder:text-slate-300"
                        />
                    </section>

                    <section className="rounded-2xl bg-white border border-white/60 shadow-sm px-4 py-3">
                        <div className="flex items-baseline justify-between">
                            <label className="text-xs font-bold text-slate-400">有没有更便宜的替代品（选填）</label>
                            <span className="text-[11px] text-slate-300">{draft.alternative.length}/{BUY_APPROVAL_ALTERNATIVE_LIMIT}</span>
                        </div>
                        <textarea
                            value={draft.alternative}
                            onChange={event => patchDraft({ alternative: event.target.value.slice(0, BUY_APPROVAL_ALTERNATIVE_LIMIT) })}
                            rows={3}
                            placeholder="比如同款二手、平替型号、过一阵再买的折扣价"
                            className="mt-1.5 w-full resize-none bg-transparent text-sm leading-6 outline-none placeholder:text-slate-300"
                        />
                    </section>

                    <section className="rounded-2xl bg-white border border-white/60 shadow-sm px-4 py-3 space-y-2">
                        <div className="flex items-baseline justify-between">
                            <label className="text-xs font-bold text-slate-400">图片（选填）</label>
                            <span className="text-[11px] text-slate-300">{draft.images.length}/{BUY_APPROVAL_IMAGE_LIMIT}</span>
                        </div>
                        <input
                            ref={fileInputRef}
                            type="file"
                            accept="image/*"
                            multiple
                            className="hidden"
                            onChange={pickImages}
                        />
                        <div className="flex flex-wrap gap-2">
                            {draft.images.map((url, index) => (
                                <div key={`${index}-${url.slice(-12)}`} className="relative w-20 h-20 rounded-xl overflow-hidden bg-slate-100">
                                    <TokenImg value={url} alt={`第 ${index + 1} 张图`} className="w-full h-full object-cover" />
                                    <button
                                        type="button"
                                        onClick={() => removeImage(index)}
                                        aria-label={`删掉第 ${index + 1} 张图`}
                                        className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/50 text-white flex items-center justify-center active:scale-90"
                                    >
                                        <X size={11} weight="bold" />
                                    </button>
                                </div>
                            ))}
                            {draft.images.length < BUY_APPROVAL_IMAGE_LIMIT && (
                                <button
                                    type="button"
                                    onClick={() => fileInputRef.current?.click()}
                                    aria-label="添加图片"
                                    className="w-20 h-20 rounded-xl border border-dashed border-slate-200 text-slate-300 flex items-center justify-center active:scale-95 transition-transform"
                                >
                                    <Plus size={20} weight="bold" />
                                </button>
                            )}
                        </div>
                        <p className="text-[11px] text-slate-300">截图、商品页、购物车都能传；配了识图会先读图再判断。</p>
                    </section>

                    <section className="rounded-2xl bg-white border border-white/60 shadow-sm overflow-hidden">
                        <button
                            type="button"
                            onClick={() => setPickerOpen(open => !open)}
                            disabled={characters.length === 0}
                            className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-slate-50 disabled:opacity-60"
                        >
                            <span className="text-xs font-bold text-slate-400 shrink-0">选择审批角色</span>
                            {draftChar ? (
                                <>
                                    <span className="w-7 h-7 rounded-full overflow-hidden bg-slate-100 shrink-0">
                                        {draftChar.avatar && (
                                            <TokenImg value={draftChar.avatar} alt={draftChar.name} className="w-full h-full object-cover" />
                                        )}
                                    </span>
                                    <span className="flex-1 min-w-0 text-sm font-medium truncate">{draftChar.name}</span>
                                </>
                            ) : (
                                <span className="flex-1 text-sm text-slate-400">还没有角色</span>
                            )}
                            <CaretRight
                                size={14}
                                className={`text-slate-300 transition-transform ${pickerOpen ? 'rotate-90' : ''}`}
                            />
                        </button>
                        {pickerOpen && characters.length > 0 && (
                            <div className="max-h-64 overflow-y-auto border-t border-slate-100">
                                {characters.map(char => (
                                    <button
                                        key={char.id}
                                        type="button"
                                        onClick={() => { patchDraft({ charId: char.id }); setPickerOpen(false); }}
                                        className={`w-full flex items-center gap-3 px-4 py-2.5 text-left active:bg-slate-50 ${char.id === draftChar?.id ? 'bg-primary/5' : ''}`}
                                    >
                                        <span className="w-8 h-8 rounded-full overflow-hidden bg-slate-100 shrink-0">
                                            {char.avatar && (
                                                <TokenImg value={char.avatar} alt={char.name} className="w-full h-full object-cover" />
                                            )}
                                        </span>
                                        <span className={`flex-1 min-w-0 text-sm truncate ${char.id === draftChar?.id ? 'text-primary font-medium' : ''}`}>
                                            {char.name}
                                        </span>
                                    </button>
                                ))}
                            </div>
                        )}
                    </section>

                    <button
                        type="button"
                        onClick={submit}
                        disabled={saving || !draftChar}
                        className="w-full py-3 rounded-2xl bg-primary text-white text-sm font-bold shadow-sm active:scale-[0.99] transition-transform disabled:opacity-50"
                    >
                        {saving ? '正在提交…' : '提交审批'}
                    </button>
                </div>
            </div>
        );
    }

    if (view.kind === 'detail' && viewing) {
        const busy = approvingId === viewing.id;
        return (
            <div className="h-full w-full bg-slate-50 flex flex-col text-slate-800">
                {confirmDialog}
                {header('审批详情', (
                    <button
                        type="button"
                        onClick={() => remove(viewing)}
                        aria-label="删除这张审批单"
                        className="w-9 h-9 rounded-full text-slate-400 flex items-center justify-center active:scale-95 transition-transform"
                    >
                        <Trash size={17} />
                    </button>
                ))}

                <div className="flex-1 overflow-y-auto px-4 py-4 pb-10 space-y-3">
                    <section className="rounded-2xl bg-white border border-white/60 shadow-sm px-4 py-3 space-y-1.5">
                        <div className="flex items-start gap-2">
                            <p className="flex-1 min-w-0 text-sm font-medium break-words">{viewing.item}</p>
                            <VerdictTag verdict={viewing.verdict} />
                        </div>
                        <p className="text-sm font-bold text-slate-600">{formatCny(viewing.price)}</p>
                        <p className="text-[11px] text-slate-300">{formatWhen(viewing.createdAt)}</p>
                    </section>

                    {viewing.images && viewing.images.length > 0 && (
                        <section className="rounded-2xl bg-white border border-white/60 shadow-sm p-2">
                            <div className="flex gap-2 overflow-x-auto">
                                {viewing.images.map((url, index) => (
                                    <div key={`${index}-${url.slice(-12)}`} className="w-24 h-24 shrink-0 rounded-xl overflow-hidden bg-slate-100">
                                        <TokenImg value={url} alt={`第 ${index + 1} 张图`} className="w-full h-full object-cover" />
                                    </div>
                                ))}
                            </div>
                        </section>
                    )}

                    <section className="rounded-2xl bg-white border border-white/60 shadow-sm px-4 py-3 space-y-1">
                        <p className="text-xs font-bold text-slate-400">买与不买的理由</p>
                        <p className="text-sm leading-6 text-slate-600 whitespace-pre-wrap break-words">{viewing.reasons}</p>
                    </section>

                    {viewing.alternative && (
                        <section className="rounded-2xl bg-white border border-white/60 shadow-sm px-4 py-3 space-y-1">
                            <p className="text-xs font-bold text-slate-400">更便宜的替代品</p>
                            <p className="text-sm leading-6 text-slate-600 whitespace-pre-wrap break-words">{viewing.alternative}</p>
                        </section>
                    )}

                    <section className={`rounded-2xl border shadow-sm px-4 py-3 space-y-2 ${
                        viewing.verdict === 'approved'
                            ? 'bg-emerald-50/70 border-emerald-200/70'
                            : viewing.verdict === 'rejected'
                                ? 'bg-rose-50/70 border-rose-200/70'
                                : 'bg-white border-white/60'
                    }`}>
                        <div className="flex items-center gap-2">
                            <span className="w-7 h-7 rounded-full overflow-hidden bg-white/70 shrink-0">
                                <CharacterAvatar charId={viewing.charId} name={viewing.charName} />
                            </span>
                            <span className="flex-1 min-w-0 text-xs font-bold text-slate-500 truncate">{viewing.charName} 的审批</span>
                            {busy && <span className="text-[11px] text-slate-400">正在审批…</span>}
                        </div>
                        {viewing.comment ? (
                            <p className="text-sm leading-6 text-slate-700 whitespace-pre-wrap break-words">{viewing.comment}</p>
                        ) : (
                            <p className="text-xs leading-5 text-slate-400">
                                {busy ? '正在读理由，稍等一下' : '还没有结论。可以重新发起一次审批。'}
                            </p>
                        )}
                        {approvalError && (
                            <p className="text-xs leading-5 text-rose-600 break-words">{approvalError}</p>
                        )}
                        <div className="flex items-center gap-2 pt-0.5">
                            <button
                                type="button"
                                onClick={() => void runApproval(viewing)}
                                disabled={busy}
                                className="px-3 py-1.5 rounded-full bg-white border border-slate-200 text-xs font-bold text-slate-600 flex items-center gap-1.5 active:scale-95 transition-transform disabled:opacity-50"
                            >
                                <ArrowsClockwise size={13} weight="bold" />
                                {viewing.comment ? '重新审批' : busy ? '审批中' : '开始审批'}
                            </button>
                            {busy && (
                                <button
                                    type="button"
                                    onClick={() => { abortRef.current?.abort(); abortRef.current = null; setApprovingId(null); }}
                                    className="px-3 py-1.5 rounded-full bg-white border border-slate-200 text-xs font-bold text-slate-500 active:scale-95 transition-transform"
                                >
                                    取消
                                </button>
                            )}
                        </div>
                    </section>
                </div>
            </div>
        );
    }

    if (view.kind === 'detail' && records !== null && !viewing) {
        // 记录被删或读不出来：退回列表，别停在一个空详情页上。
        return (
            <div className="h-full w-full bg-slate-50 flex flex-col text-slate-800">
                {header('审批详情')}
                <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
                    <span className="text-sm text-slate-400">这张审批单不在了</span>
                    <button
                        type="button"
                        onClick={backToList}
                        className="px-4 py-2 rounded-full bg-white border border-slate-200 text-xs font-bold text-slate-600 active:scale-95 transition-transform"
                    >
                        回到审批历史
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="h-full w-full bg-slate-50 flex flex-col text-slate-800">
            {confirmDialog}
            {header('买了吗')}

            <div className="flex-1 overflow-y-auto px-4 py-4 pb-10 space-y-3">
                <button
                    type="button"
                    onClick={openForm}
                    className="w-full py-3.5 rounded-2xl bg-primary text-white text-sm font-bold shadow-sm active:scale-[0.99] transition-transform flex items-center justify-center gap-2"
                >
                    <Plus size={18} weight="bold" />
                    发起审批
                </button>

                {records === null ? null : records.length === 0 ? (
                    <div className="rounded-2xl bg-white border border-white/60 shadow-sm h-52 flex flex-col items-center justify-center gap-2 px-6 text-center">
                        <span className="text-sm text-slate-400">想买什么、为什么想买，交给 TA 看一眼</span>
                        <span className="text-[11px] text-slate-300">审批结果只留在这里，不进聊天也不进记忆</span>
                    </div>
                ) : (
                    records.map(record => (
                        <button
                            key={record.id}
                            type="button"
                            onClick={() => { setApprovalError(null); setView({ kind: 'detail', id: record.id }); }}
                            className="w-full text-left rounded-2xl bg-white border border-white/60 shadow-sm px-4 py-3 space-y-2 active:scale-[0.995] transition-transform"
                        >
                            <div className="flex items-start gap-2">
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm font-medium truncate">{record.item}</p>
                                    <p className="text-xs text-slate-400 mt-0.5">{formatCny(record.price)} · {record.charName}</p>
                                </div>
                                <VerdictTag verdict={record.verdict} />
                            </div>
                            {record.comment && (
                                <p
                                    className="text-xs leading-5 text-slate-500"
                                    style={{ display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden' }}
                                >
                                    {record.comment}
                                </p>
                            )}
                            <p className="text-[11px] text-slate-300">{formatWhen(record.createdAt)}</p>
                        </button>
                    ))
                )}
            </div>
        </div>
    );
};

/** 详情页顶上的审批人头像：记录里只存了 id 与名字，角色被删时退回首字母。 */
const CharacterAvatar: React.FC<{ charId: string; name: string }> = ({ charId, name }) => {
    const { characters } = useOS();
    const char = characters.find(item => item.id === charId);
    if (char?.avatar) return <TokenImg value={char.avatar} alt={name} className="w-full h-full object-cover" />;
    return <span className="w-full h-full flex items-center justify-center text-[11px] text-slate-400">{name.slice(0, 1)}</span>;
};

export default BuyApprovalApp;
