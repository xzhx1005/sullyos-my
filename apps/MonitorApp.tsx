import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useOS } from '../context/OSContext';
import { AppID, type DailySchedule, type MonitorEmptyPeriod, type MonitorLocation, type MonitorPresence, type MonitorRecord, type MonitorRoom, type MonitorSettings } from '../types';
import { DB } from '../utils/db';
import { createLocalId } from '../utils/localId.js';
import BackButton from '../components/os/BackButton';
import Switch from '../components/os/Switch';
import TokenImg from '../components/os/TokenImg';
import Modal from '../components/os/Modal';
import MonitorApiSettingsModal from '../components/monitor/MonitorApiSettingsModal';
import MonitorRoomEditor from '../components/monitor/MonitorRoomEditor';
import { useConfirmDialog } from '../hooks/useConfirmDialog';
import { useModalOpenMarker } from '../utils/modalOpenMarker';
import { requestSettingsFocus } from '../utils/settingsNavigation';
import { getDailyScheduleForChar } from '../utils/dailySchedule';
import { isImageGenApiReady } from '../utils/chatImageGen';
import {
    DEFAULT_MONITOR_SETTINGS,
    buildMonitorSharePayload,
    captureMonitorShot,
    createMonitorRecordBase,
    findLastRoomScene,
    formatMonitorCamLabel,
    generateMonitorEmptyRoomPair,
    getMonitorEmptyPeriod,
    getMonitorSlotWindowAt,
    hasMonitorEmptyImage,
    isMonitorRecordInSlotWindow,
    normalizeMonitorSettings,
    resolveMonitorEmptyImage,
    requestMonitorTalk,
    resynthesizeMonitorTalk,
    resolvePresenceForRooms,
    resolveTargetRoom,
} from '../utils/monitor';

type Tab = 'live' | 'replay' | 'settings';
type ReshootPresence = 'char' | 'both';

const PRESENCE_LABEL: Record<MonitorPresence, string> = { empty: '空房', char: '角色', both: '角色 + 我' };
const PRESENCE_SOURCE_LABEL: Record<string, string> = {
    schedule: '日程匹配',
    default: '默认房间',
    fallback: '兜底房间',
    empty: '无人',
};

const formatCaptureSentence = (roomName: string, summary: string): string => {
    const body = summary.trim() || '一张新的画面';
    const sentence = `在${roomName}拍到了${body}`;
    return /[。！？!?…]$/.test(sentence) ? sentence : `${sentence}。`;
};

