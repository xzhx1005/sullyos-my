import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useOS } from '../context/OSContext';
import { AppID, CharacterProfile } from '../types';
import { DB } from '../utils/db';
import { createLocalId } from '../utils/localId.js';
import BackButton from '../components/os/BackButton';
import Checkbox from '../components/os/Checkbox';
import TokenImg from '../components/os/TokenImg';
import { appShortcutLaunch } from '../utils/appShortcutLaunch';
import { requestSettingsFocus } from '../utils/settingsNavigation';
import { useModalOpenMarker } from '../utils/modalOpenMarker';
import { resolveCharacterUser } from '../utils/userPersona';
import {
    generateChatImage,
    imageValueToBlob,
    isImageGenApiReady,
    persistGeneratedImage,
    pickCharacterReferenceImages,
} from '../utils/chatImageGen';
import {
    PHOTO_STUDIO_REQUEST_LIMIT,
    generatePhotoStudioScene,
    isPhotoStudioTextApiReady,
} from '../utils/photoStudio';

/** 这次实际带上了哪些参考图。 */
type ReferenceKind = '两张' | '角色' | '用户' | '无';

interface StudioResult {
    token: string;
    charName: string;
    reference: ReferenceKind;
}

const REFERENCE_TEXT: Record<ReferenceKind, string> = {
    两张: '已按你们两个人的样子画',
    角色: '已按 TA 的样子画',
    用户: '已按你的样子画',
    无: '这次没有参考图，按文字描述画',
};

/**
 * 照相馆：选一个角色、写下想拍的照片 → 先由主对话 API 写成画面描述（参考词），
 * 再交给聊天生图同一套接口出图，图直接进该角色的相册。
 *
 * 不写回聊天、不进记忆，也不在 App 内另存一份相册（相册入口直接打开相册 App）。
 */
const PhotoStudioApp: React.FC = () => {
    const { closeApp, characters, activeCharacterId, userProfile, apiConfig, addToast, openApp } = useOS();

    const [charId, setCharId] = useState<string>(() => (
        characters.find(char => char.id === activeCharacterId)?.id || characters[0]?.id || ''
    ));
    const [pickerOpen, setPickerOpen] = useState(false);
    const [request, setRequest] = useState('');
    const [withUser, setWithUser] = useState(false);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<StudioResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [fullscreen, setFullscreen] = useState(false);
    const abortRef = useRef<AbortController | null>(null);

    // 全屏看图时压住悬浮球和它的点击（docs/ui-conventions.md「弹窗」）。
    useModalOpenMarker(fullscreen);

    const selected = useMemo(
        () => characters.find(char => char.id === charId) || characters[0] || null,
        [characters, charId],
    );

    const imageGenReady = isImageGenApiReady(apiConfig.imageGenApi);
    const textApiReady = isPhotoStudioTextApiReady(apiConfig);
    const apiReady = imageGenReady && textApiReady;
    const userReferenceValue = userProfile.imageGenReference;
    const userReferenceReady = Boolean(userReferenceValue);

    // 选中的角色被删掉时退回第一个，避免表单停在一个不存在的角色上。
    useEffect(() => {
        if (selected && selected.id !== charId) setCharId(selected.id);
        if (withUser && !userReferenceReady) setWithUser(false);
    }, [selected, charId, withUser, userReferenceReady]);

    // 离开 App 时中止还在跑的请求，避免后台继续扣费。
    useEffect(() => () => { abortRef.current?.abort(); }, []);

    const goApiSettings = () => {
        requestSettingsFocus('api');
        openApp(AppID.Settings);
    };

    const openAlbum = () => {
        if (selected) {
            appShortcutLaunch.request({ appId: AppID.Gallery, characterId: selected.id, targetName: selected.name });
        }
        openApp(AppID.Gallery);
    };

    const cancel = () => {
        abortRef.current?.abort();
        abortRef.current = null;
        setBusy(false);
    };

    const generate = async () => {
        if (busy || !selected) return;
        const wanted = request.trim();
        if (!wanted) {
            addToast('先写下想拍什么', 'error');
            return;
        }
        if (!apiReady) {
            goApiSettings();
            return;
        }

        const controller = new AbortController();
        abortRef.current = controller;
        setBusy(true);
        setError(null);

        const character: CharacterProfile = selected;
        const withUserThisTime = withUser && userReferenceReady;

        try {
            const user = resolveCharacterUser(userProfile, character);
            const scene = await generatePhotoStudioScene({
                apiConfig,
                char: character,
                user,
                request: wanted,
                withUser: withUserThisTime,
                signal: controller.signal,
            });
            if (controller.signal.aborted) return;

            const charReferenceValue = pickCharacterReferenceImages(character)[0];
            const charReference = charReferenceValue ? await imageValueToBlob(charReferenceValue) : null;
            const userReference = withUserThisTime && userReferenceValue
                ? await imageValueToBlob(userReferenceValue)
                : null;
            if (controller.signal.aborted) return;

            const blob = await generateChatImage({
                config: apiConfig.imageGenApi!,
                prompt: scene,
                stylePrompt: apiConfig.imageGenApi!.prompt,
                reference: charReference,
                userReference,
                signal: controller.signal,
            });
            const token = await persistGeneratedImage(blob);
            const reference: ReferenceKind = charReference && userReference
                ? '两张'
                : charReference ? '角色' : userReference ? '用户' : '无';

            setResult({ token, charName: character.name, reference });

            try {
                await DB.saveGalleryImage({
                    id: createLocalId(),
                    charId: character.id,
                    url: token,
                    timestamp: Date.now(),
                });
                addToast(`已存进${character.name}的相册`, 'success');
            } catch (saveError) {
                console.warn('[照相馆] 图片存进相册失败', saveError);
                addToast('图已经画好了，但没存进相册', 'error');
            }
        } catch (failure: any) {
            if (controller.signal.aborted) return;
            setError(String(failure?.message || '这次没有画成，可以再试一次'));
        } finally {
            if (abortRef.current === controller) abortRef.current = null;
            setBusy(false);
        }
    };

    return (
        <div className="h-full w-full bg-slate-50 flex flex-col text-slate-800">
            <div
                className="bg-white/70 backdrop-blur-md border-b border-white/40 shrink-0 sticky top-0 z-10"
                style={{ paddingTop: 'var(--chrome-top)' }}
            >
                <div className="flex items-center gap-2 px-4 py-3">
                    <BackButton onClick={closeApp} />
                    <h1 className="text-xl font-medium text-slate-700 tracking-wide flex-1">照相馆</h1>
                    <button
                        type="button"
                        onClick={openAlbum}
                        className="px-3 py-1.5 rounded-full bg-white/80 border border-white/70 text-xs font-bold text-slate-600 active:scale-95 transition-transform"
                    >
                        相册
                    </button>
                </div>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-4 pb-8 space-y-3">
                {!apiReady && (
                    <div className="rounded-2xl bg-amber-50 border border-amber-200/70 px-4 py-3 flex items-center gap-3">
                        <p className="flex-1 text-xs leading-5 text-amber-800">
                            {imageGenReady ? '对话 API 还没配好' : '生图接口还没接入'}
                        </p>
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
                    <button
                        type="button"
                        onClick={() => setPickerOpen(open => !open)}
                        disabled={characters.length === 0}
                        className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-slate-50 disabled:opacity-60"
                    >
                        {selected ? (
                            <>
                                <span className="w-8 h-8 rounded-full overflow-hidden bg-slate-100 shrink-0">
                                    {selected.avatar && (
                                        <TokenImg value={selected.avatar} alt={selected.name} className="w-full h-full object-cover" />
                                    )}
                                </span>
                                <span className="flex-1 min-w-0 text-sm font-medium truncate">{selected.name}</span>
                            </>
                        ) : (
                            <span className="flex-1 text-sm text-slate-400">还没有角色</span>
                        )}
                        <svg
                            xmlns="http://www.w3.org/2000/svg"
                            fill="none"
                            viewBox="0 0 24 24"
                            strokeWidth={2}
                            stroke="currentColor"
                            className={`w-4 h-4 text-slate-400 transition-transform ${pickerOpen ? 'rotate-180' : ''}`}
                        >
                            <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
                        </svg>
                    </button>

                    {pickerOpen && characters.length > 0 && (
                        <div className="max-h-64 overflow-y-auto border-t border-slate-100">
                            {characters.map(char => (
                                <button
                                    key={char.id}
                                    type="button"
                                    onClick={() => { setCharId(char.id); setPickerOpen(false); }}
                                    className={`w-full flex items-center gap-3 px-4 py-2.5 text-left active:bg-slate-50 ${char.id === selected?.id ? 'bg-primary/5' : ''}`}
                                >
                                    <span className="w-8 h-8 rounded-full overflow-hidden bg-slate-100 shrink-0">
                                        {char.avatar && (
                                            <TokenImg value={char.avatar} alt={char.name} className="w-full h-full object-cover" />
                                        )}
                                    </span>
                                    <span className={`flex-1 min-w-0 text-sm truncate ${char.id === selected?.id ? 'text-primary font-medium' : ''}`}>
                                        {char.name}
                                    </span>
                                </button>
                            ))}
                        </div>
                    )}

                    <div className="border-t border-slate-100 px-4 py-2.5">
                        <Checkbox
                            checked={withUser}
                            disabled={!userReferenceReady}
                            onChange={next => setWithUser(next)}
                            label={(
                                <span className="text-sm text-slate-600">
                                    画面里有我
                                    {!userReferenceReady && <span className="ml-2 text-[11px] text-slate-400">档案里还没有你的参考图</span>}
                                </span>
                            )}
                        />
                    </div>
                </section>

                <section className="rounded-2xl bg-white border border-white/60 shadow-sm">
                    <textarea
                        value={request}
                        onChange={event => setRequest(event.target.value.slice(0, PHOTO_STUDIO_REQUEST_LIMIT))}
                        rows={6}
                        placeholder="傍晚的海边，白衬衫，回头笑，逆光，胶片质感"
                        className="w-full resize-none bg-transparent px-4 py-3 text-sm leading-6 outline-none placeholder:text-slate-300"
                    />
                </section>

                {busy ? (
                    <button
                        type="button"
                        onClick={cancel}
                        className="w-full py-3 rounded-2xl bg-white border border-slate-200 text-sm font-bold text-slate-600 active:scale-[0.99] transition-transform"
                    >
                        取消这次生成
                    </button>
                ) : (
                    <button
                        type="button"
                        onClick={generate}
                        disabled={!selected}
                        className="w-full py-3 rounded-2xl bg-primary text-white text-sm font-bold shadow-sm active:scale-[0.99] transition-transform disabled:opacity-50"
                    >
                        生成照片
                    </button>
                )}

                <section className="rounded-2xl bg-white border border-white/60 shadow-sm overflow-hidden">
                    {result ? (
                        <>
                            <button
                                type="button"
                                onClick={() => setFullscreen(true)}
                                className="block w-full"
                                aria-label="查看大图"
                            >
                                <TokenImg
                                    value={result.token}
                                    alt={`${result.charName}的照片`}
                                    className="w-full max-h-[60vh] object-contain bg-slate-100"
                                />
                            </button>
                            <div className="px-4 py-2.5 flex items-center justify-between gap-2">
                                <span className="text-[11px] text-slate-400">{REFERENCE_TEXT[result.reference]}</span>
                                <button
                                    type="button"
                                    onClick={openAlbum}
                                    className="text-[11px] font-bold text-primary active:opacity-70"
                                >
                                    去相册
                                </button>
                            </div>
                        </>
                    ) : (
                        <div className="h-48 flex flex-col items-center justify-center gap-2 text-center px-6">
                            <span className="text-sm text-slate-400">{busy ? '正在画，这需要一会儿' : '画好的照片会出现在这里，并存入角色相册'}</span>
                        </div>
                    )}
                </section>

                {error && (
                    <div className="rounded-2xl bg-rose-50 border border-rose-200/70 px-4 py-3 space-y-2">
                        <p className="text-xs leading-5 text-rose-700 break-words">{error}</p>
                        <button
                            type="button"
                            onClick={generate}
                            className="px-3 py-1.5 rounded-full bg-primary text-white text-xs font-bold active:scale-95 transition-transform"
                        >
                            再试一次
                        </button>
                    </div>
                )}
            </div>

            {fullscreen && result && (
                <div
                    className="fixed inset-0 z-[80] bg-black/80 flex items-center justify-center p-4"
                    onClick={() => setFullscreen(false)}
                    role="button"
                    aria-label="关闭大图"
                >
                    <TokenImg value={result.token} alt={`${result.charName}的照片`} className="max-w-full max-h-full object-contain" />
                </div>
            )}
        </div>
    );
};

export default PhotoStudioApp;