const formatTime = (timestamp: number): string => {
    const date = new Date(timestamp);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/**
 * 监控 App：多地点房间摄像头。
 *
 * 首页按当前日程判断角色在哪个房间，「刷新抓拍」只在那个房间生成一张单张抓拍；
 * 其余房间保持空房画面。进入房间可以打字对讲，或手动重拍（选角色 / 角色+我、填额外要求，生成单张替换最近画面）；
 * 回放页按房间 / 日期翻看记录，可看大图、分享到聊天、存进相册或删除；
 * 设置页管理地点房间、默认房间、参考图上限与监控独立 API。
 */
const MonitorApp: React.FC = () => {
    const { closeApp, characters, activeCharacterId, setActiveCharacterId, userProfile, apiConfig, addToast, openApp } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });

    const [tab, setTab] = useState<Tab>('live');
    const [locations, setLocations] = useState<MonitorLocation[]>([]);
    const [rooms, setRooms] = useState<MonitorRoom[]>([]);
    const [records, setRecords] = useState<MonitorRecord[]>([]);
    const [settings, setSettings] = useState<MonitorSettings>(DEFAULT_MONITOR_SETTINGS);
    const [loaded, setLoaded] = useState(false);
    const [schedule, setSchedule] = useState<DailySchedule | null>(null);
    const [scheduleLoaded, setScheduleLoaded] = useState(false);

    const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
    const [apiModalOpen, setApiModalOpen] = useState(false);
    const [roomEditor, setRoomEditor] = useState<{ open: boolean; initial: MonitorRoom | null }>({ open: false, initial: null });

    const [nowTick, setNowTick] = useState(() => Date.now());
    const [emptyGenBusy, setEmptyGenBusy] = useState<Record<string, boolean>>({});
    const [emptyErrors, setEmptyErrors] = useState<Record<string, string>>({});
    const emptyGenRef = useRef<Set<string>>(new Set());

    const [capturingRoomId, setCapturingRoomId] = useState<string | null>(null);
    const [captureErrors, setCaptureErrors] = useState<Record<string, string>>({});
    const [homeBusy, setHomeBusy] = useState(false);
    const [homeError, setHomeError] = useState<string | null>(null);
    const [reshootPresence, setReshootPresence] = useState<ReshootPresence>('char');
    const [reshootExtra, setReshootExtra] = useState('');
    const [charPickerOpen, setCharPickerOpen] = useState(false);
    const [resultNotice, setResultNotice] = useState<{ roomName: string; summary: string } | null>(null);

    const [talkInput, setTalkInput] = useState('');
    const [talkBusy, setTalkBusy] = useState(false);
    const [talkError, setTalkError] = useState<string | null>(null);

    const [fullscreenImage, setFullscreenImage] = useState<string | null>(null);
    const [shareTarget, setShareTarget] = useState<MonitorRecord | null>(null);
    const [shareExposed, setShareExposed] = useState(true);
    const [shareBusy, setShareBusy] = useState(false);
    const [replayRoomFilter, setReplayRoomFilter] = useState<string>('all');
    const [replayDateFilter, setReplayDateFilter] = useState<string>('all');
    const [replayDetailId, setReplayDetailId] = useState<string | null>(null);
    const [replayPlayingId, setReplayPlayingId] = useState<string | null>(null);

    const [newLocationName, setNewLocationName] = useState('');
    const [newLocationBusy, setNewLocationBusy] = useState(false);

    const abortRef = useRef<AbortController | null>(null);
    const homeRunIdRef = useRef(0);
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const playingKeyRef = useRef<string | null>(null);
    const talkListRef = useRef<HTMLDivElement | null>(null);

    useModalOpenMarker(Boolean(fullscreenImage) || Boolean(resultNotice));

    const activeChar = useMemo(
        () => characters.find(char => char.id === activeCharacterId) || characters[0] || null,
        [characters, activeCharacterId],
    );
    const emptyPeriod: MonitorEmptyPeriod = getMonitorEmptyPeriod(activeChar, new Date(nowTick));
    const emptyImageOf = useCallback(
        (room: Pick<MonitorRoom, 'emptyImage' | 'emptyImageDay' | 'emptyImageNight'>) => resolveMonitorEmptyImage(room, emptyPeriod),
        [emptyPeriod],
    );

    // 跨过昼夜分界或回到前台时刷新空房图选择。
    useEffect(() => {
        const refresh = () => setNowTick(Date.now());
        const timer = window.setInterval(refresh, 60_000);
        const onVisibility = () => { if (document.visibilityState === 'visible') refresh(); };
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, []);

    // addToast 每次 OSContext 渲染都会换新引用，不能放进 reloadAll 依赖里，
    // 否则整个监控页会反复重读数据库并刷新状态（正在填写的房间表单也会被重置）。
    const addToastRef = useRef(addToast);
    addToastRef.current = addToast;

    const reloadAll = useCallback(async () => {
        try {
            const [locs, rms, recs, st] = await Promise.all([
                DB.getMonitorLocations(),
                DB.getMonitorRooms(),
                DB.getMonitorRecords(),
                DB.getMonitorSettings(),
            ]);
            setLocations([...locs].sort((a, b) => a.order - b.order));
            setRooms([...rms].sort((a, b) => a.order - b.order));
            setRecords([...recs].sort((a, b) => b.capturedAt - a.capturedAt));
            setSettings(normalizeMonitorSettings(st));
        } catch (error) {
            console.warn('[监控] 读取数据失败', error);
            addToastRef.current('监控数据没读出来', 'error');
        } finally {
            setLoaded(true);
        }
    }, []);

    useEffect(() => { void reloadAll(); }, [reloadAll]);

    useEffect(() => {
        const el = talkListRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [records.length, selectedRoomId, replayDetailId, talkBusy]);

    // 离开 App 时中止还在跑的抓拍 / 对讲，避免后台继续扣费。
    useEffect(() => () => {
        abortRef.current?.abort();
        audioRef.current?.pause();
    }, []);

    // 按当前角色读取当日日程（角色时区）。
    useEffect(() => {
        if (!activeChar) { setSchedule(null); setScheduleLoaded(true); return; }
        let cancelled = false;
        setSchedule(null);
        setScheduleLoaded(false);
        getDailyScheduleForChar(activeChar)
            .then(result => { if (!cancelled) setSchedule(result); })
            .catch(() => { if (!cancelled) setSchedule(null); })
            .finally(() => { if (!cancelled) setScheduleLoaded(true); });
        return () => { cancelled = true; };
    }, [activeChar?.id, activeChar?.customTimezoneEnabled, activeChar?.customTimezone]);

    const presenceMap = useMemo(
        () => resolvePresenceForRooms(rooms, schedule, activeChar, settings),
        [rooms, schedule, activeChar, settings],
    );

    const targetRoom = useMemo(
        () => resolveTargetRoom(rooms, schedule, activeChar, settings),
        [rooms, schedule, activeChar, settings],
    );

    const locationById = useMemo(() => new Map(locations.map(location => [location.id, location])), [locations]);

    const camLabelById = useMemo(() => {
        const sorted = [...rooms].sort((a, b) => a.order - b.order);
        return new Map(sorted.map((room, index) => [room.id, formatMonitorCamLabel(index)]));
    }, [rooms]);

    const charRecords = useMemo(
        () => records.filter(record => !activeChar || record.charId === activeChar.id),
        [records, activeChar],
    );

    // 过了当前日程时段后，实时监控里的照片与对讲都清空，历史只留在回放中。
    const currentSlotWindow = useMemo(
        () => getMonitorSlotWindowAt(schedule?.slots, activeChar, nowTick),
        [schedule, activeChar, nowTick],
    );

    const slotKeyOfRecord = useCallback((record: MonitorRecord): string => {
        if (record.slotKey) return record.slotKey;
        if (schedule && activeChar && record.dateKey === schedule.date) {
            return getMonitorSlotWindowAt(schedule.slots, activeChar, record.capturedAt).key;
        }
        return `${record.dateKey}|legacy`;
    }, [schedule, activeChar]);

    const liveCharRecords = useMemo(
        () => charRecords.filter(record => isMonitorRecordInSlotWindow(record, currentSlotWindow)),
        [charRecords, currentSlotWindow],
    );

    const latestShotByRoom = useMemo(() => {
        const map = new Map<string, MonitorRecord>();
        for (const record of liveCharRecords) {
            if (record.kind !== 'shot' || !record.imageRef) continue;
            if (!map.has(record.roomId)) map.set(record.roomId, record);
        }
        return map;
    }, [liveCharRecords]);

    const selectedRoom = useMemo(
        () => rooms.find(room => room.id === selectedRoomId) || null,
        [rooms, selectedRoomId],
    );

    const selectedPresence = selectedRoom ? presenceMap[selectedRoom.id]?.presence || 'empty' : 'empty';
    const selectedPresenceSource = selectedRoom ? presenceMap[selectedRoom.id]?.source || 'empty' : 'empty';
    const selectedLatestShot = selectedRoom ? latestShotByRoom.get(selectedRoom.id) || null : null;

    const replayDetail = useMemo(
        () => (replayDetailId ? charRecords.find(record => record.id === replayDetailId) || null : null),
        [charRecords, replayDetailId],
    );
    const replayDetailRoom = useMemo(
        () => (replayDetail ? rooms.find(room => room.id === replayDetail.roomId) || null : null),
        [rooms, replayDetail],
    );

    const goSettingsFocus = (target: 'api' | 'voice') => {
        requestSettingsFocus(target);
        openApp(AppID.Settings);
    };

    const playAudio = useCallback((url: string, key: string) => {
        try {
            audioRef.current?.pause();
            const audio = new Audio(url);
            audioRef.current = audio;
            playingKeyRef.current = key;
            setReplayPlayingId(key);
            audio.onended = () => {
                if (playingKeyRef.current === key) {
                    playingKeyRef.current = null;
                    setReplayPlayingId(null);
                }
            };
            void audio.play().catch(() => {
                if (playingKeyRef.current === key) {
                    playingKeyRef.current = null;
                    setReplayPlayingId(null);
                }
            });
        } catch {
            if (playingKeyRef.current === key) {
                playingKeyRef.current = null;
                setReplayPlayingId(null);
            }
        }
    }, []);

    const patchRoom = useCallback(async (room: MonitorRoom, patch: Partial<MonitorRoom>) => {
        const updated: MonitorRoom = { ...room, ...patch, updatedAt: Date.now() };
        await DB.saveMonitorRoom(updated);
        setRooms(prev => prev.map(item => item.id === updated.id ? updated : item));
        return updated;
    }, []);

    const patchSettings = useCallback(async (patch: Partial<MonitorSettings>) => {
        const next = normalizeMonitorSettings({ ...settings, ...patch });
        setSettings(next);
        await DB.saveMonitorSettings(next);
    }, [settings]);

    const ensureEmptyImage = useCallback(async (room: MonitorRoom): Promise<{ dayToken: string; nightToken?: string } | null> => {
        if (hasMonitorEmptyImage(room)) return null;
        if (!activeChar) return null;
        if (!isImageGenApiReady(apiConfig.imageGenApi)) {
            setEmptyErrors(prev => prev[room.id] ? prev : { ...prev, [room.id]: '生图接口还没接入' });
            return null;
        }
        if (emptyGenRef.current.has(room.id)) return null;
        emptyGenRef.current.add(room.id);
        setEmptyGenBusy(prev => ({ ...prev, [room.id]: true }));
        setEmptyErrors(prev => {
            if (!prev[room.id]) return prev;
            const next = { ...prev };
            delete next[room.id];
            return next;
        });
        try {
            const location = locationById.get(room.locationId) || null;
            const result = await generateMonitorEmptyRoomPair({
                room: { ...room, camLabel: camLabelById.get(room.id) || room.camLabel },
                location,
                char: activeChar,
                apiConfig,
            });
            await patchRoom(room, {
                emptyImage: undefined,
                emptyImageDay: result.dayToken,
                emptyImageNight: result.nightToken,
            });
            if (result.nightError) {
                setEmptyErrors(prev => ({ ...prev, [room.id]: `夜晚画面生成失败：${result.nightError}` }));
            }
            return { dayToken: result.dayToken, nightToken: result.nightToken };
        } catch (error: any) {
            setEmptyErrors(prev => ({ ...prev, [room.id]: String(error?.message || '空房画面生成失败') }));
            return null;
        } finally {
            emptyGenRef.current.delete(room.id);
            setEmptyGenBusy(prev => ({ ...prev, [room.id]: false }));
        }
    }, [activeChar, apiConfig, camLabelById, locationById, patchRoom]);

    // 第一次进入监控页时，为完全还没有空房图的房间自动生成昼夜两张；只有旧单图的留给房间编辑里手动确认。
    useEffect(() => {
        if (tab !== 'live' || !loaded || !activeChar) return;
        for (const room of rooms) {
            if (!hasMonitorEmptyImage(room)) void ensureEmptyImage(room);
        }
    }, [tab, loaded, activeChar, rooms, ensureEmptyImage]);

    const runShot = async (room: MonitorRoom, options: {
        presence: MonitorPresence;
        extraRequirement?: string;
        fromHome?: boolean;
        saveToGallery?: boolean;
    }): Promise<MonitorRecord | null> => {
        if (!activeChar) return null;
        if (!isImageGenApiReady(apiConfig.imageGenApi)) {
            const message = '生图接口还没接入';
            if (options.fromHome) {
                setHomeBusy(false);
                setHomeError(message);
            } else addToast(message, 'error');
            return null;
        }
        const controller = new AbortController();
        abortRef.current = controller;
        if (options.fromHome) {
            setHomeBusy(true);
            setHomeError(null);
        } else {
            setCapturingRoomId(room.id);
            setCaptureErrors(prev => {
                if (!prev[room.id]) return prev;
                const next = { ...prev };
                delete next[room.id];
                return next;
            });
        }
        try {
            const recentMessages = await DB.getRecentMessagesByCharId(activeChar.id, 8).catch(() => []);
            const location = locationById.get(room.locationId) || null;
            const result = await captureMonitorShot({
                char: activeChar,
                userProfile,
                apiConfig,
                room: { ...room, camLabel: camLabelById.get(room.id) || room.camLabel },
                location,
                presence: options.presence,
                schedule,
                settings,
                recentMessages,
                lastScene: findLastRoomScene(liveCharRecords, room.id),
                extraRequirement: options.extraRequirement,
                signal: controller.signal,
            });
            if (controller.signal.aborted) return null;
            const recordBase = createMonitorRecordBase({ id: createLocalId(), char: activeChar, room, location, kind: 'shot', presence: options.presence });
            const record: MonitorRecord = {
                ...recordBase,
                ...(schedule ? { slotKey: getMonitorSlotWindowAt(schedule.slots, activeChar, recordBase.capturedAt).key } : {}),
                imageRef: result.token,
                scene: result.scene,
                text: result.summary,
            };
            await DB.saveMonitorRecord(record);
            setRecords(prev => [record, ...prev].sort((a, b) => b.capturedAt - a.capturedAt));
            if (options.saveToGallery) {
                try {
                    await DB.saveGalleryImage({
                        id: createLocalId(),
                        charId: activeChar.id,
                        url: result.token,
                        timestamp: record.capturedAt,
                    });
                } catch {
                    addToast('画面已生成，但没存进相册', 'error');
                }
            }
            setResultNotice({ roomName: room.name, summary: result.summary });
            return record;
        } catch (error: any) {
            if (controller.signal.aborted) return null;
            const message = String(error?.message || '这次没有抓拍成功，可以再试一次');
            if (options.fromHome) setHomeError(message);
            else setCaptureErrors(prev => ({ ...prev, [room.id]: message }));
            return null;
        } finally {
            if (abortRef.current === controller) abortRef.current = null;
            if (options.fromHome) setHomeBusy(false);
            else setCapturingRoomId(null);
        }
    };

    const refreshCapture = async () => {
        if (!activeChar || homeBusy || capturingRoomId) return;
        if (!rooms.length) {
            addToast('先添加一个监控房间', 'info');
            return;
        }
        const target = resolveTargetRoom(rooms, schedule, activeChar, settings);
        if (!target) return;
        const runId = ++homeRunIdRef.current;
        setHomeBusy(true);
        setHomeError(null);
        let room = target.room;
        if (!hasMonitorEmptyImage(room)) {
            const pair = await ensureEmptyImage(room);
            if (pair) {
                room = { ...room, emptyImage: undefined, emptyImageDay: pair.dayToken, emptyImageNight: pair.nightToken };
            }
        }
        if (homeRunIdRef.current !== runId) {
            setHomeBusy(false);
            return;
        }
        await runShot(room, { presence: 'char', fromHome: true });
    };

    const captureRoomShot = async (room: MonitorRoom) => {
        if (!activeChar || capturingRoomId || homeBusy) return;
        await runShot(room, {
            presence: reshootPresence,
            extraRequirement: reshootExtra.trim() || undefined,
        });
    };

    const cancelCapture = () => {
        homeRunIdRef.current += 1;
        abortRef.current?.abort();
        abortRef.current = null;
        setHomeBusy(false);
        setCapturingRoomId(null);
    };

    const sendTalk = async (room: MonitorRoom) => {
        if (!activeChar || talkBusy) return;
        const latestPresence = latestShotByRoom.get(room.id)?.presence;
        const presence: MonitorPresence = latestPresence === 'both' ? 'both' : reshootPresence;
        const text = talkInput.trim();
        if (!text) {
            addToast('先打字说点什么', 'error');
            return;
        }
        const controller = new AbortController();
        abortRef.current = controller;
        setTalkBusy(true);
        setTalkError(null);
        try {
            const recentMessages = await DB.getRecentMessagesByCharId(activeChar.id, 8).catch(() => []);
            const talkHistory = liveCharRecords
                .filter(item => item.kind === 'talk' && item.roomId === room.id)
                .sort((a, b) => a.capturedAt - b.capturedAt)
                .slice(-6)
                .map(item => ({ userText: item.userText, reply: item.text }));
            const location = locationById.get(room.locationId) || null;
            const result = await requestMonitorTalk({
                char: activeChar,
                userProfile,
                apiConfig,
                room,
                location,
                presence,
                schedule,
                recentMessages,
                lastScene: findLastRoomScene(liveCharRecords, room.id),
                userText: text,
                talkHistory,
                signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            const recordBase = createMonitorRecordBase({ id: createLocalId(), char: activeChar, room, location, kind: 'talk', presence });
            const record: MonitorRecord = {
                ...recordBase,
                ...(schedule ? { slotKey: getMonitorSlotWindowAt(schedule.slots, activeChar, recordBase.capturedAt).key } : {}),
                userText: text,
                text: result.displayText,
                speechText: result.speechText,
                emotion: result.emotion,
            };
            await DB.saveMonitorRecord(record);
            setRecords(prev => [record, ...prev].sort((a, b) => b.capturedAt - a.capturedAt));
            setTalkInput('');
            if (result.audioUrl) playAudio(result.audioUrl, record.id);
            if (result.ttsUnavailable) addToast(result.ttsError || '语音还没配好，可在「设置 → 语音与写歌」配置', 'info');
        } catch (error: any) {
            if (controller.signal.aborted) return;
            setTalkError(String(error?.message || '这次对讲没有成功，可以再试一次'));
        } finally {
            if (abortRef.current === controller) abortRef.current = null;
            setTalkBusy(false);
        }
    };

    const replayTalk = async (record: MonitorRecord) => {
        if (!activeChar) return;
        try {
            const url = await resynthesizeMonitorTalk(record, activeChar, apiConfig);
            if (url) playAudio(url, record.id);
            else addToast('语音还没配好，可在「设置 → 语音与写歌」配置', 'info');
        } catch (error: any) {
            addToast(String(error?.message || '语音合成失败'), 'error');
        }
    };

    const saveToGallery = async (record: MonitorRecord) => {
        if (!record.imageRef) return;
        try {
            await DB.saveGalleryImage({
                id: createLocalId(),
                charId: record.charId,
                url: record.imageRef,
                timestamp: record.capturedAt,
            });
            addToast('已存进相册', 'success');
        } catch {
            addToast('没存进相册', 'error');
        }
    };

    const openShare = (record: MonitorRecord) => {
        setShareTarget(record);
        setShareExposed(true);
    };

    const confirmShare = async () => {
        if (!shareTarget || shareBusy) return;
        setShareBusy(true);
        try {
            const payload = buildMonitorSharePayload(shareTarget, shareExposed);
            await DB.saveMessage({
                charId: shareTarget.charId,
                role: 'user',
                type: 'monitor_card',
                content: payload.content,
                metadata: payload.metadata,
            });
            addToast(shareExposed ? '已分享到聊天 · TA 会知道被看到' : '已分享到聊天 · TA 不知道被看到', 'success');
            setShareTarget(null);
        } catch {
            addToast('分享失败，可以再试一次', 'error');
        } finally {
            setShareBusy(false);
        }
    };

    const deleteRecord = async (record: MonitorRecord) => {
        const ok = await requestConfirm({
            title: '删除这条记录？',
            message: `${record.locationName} · ${record.roomName} 的${record.kind === 'shot' ? '抓拍' : '对讲'}记录会从回放里移除。`,
            confirmText: '删除',
            variant: 'danger',
        });
        if (!ok) return;
        await DB.deleteMonitorRecord(record.id);
        setRecords(prev => prev.filter(item => item.id !== record.id));
    };

    const addLocation = async () => {
        const name = newLocationName.trim();
        if (!name || newLocationBusy) return;
        setNewLocationBusy(true);
        try {
            const location: MonitorLocation = {
                id: createLocalId(),
                name,
                order: locations.length,
                createdAt: Date.now(),
            };
            await DB.saveMonitorLocation(location);
            setLocations(prev => [...prev, location]);
            setNewLocationName('');
        } finally {
            setNewLocationBusy(false);
        }
    };

    const deleteLocation = async (location: MonitorLocation) => {
        const linkedRooms = rooms.filter(room => room.locationId === location.id);
        const ok = await requestConfirm({
            title: '删除这个地点？',
            message: linkedRooms.length
                ? `「${location.name}」和它下面的 ${linkedRooms.length} 个房间会一起删除，已抓拍的记录会保留。`
                : `「${location.name}」会从监控里移除。`,
            confirmText: '删除',
            variant: 'danger',
        });
        if (!ok) return;
        for (const room of linkedRooms) await DB.deleteMonitorRoom(room.id);
        await DB.deleteMonitorLocation(location.id);
        setRooms(prev => prev.filter(room => room.locationId !== location.id));
        setLocations(prev => prev.filter(item => item.id !== location.id));
        if (selectedRoom && selectedRoom.locationId === location.id) setSelectedRoomId(null);
        if (settings.defaultRoomId && linkedRooms.some(room => room.id === settings.defaultRoomId)) {
            await patchSettings({ defaultRoomId: undefined });
        }
    };

    const openAddRoom = async () => {
        let locationList = locations;
        if (locationList.length === 0) {
            const location: MonitorLocation = { id: createLocalId(), name: '家', order: 0, createdAt: Date.now() };
            await DB.saveMonitorLocation(location);
            setLocations([location]);
            locationList = [location];
        }
        setRoomEditor({ open: true, initial: null });
    };

    const renderRoomPreview = (room: MonitorRoom, large = false) => {
        const latestShot = latestShotByRoom.get(room.id);
        const isTarget = targetRoom?.room.id === room.id;
        const presence: MonitorPresence = isTarget
            ? (latestShot?.presence === 'both' ? 'both' : 'char')
            : 'empty';
        const emptyImage = emptyImageOf(room) || null;
        // 空房只显示空房图（按昼夜切换）；角色在房间里才显示上次抓拍，没抓拍再退回空房图。
        const showShot = isTarget && Boolean(latestShot?.imageRef);
        const image = showShot ? latestShot!.imageRef! : emptyImage;
        const generating = emptyGenBusy[room.id];
        const error = emptyErrors[room.id];
        const showTime = showShot;
        const timeLabel = showTime ? formatTime(latestShot!.capturedAt) : (isTarget ? '待抓拍' : 'LIVE');
        if (image) {
            return (
                <div className="relative aspect-video bg-slate-900 overflow-hidden flex items-center justify-center">
                    <TokenImg value={image} alt={`${room.name}监控画面`} className={`w-full h-full ${large ? 'object-contain' : 'object-cover'}`} />
                    <div className="absolute inset-x-0 bottom-0 px-2 py-1 bg-gradient-to-t from-black/70 to-transparent flex items-center justify-between text-[10px] text-white/90">
                        <span>{camLabelById.get(room.id) || room.camLabel || 'CAM'} · {PRESENCE_LABEL[presence]}</span>
                        <span>{timeLabel}</span>
                    </div>
                </div>
            );
        }
        return (
            <div className="relative aspect-video bg-slate-900 flex flex-col items-center justify-center gap-1 text-center px-3">
                <span className="text-[11px] text-white/60">
                    {generating ? '正在生成空房画面…' : '还没有空房画面'}
                </span>
                {error && (
                    <>
                        <span className="text-[10px] text-rose-300 break-words max-w-full">{error}</span>
                        <button
                            type="button"
                            onClick={(event) => { event.stopPropagation(); void ensureEmptyImage(room); }}
                            className="mt-1 px-2 py-0.5 rounded-full bg-white/15 text-white text-[10px] font-bold"
                        >
                            重试
                        </button>
                    </>
                )}
                {!generating && !error && !isImageGenApiReady(apiConfig.imageGenApi) && (
                    <span className="text-[10px] text-amber-300">生图接口还没接入</span>
                )}
            </div>
        );
    };

    const renderTalkSection = (roomId: string, room: MonitorRoom | null, historyRecords: MonitorRecord[]) => {
        const history = historyRecords
            .filter(record => record.kind === 'talk' && record.roomId === roomId)
            .sort((a, b) => a.capturedAt - b.capturedAt);
        return (
            <section className="rounded-2xl bg-white border border-slate-200/70 shadow-sm p-4 space-y-3">
                <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-slate-700">对讲</span>
                    <span className="text-[11px] text-slate-400">只打字，回复固定发语音</span>
                </div>
                {history.length === 0 && !talkBusy ? (
                    <p className="text-xs text-slate-400">还没有对讲记录，打字和 TA 说点什么。</p>
                ) : (
                    <div ref={talkListRef} className="max-h-72 overflow-y-auto space-y-2.5 pr-0.5">
                        {history.map(record => (
                            <div key={record.id} className="space-y-1.5">
                                {record.userText && (
                                    <div className="flex justify-end">
                                        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary text-white px-3 py-2 text-sm leading-6 break-words">
                                            {record.userText}
                                        </div>
                                    </div>
                                )}
                                {record.text && (
                                    <div className="flex justify-start">
                                        <div className="max-w-[90%] rounded-2xl rounded-bl-md bg-slate-100 text-slate-700 px-3 py-2 space-y-1">
                                            <p className="text-sm leading-6 break-words">{record.text}</p>
                                            <div className="flex items-center justify-between gap-3">
                                                <span className="text-[10px] text-slate-400">{formatTime(record.capturedAt)}</span>
                                                <button
                                                    type="button"
                                                    onClick={() => { void replayTalk(record); }}
                                                    disabled={replayPlayingId === record.id}
                                                    className="text-[11px] font-bold text-primary disabled:opacity-50"
                                                >
                                                    {replayPlayingId === record.id ? '播放中…' : '重听'}
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>
                        ))}
                        {talkBusy && <div className="text-[11px] text-slate-400">正在回复…</div>}
                    </div>
                )}
                {room && (
                    <div className="flex gap-2">
                        <input
                            value={talkInput}
                            onChange={event => setTalkInput(event.target.value.slice(0, 300))}
                            onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) void sendTalk(room); }}
                            placeholder="对着监控说点什么"
                            className="flex-1 min-w-0 px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm outline-none placeholder:text-slate-300"
                        />
                        <button
                            type="button"
                            onClick={() => { void sendTalk(room); }}
                            disabled={talkBusy || !talkInput.trim()}
                            className="shrink-0 px-4 rounded-xl bg-primary text-white text-sm font-bold disabled:opacity-50 active:scale-95 transition-transform"
                        >
                            {talkBusy ? '…' : '发送'}
                        </button>
                    </div>
                )}
                {talkError && (
                    <div className="rounded-xl bg-rose-50 border border-rose-200/70 px-3 py-2.5">
                        <p className="text-[11px] leading-5 text-rose-700 break-words">{talkError}</p>
                    </div>
                )}
            </section>
        );
    };

    const replayDates = useMemo(() => {
        const set = new Set<string>();
        for (const record of charRecords) if (record.kind === 'shot' && record.dateKey) set.add(record.dateKey);
        return [...set].sort((a, b) => b.localeCompare(a));
    }, [charRecords]);

    const replayRecords = useMemo(() => charRecords.filter(record => {
        if (record.kind !== 'shot') return false;
        if (replayRoomFilter !== 'all' && record.roomId !== replayRoomFilter) return false;
        if (replayDateFilter !== 'all' && record.dateKey !== replayDateFilter) return false;
        return true;
    }), [charRecords, replayRoomFilter, replayDateFilter]);

    const tabButton = (value: Tab, label: string) => (
        <button
            key={value}
            type="button"
            onClick={() => {
                setTab(value);
                setReplayDetailId(null);
                setTalkError(null);
                setTalkInput('');
                if (value !== 'live') {
                    abortRef.current?.abort();
                    setHomeBusy(false);
                    setCapturingRoomId(null);
                    setTalkBusy(false);
                }
            }}
            className={`flex-1 py-2 rounded-xl text-sm font-bold transition-colors ${tab === value ? 'bg-primary text-white shadow-sm' : 'text-slate-500'}`}
        >
            {label}
        </button>
    );

    return (
        <div className="h-full w-full bg-slate-50 flex flex-col text-slate-800">
            <div
                className="bg-white/80 backdrop-blur-md border-b border-slate-200/70 shrink-0 sticky top-0 z-10"
                style={{ paddingTop: 'var(--chrome-top)' }}
            >
                <div className="flex items-center gap-2 px-4 py-3">
                    {tab === 'live' && selectedRoom ? (
                        <BackButton onClick={() => { setSelectedRoomId(null); setTalkError(null); setTalkInput(''); setReshootExtra(''); }} />
                    ) : tab === 'replay' && replayDetail ? (
                        <BackButton onClick={() => { setReplayDetailId(null); setTalkError(null); setTalkInput(''); }} />
                    ) : (
                        <BackButton onClick={closeApp} />
                    )}
                    <h1 className="text-xl font-medium text-slate-700 tracking-wide flex-1 truncate">
                        {tab === 'live' && selectedRoom ? selectedRoom.name : tab === 'replay' && replayDetail ? replayDetail.roomName : '监控'}
                    </h1>
                    {activeChar && (
                        <button
                            type="button"
                            onClick={() => setCharPickerOpen(true)}
                            className="shrink-0 flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 text-[11px] font-bold active:scale-95 transition-transform max-w-[45%]"
                        >
                            <span className="truncate">{activeChar.name}</span>
                            {characters.length > 1 && <span className="shrink-0 text-slate-400">切换</span>}
                        </button>
                    )}
                </div>
                {!(tab === 'live' && selectedRoom) && !(tab === 'replay' && replayDetail) && (
                    <div className="flex gap-1 mx-4 mb-2 p-1 rounded-2xl bg-slate-100">
                        {tabButton('live', '监控')}
                        {tabButton('replay', '回放')}
                        {tabButton('settings', '设置')}
                    </div>
                )}
            </div>

            <div className="flex-1 overflow-y-auto pb-8">
                {!activeChar && (
                    <div className="px-4 py-10 text-center text-sm text-slate-400">先在神经链接里创建一个角色</div>
                )}

                {activeChar && tab === 'live' && !selectedRoom && (
                    <div className="px-4 py-4 space-y-3">
                        {!scheduleLoaded && (
                            <div className="rounded-2xl bg-white border border-slate-200/70 px-4 py-3 text-xs text-slate-400">正在读取今天的日程…</div>
                        )}
                        {scheduleLoaded && !schedule && (
                            <div className="rounded-2xl bg-amber-50 border border-amber-200/70 px-4 py-3 text-xs leading-5 text-amber-800">
                                今天的日程还没生成，刷新时会按默认房间抓拍。
                            </div>
                        )}
                        {!isImageGenApiReady(apiConfig.imageGenApi) && (
                            <div className="rounded-2xl bg-amber-50 border border-amber-200/70 px-4 py-3 flex items-center gap-3">
                                <p className="flex-1 text-xs leading-5 text-amber-800">生图接口还没接入，空房画面和抓拍都用不了</p>
                                <button
                                    type="button"
                                    onClick={() => goSettingsFocus('api')}
                                    className="shrink-0 px-3 py-1.5 rounded-full bg-white text-amber-700 border border-amber-200 text-xs font-bold"
                                >
                                    去配置
                                </button>
                            </div>
                        )}

                        <section className="rounded-2xl bg-white border border-slate-200/70 shadow-sm p-4 space-y-2.5">
                            <div className="flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <div className="text-sm font-bold text-slate-700">刷新监控</div>
                                    <div className="text-[11px] text-slate-400">
                                        按当前日程看看 TA 在哪个房间，拍一张单张抓拍
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => { void refreshCapture(); }}
                                    disabled={homeBusy || capturingRoomId !== null || rooms.length === 0}
                                    className="shrink-0 px-4 py-2 rounded-full bg-primary text-white text-xs font-bold shadow-sm disabled:opacity-50 active:scale-95 transition-transform"
                                >
                                    {homeBusy ? '正在抓拍…' : '刷新抓拍'}
                                </button>
                            </div>
                            {homeBusy && (
                                <button
                                    type="button"
                                    onClick={cancelCapture}
                                    className="w-full py-2 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-500"
                                >
                                    取消这次抓拍
                                </button>
                            )}
                            {homeError && (
                                <div className="rounded-xl bg-rose-50 border border-rose-200/70 px-3 py-2.5 space-y-1.5">
                                    <p className="text-[11px] leading-5 text-rose-700 break-words">{homeError}</p>
                                    <button
                                        type="button"
                                        onClick={() => { void refreshCapture(); }}
                                        className="px-3 py-1 rounded-full bg-primary text-white text-[11px] font-bold"
                                    >
                                        再试一次
                                    </button>
                                </div>
                            )}
                        </section>

                        {rooms.length === 0 ? (
                            <div className="rounded-2xl bg-white border border-slate-200/70 px-5 py-10 flex flex-col items-center gap-3 text-center">
                                <p className="text-sm text-slate-400">还没有监控房间</p>
                                <button
                                    type="button"
                                    onClick={() => { void openAddRoom(); }}
                                    className="px-4 py-2 rounded-full bg-primary text-white text-xs font-bold active:scale-95 transition-transform"
                                >
                                    添加房间
                                </button>
                            </div>
                        ) : (
                            <div className="grid grid-cols-2 gap-3">
                                {rooms.map(room => {
                                    const isTarget = targetRoom?.room.id === room.id;
                                    const latestShot = latestShotByRoom.get(room.id);
                                    const presence: MonitorPresence = isTarget
                                        ? (latestShot?.presence === 'both' ? 'both' : 'char')
                                        : 'empty';
                                    return (
                                        <button
                                            key={room.id}
                                            type="button"
                                            onClick={() => {
                                                setSelectedRoomId(room.id);
                                                setReshootPresence(latestShot?.presence === 'both' ? 'both' : 'char');
                                                setReshootExtra('');
                                                setTalkError(null);
                                                setTalkInput('');
                                            }}
                                            className="rounded-2xl overflow-hidden bg-white border border-slate-200/70 shadow-sm text-left active:scale-[0.99] transition-transform"
                                        >
                                            {renderRoomPreview(room)}
                                            <div className="px-2.5 py-2">
                                                <div className="text-xs font-bold text-slate-700 truncate">{room.name}</div>
                                                <div className="text-[10px] text-slate-400 truncate">
                                                    {locationById.get(room.locationId)?.name || '未命名地点'} · {PRESENCE_LABEL[presence]}
                                                </div>
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}

                {activeChar && tab === 'live' && selectedRoom && (() => {
                    // 只有角色在房间里时才展示上次抓拍及操作；空房详情只显示当前昼夜空房图。
                    const latestShot = targetRoom?.room.id === selectedRoom.id && selectedLatestShot?.imageRef
                        ? selectedLatestShot
                        : null;
                    const captureError = captureErrors[selectedRoom.id];
                    const capturing = capturingRoomId === selectedRoom.id;
                    return (
                        <div className="px-4 py-4 space-y-3">
                            <section className="rounded-2xl overflow-hidden bg-white border border-slate-200/70 shadow-sm">
                                {renderRoomPreview(selectedRoom, true)}
                                <div className="px-4 py-3 space-y-2.5">
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="min-w-0">
                                            <div className="text-sm font-bold text-slate-700 truncate">{selectedRoom.name}</div>
                                            <div className="text-[11px] text-slate-400 truncate">
                                                {locationById.get(selectedRoom.locationId)?.name || '未命名地点'}
                                                {camLabelById.get(selectedRoom.id) || selectedRoom.camLabel ? ` · ${camLabelById.get(selectedRoom.id) || selectedRoom.camLabel}` : ''}
                                                {selectedRoom.installDescription ? ` · ${selectedRoom.installDescription}` : ''}
                                            </div>
                                        </div>
                                        <span className="shrink-0 px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-bold">
                                            {PRESENCE_SOURCE_LABEL[selectedPresenceSource] || ''}
                                        </span>
                                    </div>
                                    {latestShot && (
                                        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100">
                                            <span className="text-[11px] text-slate-400 mr-auto">
                                                {formatTime(latestShot.capturedAt)} 的画面
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => setFullscreenImage(latestShot.imageRef || null)}
                                                className="px-3 py-1.5 rounded-full bg-slate-100 text-[11px] font-bold text-slate-600"
                                            >
                                                看大图
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => openShare(latestShot)}
                                                className="px-3 py-1.5 rounded-full bg-primary/10 text-[11px] font-bold text-primary"
                                            >
                                                分享到聊天
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => { void saveToGallery(latestShot); }}
                                                className="px-3 py-1.5 rounded-full bg-slate-100 text-[11px] font-bold text-slate-600"
                                            >
                                                存进相册
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </section>

                            {renderTalkSection(selectedRoom.id, selectedRoom, liveCharRecords)}

                            <section className="rounded-2xl bg-white border border-slate-200/70 shadow-sm p-4 space-y-3">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-sm font-bold text-slate-700">重拍</span>
                                    <span className="text-[11px] text-slate-400">对画面不满意时手动重拍一张，替换最近画面</span>
                                </div>
                                <div className="space-y-1.5">
                                    <span className="block text-[11px] text-slate-500">出镜人物</span>
                                    <div className="flex gap-1 p-1 rounded-xl bg-slate-100">
                                        {([
                                            ['char', '角色'],
                                            ['both', '角色 + 我'],
                                        ] as Array<[ReshootPresence, string]>).map(([value, label]) => (
                                            <button
                                                key={value}
                                                type="button"
                                                onClick={() => setReshootPresence(value)}
                                                className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold transition-colors ${reshootPresence === value ? 'bg-white text-primary shadow-sm' : 'text-slate-500'}`}
                                            >
                                                {label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                                <label className="block space-y-1.5">
                                    <span className="text-[11px] text-slate-500">额外要求（选填）</span>
                                    <input
                                        value={reshootExtra}
                                        onChange={event => setReshootExtra(event.target.value.slice(0, 200))}
                                        placeholder="例如：角色坐在沙发上玩手机 / 站在窗边"
                                        className="w-full px-3 py-2.5 rounded-xl bg-slate-50 border border-slate-200 text-sm outline-none placeholder:text-slate-300"
                                    />
                                </label>
                                {capturing ? (
                                    <button
                                        type="button"
                                        onClick={cancelCapture}
                                        className="w-full py-3 rounded-2xl bg-white border border-slate-200 text-sm font-bold text-slate-600 active:scale-[0.99] transition-transform"
                                    >
                                        取消这次重拍
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => { void captureRoomShot(selectedRoom); }}
                                        disabled={homeBusy || capturing}
                                        className="w-full py-3 rounded-2xl bg-primary text-white text-sm font-bold shadow-sm disabled:opacity-50 active:scale-[0.99] transition-transform"
                                    >
                                        重拍
                                    </button>
                                )}
                                {captureError && (
                                    <div className="rounded-xl bg-rose-50 border border-rose-200/70 px-3 py-2.5 space-y-1.5">
                                        <p className="text-[11px] leading-5 text-rose-700 break-words">{captureError}</p>
                                        <button
                                            type="button"
                                            onClick={() => { void captureRoomShot(selectedRoom); }}
                                            className="px-3 py-1 rounded-full bg-primary text-white text-[11px] font-bold"
                                        >
                                            再试一次
                                        </button>
                                    </div>
                                )}
                            </section>
                        </div>
                    );
                })()}

                {activeChar && tab === 'replay' && replayDetail && (() => {
                    const record = replayDetail;
                    const room = replayDetailRoom;
                    const detailSlotKey = slotKeyOfRecord(record);
                    const detailRecords = charRecords.filter(item => slotKeyOfRecord(item) === detailSlotKey);
                    const fallbackImage = detailRecords
                        .filter(item => item.kind === 'shot' && item.roomId === record.roomId && item.imageRef)
                        .sort((a, b) => b.capturedAt - a.capturedAt)[0]?.imageRef
                        || (room ? emptyImageOf(room) : null)
                        || null;
                    const image = record.kind === 'shot' && record.imageRef ? record.imageRef : fallbackImage;
                    return (
                        <div className="px-4 py-4 space-y-3">
                            <section className="rounded-2xl overflow-hidden bg-white border border-slate-200/70 shadow-sm">
                                <div className="relative aspect-video bg-slate-900 overflow-hidden flex items-center justify-center">
                                    {image ? (
                                        <TokenImg value={image} alt={`${record.roomName}监控画面`} className="w-full h-full object-contain" />
                                    ) : (
                                        <span className="text-[11px] text-white/60">还没有画面</span>
                                    )}
                                    <div className="absolute inset-x-0 bottom-0 px-2 py-1 bg-gradient-to-t from-black/70 to-transparent flex items-center justify-between text-[10px] text-white/90">
                                        <span>{(room && camLabelById.get(room.id)) || room?.camLabel || 'CAM'} · {PRESENCE_LABEL[record.presence || 'char']}</span>
                                        <span>{formatTime(record.capturedAt)}</span>
                                    </div>
                                </div>
                                <div className="px-4 py-3 space-y-2.5">
                                    <div className="flex items-center justify-between gap-2">
                                        <div className="min-w-0">
                                            <div className="text-sm font-bold text-slate-700 truncate">{record.roomName}</div>
                                            <div className="text-[11px] text-slate-400 truncate">
                                                {record.locationName}
                                                {room && (camLabelById.get(room.id) || room.camLabel) ? ` · ${camLabelById.get(room.id) || room.camLabel}` : ''}
                                                {room?.installDescription ? ` · ${room.installDescription}` : ''}
                                            </div>
                                        </div>
                                        <span className="shrink-0 px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] font-bold">
                                            {record.kind === 'shot' ? '抓拍' : '对讲'}
                                        </span>
                                    </div>
                                    {record.kind === 'talk' && (
                                        <div className="rounded-xl bg-slate-50 border border-slate-200/70 px-3 py-2 space-y-1">
                                            {record.userText && <p className="text-[11px] text-slate-400 break-words">我：{record.userText}</p>}
                                            {record.text && <p className="text-sm leading-6 text-slate-700 break-words">{record.text}</p>}
                                            <button
                                                type="button"
                                                onClick={() => { void replayTalk(record); }}
                                                disabled={replayPlayingId === record.id}
                                                className="text-[11px] font-bold text-primary disabled:opacity-50"
                                            >
                                                {replayPlayingId === record.id ? '播放中…' : '重听'}
                                            </button>
                                        </div>
                                    )}
                                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100">
                                        {record.kind === 'shot' && record.imageRef && (
                                            <>
                                                <button
                                                    type="button"
                                                    onClick={() => setFullscreenImage(record.imageRef || null)}
                                                    className="px-3 py-1.5 rounded-full bg-slate-100 text-[11px] font-bold text-slate-600"
                                                >
                                                    看大图
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => openShare(record)}
                                                    className="px-3 py-1.5 rounded-full bg-primary/10 text-[11px] font-bold text-primary"
                                                >
                                                    分享到聊天
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => { void saveToGallery(record); }}
                                                    className="px-3 py-1.5 rounded-full bg-slate-100 text-[11px] font-bold text-slate-600"
                                                >
                                                    存进相册
                                                </button>
                                            </>
                                        )}
                                        {record.kind === 'talk' && (
                                            <button
                                                type="button"
                                                onClick={() => openShare(record)}
                                                className="px-3 py-1.5 rounded-full bg-primary/10 text-[11px] font-bold text-primary"
                                            >
                                                分享到聊天
                                            </button>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => { void deleteRecord(record); }}
                                            className="ml-auto px-3 py-1.5 rounded-full bg-rose-50 text-[11px] font-bold text-rose-500"
                                        >
                                            删除
                                        </button>
                                    </div>
                                </div>
                            </section>

                            {renderTalkSection(record.roomId, room, detailRecords)}
                        </div>
                    );
                })()}

                {activeChar && tab === 'replay' && !replayDetail && (
                    <div className="px-4 py-4 space-y-3">
                        <div className="flex gap-2">
                            <select
                                value={replayRoomFilter}
                                onChange={event => setReplayRoomFilter(event.target.value)}
                                className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs text-slate-600 outline-none"
                            >
                                <option value="all">全部房间</option>
                                {rooms.map(room => (
                                    <option key={room.id} value={room.id}>{room.name}</option>
                                ))}
                            </select>
                            <select
                                value={replayDateFilter}
                                onChange={event => setReplayDateFilter(event.target.value)}
                                className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs text-slate-600 outline-none"
                            >
                                <option value="all">全部日期</option>
                                {replayDates.map(date => (
                                    <option key={date} value={date}>{date}</option>
                                ))}
                            </select>
                        </div>

                        {replayRecords.length === 0 ? (
                            <div className="rounded-2xl bg-white border border-slate-200/70 px-5 py-10 text-center text-sm text-slate-400">
                                还没有抓拍记录
                            </div>
                        ) : (
                            <div className="space-y-2.5">
                                {replayRecords.map(record => (
                                    <div key={record.id} className="rounded-2xl bg-white border border-slate-200/70 shadow-sm overflow-hidden">
                                        <button
                                            type="button"
                                            onClick={() => { setReplayDetailId(record.id); setTalkError(null); setTalkInput(''); }}
                                            className="w-full flex gap-3 p-3 text-left active:bg-slate-50"
                                        >
                                            {record.kind === 'shot' && record.imageRef ? (
                                                <div className="w-20 h-20 rounded-xl overflow-hidden bg-slate-100 shrink-0">
                                                    <TokenImg value={record.imageRef} alt="抓拍" className="w-full h-full object-cover" />
                                                </div>
                                            ) : (
                                                <div className="w-20 h-20 rounded-xl bg-slate-100 shrink-0 flex items-center justify-center text-[10px] font-bold text-slate-400">
                                                    {record.kind === 'shot' ? '抓拍' : '对讲'}
                                                </div>
                                            )}
                                            <div className="flex-1 min-w-0 space-y-1">
                                                <div className="flex items-center gap-2">
                                                    <span className="text-xs font-bold text-slate-700 truncate">{record.roomName}</span>
                                                    <span className="shrink-0 text-[10px] px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-500">
                                                        {record.kind === 'shot' ? '抓拍' : '对讲'}
                                                    </span>
                                                </div>
                                                <div className="text-[10px] text-slate-400 truncate">
                                                    {record.locationName} · {formatTime(record.capturedAt)}
                                                </div>
                                                {record.kind === 'talk' && record.userText && (
                                                    <p className="text-[11px] text-slate-400 truncate">我：{record.userText}</p>
                                                )}
                                                {record.text && (
                                                    <p className="text-[11px] leading-4 text-slate-600 line-clamp-2 break-words">{record.text}</p>
                                                )}
                                            </div>
                                        </button>
                                        <div className="flex items-center justify-end px-3 py-2 border-t border-slate-100">
                                            <button
                                                type="button"
                                                onClick={() => { void deleteRecord(record); }}
                                                className="text-[11px] font-bold text-rose-500"
                                            >
                                                删除
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {activeChar && tab === 'settings' && (
                    <div className="px-4 py-4 space-y-3">
                        <section className="rounded-2xl bg-white border border-slate-200/70 shadow-sm overflow-hidden">
                            <button
                                type="button"
                                onClick={() => setApiModalOpen(true)}
                                className="w-full flex items-center justify-between px-4 py-3.5 text-left active:bg-slate-50"
                            >
                                <span className="text-sm font-medium text-slate-700">监控 API 设置</span>
                                <span className="text-xs text-slate-400">独立 API / 跟随默认</span>
                            </button>
                        </section>

                        <section className="rounded-2xl bg-white border border-slate-200/70 shadow-sm divide-y divide-slate-100">
                            <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                                <div className="min-w-0">
                                    <div className="text-sm font-medium text-slate-700">默认家里房间</div>
                                    <div className="text-[11px] text-slate-400">日程没匹配到任何房间时角色待在这里</div>
                                </div>
                                <select
                                    value={settings.defaultRoomId || ''}
                                    onChange={event => { void patchSettings({ defaultRoomId: event.target.value || undefined }); }}
                                    className="shrink-0 max-w-[45%] px-2.5 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 outline-none"
                                >
                                    <option value="">未设置</option>
                                    {rooms.map(room => (
                                        <option key={room.id} value={room.id}>{room.name}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="px-4 py-3.5 space-y-2">
                                <div className="text-sm font-medium text-slate-700">参考图上限</div>
                                <div className="flex gap-1 p-1 rounded-xl bg-slate-100">
                                    {([
                                        ['auto', '自动'],
                                        [3, '3 张'],
                                        [2, '2 张'],
                                        [1, '1 张'],
                                    ] as Array<[MonitorSettings['referenceLimit'], string]>).map(([value, label]) => (
                                        <button
                                            key={String(value)}
                                            type="button"
                                            onClick={() => { void patchSettings({ referenceLimit: value }); }}
                                            className={`flex-1 py-1.5 rounded-lg text-[11px] font-bold transition-colors ${settings.referenceLimit === value ? 'bg-white text-primary shadow-sm' : 'text-slate-500'}`}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                </div>
                                <p className="text-[11px] leading-4 text-slate-400">角色 + 我同时出镜时会带角色、用户和空房三张参考图；上限 2 张时会丢掉空房图，房间改用文字描述。</p>
                            </div>
                        </section>

                        <section className="rounded-2xl bg-white border border-slate-200/70 shadow-sm overflow-hidden">
                            <div className="px-4 py-3 border-b border-slate-100 text-sm font-bold text-slate-700">地点</div>
                            {locations.length === 0 ? (
                                <div className="px-4 py-4 text-xs text-slate-400">还没有地点</div>
                            ) : (
                                <div className="divide-y divide-slate-100">
                                    {locations.map(location => (
                                        <div key={location.id} className="flex items-center justify-between gap-2 px-4 py-3">
                                            <div className="min-w-0">
                                                <div className="text-sm text-slate-700 truncate">{location.name}</div>
                                                <div className="text-[11px] text-slate-400">
                                                    {rooms.filter(room => room.locationId === location.id).length} 个房间
                                                </div>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => { void deleteLocation(location); }}
                                                className="shrink-0 text-xs font-bold text-rose-500"
                                            >
                                                删除
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                            <div className="flex gap-2 px-4 py-3 border-t border-slate-100">
                                <input
                                    value={newLocationName}
                                    onChange={event => setNewLocationName(event.target.value)}
                                    placeholder="添加地点：家 / 公司"
                                    className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs outline-none placeholder:text-slate-300"
                                />
                                <button
                                    type="button"
                                    onClick={() => { void addLocation(); }}
                                    disabled={!newLocationName.trim() || newLocationBusy}
                                    className="shrink-0 px-3 py-2 rounded-xl bg-primary text-white text-xs font-bold disabled:opacity-50"
                                >
                                    添加
                                </button>
                            </div>
                        </section>

                        <section className="rounded-2xl bg-white border border-slate-200/70 shadow-sm overflow-hidden">
                            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
                                <span className="text-sm font-bold text-slate-700">房间与摄像头</span>
                                <button
                                    type="button"
                                    onClick={() => { void openAddRoom(); }}
                                    className="px-3 py-1.5 rounded-full bg-primary text-white text-xs font-bold active:scale-95 transition-transform"
                                >
                                    添加房间
                                </button>
                            </div>
                            {rooms.length === 0 ? (
                                <div className="px-4 py-4 text-xs text-slate-400">还没有房间</div>
                            ) : (
                                <div className="divide-y divide-slate-100">
                                    {rooms.map(room => {
                                        const thumb = emptyImageOf(room);
                                        return (
                                            <button
                                                key={room.id}
                                                type="button"
                                                onClick={() => setRoomEditor({ open: true, initial: room })}
                                                className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-slate-50"
                                            >
                                                <div className="w-12 h-12 rounded-xl overflow-hidden bg-slate-100 shrink-0 flex items-center justify-center text-[10px] text-slate-400">
                                                    {thumb ? (
                                                        <TokenImg value={thumb} alt={room.name} className="w-full h-full object-cover" />
                                                    ) : '无图'}
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <div className="text-sm font-medium text-slate-700 truncate">{room.name}</div>
                                                    <div className="text-[11px] text-slate-400 truncate">
                                                        {locationById.get(room.locationId)?.name || '未命名地点'}
                                                        {camLabelById.get(room.id) || room.camLabel ? ` · ${camLabelById.get(room.id) || room.camLabel}` : ''}
                                                        {room.keywords.length ? ` · ${room.keywords.join('、')}` : ''}
                                                    </div>
                                                </div>
                                                <span className="shrink-0 text-xs text-slate-300">编辑</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </section>
                    </div>
                )}
            </div>

            <MonitorApiSettingsModal open={apiModalOpen} onClose={() => setApiModalOpen(false)} />

            <MonitorRoomEditor
                open={roomEditor.open}
                initial={roomEditor.initial}
                defaultLocationId={locations[0]?.id}
                locations={locations}
                nextOrder={rooms.length}
                char={activeChar}
                apiConfig={apiConfig}
                onClose={() => setRoomEditor({ open: false, initial: null })}
                onSaved={(room) => {
                    setRooms(prev => {
                        const exists = prev.some(item => item.id === room.id);
                        const next = exists ? prev.map(item => item.id === room.id ? room : item) : [...prev, room];
                        return next.sort((a, b) => a.order - b.order);
                    });
                }}
                onDeleted={(id) => {
                    setRooms(prev => prev.filter(room => room.id !== id));
                    if (selectedRoomId === id) setSelectedRoomId(null);
                    if (settings.defaultRoomId === id) void patchSettings({ defaultRoomId: undefined });
                }}
            />

            <Modal isOpen={charPickerOpen} title="切换角色" onClose={() => setCharPickerOpen(false)}>
                <div className="space-y-2">
                    {characters.map(char => (
                        <button
                            key={char.id}
                            type="button"
                            onClick={() => {
                                setActiveCharacterId(char.id);
                                setCharPickerOpen(false);
                                setSelectedRoomId(null);
                                setTab('live');
                                setSchedule(null);
                                setScheduleLoaded(false);
                                setReplayDetailId(null);
                                setTalkError(null);
                                setTalkInput('');
                                setReshootPresence('char');
                                setReshootExtra('');
                                setCaptureErrors({});
                                setHomeError(null);
                                abortRef.current?.abort();
                                setHomeBusy(false);
                                setCapturingRoomId(null);
                            }}
                            className={`w-full flex items-center justify-between gap-2 px-4 py-3 rounded-2xl border text-left transition-colors ${char.id === activeChar?.id ? 'bg-primary/5 border-primary/30 text-primary' : 'bg-slate-50 border-slate-200/70 text-slate-700'}`}
                        >
                            <span className="text-sm font-bold truncate">{char.name}</span>
                            {char.id === activeChar?.id && <span className="shrink-0 text-[11px] font-bold">当前</span>}
                        </button>
                    ))}
                </div>
            </Modal>

            <Modal
                isOpen={Boolean(resultNotice)}
                title="抓拍完成"
                onClose={() => setResultNotice(null)}
                footer={(
                    <button
                        type="button"
                        onClick={() => setResultNotice(null)}
                        className="w-full py-3 rounded-2xl bg-primary text-white text-sm font-bold active:scale-[0.99] transition-transform"
                    >
                        知道了
                    </button>
                )}
            >
                {resultNotice && (
                    <p className="text-sm leading-6 text-slate-600 break-words">
                        {formatCaptureSentence(resultNotice.roomName, resultNotice.summary)}
                    </p>
                )}
            </Modal>

            <Modal isOpen={Boolean(shareTarget)} title="分享到聊天" onClose={() => { if (!shareBusy) setShareTarget(null); }}>
                {shareTarget && (
                    <div className="space-y-3">
                        <div className="rounded-2xl bg-slate-50 border border-slate-200/70 px-3 py-2.5">
                            <div className="text-xs font-bold text-slate-700">{shareTarget.locationName} · {shareTarget.roomName}</div>
                            <div className="text-[11px] text-slate-400">
                                {formatTime(shareTarget.capturedAt)} · {shareTarget.kind === 'shot' ? '抓拍' : '对讲'}
                            </div>
                            {shareTarget.text && <p className="mt-1 text-[11px] text-slate-500 break-words">{shareTarget.text}</p>}
                        </div>
                        <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                                <div className="text-sm text-slate-700">让 TA 知道被看到了</div>
                                <div className="text-[11px] text-slate-400">关闭后 TA 只记得当时在做什么，不知道你看了监控</div>
                            </div>
                            <Switch checked={shareExposed} onChange={next => setShareExposed(next)} aria-label="让 TA 知道被看到了" />
                        </div>
                        <button
                            type="button"
                            onClick={() => { void confirmShare(); }}
                            disabled={shareBusy}
                            className="w-full py-3 rounded-2xl bg-primary text-white text-sm font-bold disabled:opacity-50 active:scale-[0.99] transition-transform"
                        >
                            {shareBusy ? '分享中…' : '分享到聊天'}
                        </button>
                    </div>
                )}
            </Modal>

            {fullscreenImage && (
                <div
                    className="fixed inset-0 z-[80] bg-black/85 flex items-center justify-center p-4"
                    onClick={() => setFullscreenImage(null)}
                    role="button"
                    aria-label="关闭大图"
                >
                    <TokenImg value={fullscreenImage} alt="监控大图" className="max-w-full max-h-full object-contain" />
                </div>
            )}

            {confirmDialog}
        </div>
    );
};

export default MonitorApp;
