/**
 * 监控 App 的核心逻辑：出镜判定、空房画面生成、手动抓拍、对讲与分享卡片。
 *
 * 边界：
 * 1. 出镜判定只看「只拍空房 > 手动调整 > 当前日程关键词匹配 > 默认家里房间」，
 *    不会自动判定「角色和用户在一起」——那只能手动切换。
 * 2. 空房画面在第一次进入没有图的房间时自动生成一次并写回房间；
 *    抓拍时把空房图当作固定机位参考图，按「角色 > 用户 > 空房」优先级受参考图上限约束。
 * 3. 抓拍与对讲都是一次轻请求：只带人设截断、当前/前后日程、最近聊天、
 *    该房间上次画面、当前时段已缓存的窥视小剧场和机位描述；不装世界书、不召回记忆。
 * 4. 对讲固定发语音，不看角色的 chatVoiceEnabled；TTS 没配好时只显示文字。
 */

import type {
    APIConfig,
    CharacterProfile,
    DailySchedule,
    Message,
    MonitorLocation,
    MonitorPresence,
    MonitorRecord,
    MonitorReferenceLimit,
    MonitorRoom,
    MonitorEmptyPeriod,
    MonitorSettings,
    ScheduleSlot,
    SlotTheater,
    UserProfile,
} from '../types';
import { resolveTtsActingGuide } from './ttsRewrite';
import {
    generateChatImage,
    imageValueToBlob,
    isImageGenApiReady,
    persistGeneratedImage,
    pickCharacterReferenceImages,
} from './chatImageGen';
import { resolveMonitorAppApi } from './monitorApi';
import { normalizeLlmBaseUrl } from './llmEndpoint';
import { safeFetchJson } from './safeApi';
import { readAssistantMessage, splitInlineThinking } from './assistantThinking';
import { resolveCharacterUser } from './userPersona';
import { getCurrentScheduleSlotIndex, getScheduleDateKey, getScheduleWallClock } from './scheduleTime';
import { resolveCharTimeZone, wallClockToTimestamp } from './timezone';
import { voiceLanguagePromptLabel } from './voiceLanguage';
import {
    canSynthesizeSpeech,
    cleanTextForTtsProvider,
    stripTtsMarkupForDisplay,
    synthesizeSpeech,
} from './ttsRouter';

export const MONITOR_SETTINGS_ID = 'main';
export const MONITOR_REF_LIMIT_LEARNED_KEY = 'monitor_ref_limit_learned_v1';

export const DEFAULT_MONITOR_SETTINGS: MonitorSettings = {
    id: MONITOR_SETTINGS_ID,
    referenceLimit: 'auto',
};

const CHAR_DESCRIPTION_LIMIT = 300;
const CHAR_PROMPT_LIMIT = 500;
const CHAR_WORLDVIEW_LIMIT = 200;
const USER_BIO_LIMIT = 200;
const RECENT_MESSAGE_LIMIT = 8;
const RECENT_MESSAGE_CLIP = 200;
const SCENE_LIMIT = 600;
const SUMMARY_LIMIT = 100;
/** 窥视锚点距当前超过这个分钟数就算过期，抓拍时不再注入。 */
export const MONITOR_THEATER_MAX_AGE_MINUTES = 30;
const THEATER_LIMIT = 900;
const LAST_SCENE_LIMIT = 300;
const MONITOR_TEXT_TIMEOUT_MS = 60_000;

const VOICE_EMOTIONS = new Set(['happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm', 'fluent']);

const clip = (value: string | undefined | null, max: number): string =>
    String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function normalizeMonitorSettings(raw?: Partial<MonitorSettings> | null): MonitorSettings {
    const limit = raw?.referenceLimit;
    const referenceLimit: MonitorReferenceLimit = limit === 1 || limit === 2 || limit === 3 ? limit : 'auto';
    return {
        id: MONITOR_SETTINGS_ID,
        defaultRoomId: typeof raw?.defaultRoomId === 'string' && raw.defaultRoomId ? raw.defaultRoomId : undefined,
        referenceLimit,
    };
}

/** 读取自动模式下记住的参考图上限（默认 3，多图被拒后降为 2）。 */
export function readLearnedReferenceLimit(): 2 | 3 {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(MONITOR_REF_LIMIT_LEARNED_KEY) : null;
        return raw === '2' ? 2 : 3;
    } catch {
        return 3;
    }
}

function rememberReferenceLimit(limit: 2): void {
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(MONITOR_REF_LIMIT_LEARNED_KEY, String(limit));
    } catch { /* 写不进去就下次再试 */ }
}

/** 解析本次生图实际使用的参考图上限。 */
export function resolveReferenceLimit(limit: MonitorReferenceLimit): number {
    if (limit === 1 || limit === 2 || limit === 3) return limit;
    return readLearnedReferenceLimit();
}

// ─── 出镜判定 ───────────────────────────────────────────────

export type PresenceSource = 'schedule' | 'default' | 'fallback' | 'empty';

export interface RoomPresence {
    roomId: string;
    presence: MonitorPresence;
    source: PresenceSource;
}

export interface MonitorTargetRoom {
    room: MonitorRoom;
    source: 'schedule' | 'default' | 'fallback';
}

/** 房间名或关键词是否命中某个日程时段（地点 + 活动 + 描述）。 */
export function roomMatchesSlot(room: Pick<MonitorRoom, 'name' | 'keywords'>, slot: Pick<ScheduleSlot, 'location' | 'activity' | 'description'>): boolean {
    const haystack = [slot.location, slot.activity, slot.description]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
    if (!haystack) return false;
    const keys = [room.name, ...(room.keywords || [])]
        .map(key => String(key ?? '').trim().toLowerCase())
        .filter(Boolean);
    return keys.some(key => haystack.includes(key));
}

/**
 * 判断此刻角色在哪个房间：
 * 当前日程关键词匹配 → 默认家里房间 → 排序第一个房间。
 */
export function resolveTargetRoom(
    rooms: MonitorRoom[],
    schedule: DailySchedule | null,
    char: Pick<CharacterProfile, 'customTimezoneEnabled' | 'customTimezone'> | null | undefined,
    settings: MonitorSettings,
    base: Date = new Date(),
): MonitorTargetRoom | null {
    const sorted = [...rooms].sort((a, b) => a.order - b.order);
    if (!sorted.length) return null;
    const slotIndex = schedule ? getCurrentScheduleSlotIndex(schedule.slots, char, base) : -1;
    const currentSlot = slotIndex >= 0 ? (schedule?.slots[slotIndex] ?? null) : null;
    const scheduledRoom = currentSlot ? sorted.find(room => roomMatchesSlot(room, currentSlot)) : undefined;
    if (scheduledRoom) return { room: scheduledRoom, source: 'schedule' };
    const defaultRoom = sorted.find(room => room.id === settings.defaultRoomId);
    if (defaultRoom) return { room: defaultRoom, source: 'default' };
    return { room: sorted[0], source: 'fallback' };
}

/**
 * 计算所有房间此刻的出镜状态：只有日程（或默认/兜底）命中的那个房间算角色在，
 * 其余房间保持空房。
 */
export function resolvePresenceForRooms(
    rooms: MonitorRoom[],
    schedule: DailySchedule | null,
    char: Pick<CharacterProfile, 'customTimezoneEnabled' | 'customTimezone'> | null | undefined,
    settings: MonitorSettings,
    base: Date = new Date(),
): Record<string, RoomPresence> {
    const sorted = [...rooms].sort((a, b) => a.order - b.order);
    const target = resolveTargetRoom(sorted, schedule, char, settings, base);
    const result: Record<string, RoomPresence> = {};
    for (const room of sorted) {
        const isTarget = target?.room.id === room.id;
        result[room.id] = {
            roomId: room.id,
            presence: isTarget ? 'char' : 'empty',
            source: isTarget && target ? target.source : 'empty',
        };
    }
    return result;
}

// ─── 文本模型请求 ───────────────────────────────────────────

function extractAssistantText(response: any): string {
    const choice = response?.choices?.[0];
    const text = [
        readAssistantMessage(choice?.message).content,
        typeof choice?.text === 'string' ? choice.text : '',
    ]
        .filter((part): part is string => typeof part === 'string')
        .map(part => splitInlineThinking(part).content.trim())
        .find(Boolean);
    return String(text || '').trim();
}

async function requestMonitorText(params: {
    apiConfig: APIConfig;
    char: CharacterProfile;
    messages: Array<{ role: 'system' | 'user'; content: string }>;
    temperature?: number;
    purpose: string;
    signal?: AbortSignal;
}): Promise<string> {
    const api = resolveMonitorAppApi(params.apiConfig, params.char);
    if (!api?.baseUrl?.trim() || !api?.model?.trim()) throw new Error('还没有配置监控或对话 API');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (api.apiKey) headers.Authorization = `Bearer ${api.apiKey}`;
    const response = await safeFetchJson(
        normalizeLlmBaseUrl(api.baseUrl, api.apiType) + '/chat/completions',
        {
            method: 'POST',
            signal: params.signal,
            headers,
            body: JSON.stringify({
                model: api.model,
                stream: false,
                temperature: params.temperature ?? 0.8,
                messages: params.messages,
            }),
        },
        0,
        MONITOR_TEXT_TIMEOUT_MS,
        {
            appId: 'monitor',
            appName: '监控',
            charId: params.char.id,
            charName: params.char.name,
            purpose: params.purpose,
        },
    );
    return extractAssistantText(response);
}

// ─── 空房画面 ───────────────────────────────────────────────

/** 按角色当地小时切昼夜：06:00–17:59 用白天图，其余用夜晚图。 */
export function getMonitorEmptyPeriod(
    char: Pick<CharacterProfile, 'customTimezoneEnabled' | 'customTimezone'> | null | undefined,
    base: Date = new Date(),
): MonitorEmptyPeriod {
    const hour = getScheduleWallClock(char ?? undefined, base).getHours();
    return hour >= 6 && hour < 18 ? 'day' : 'night';
}

/** 取当前时段应展示的空房图：优先对应昼夜，缺图时依次回退旧单图 / 另一张。 */
export function resolveMonitorEmptyImage(
    room: Pick<MonitorRoom, 'emptyImage' | 'emptyImageDay' | 'emptyImageNight'>,
    period: MonitorEmptyPeriod,
): string | undefined {
    if (period === 'day') return room.emptyImageDay || room.emptyImage || room.emptyImageNight;
    return room.emptyImageNight || room.emptyImage || room.emptyImageDay;
}

export function hasMonitorEmptyImage(room: Pick<MonitorRoom, 'emptyImage' | 'emptyImageDay' | 'emptyImageNight'>): boolean {
    return Boolean(room.emptyImageDay || room.emptyImageNight || room.emptyImage);
}

/** 只写固定布景：布局、家具陈设、材质、机位；光线由后续昼夜生图分别指定。 */
export function buildEmptyRoomMessages(input: {
    room: MonitorRoom;
    location?: MonitorLocation | null;
    char?: CharacterProfile | null;
}): Array<{ role: 'system' | 'user'; content: string }> {
    const system = [
        '你是室内场景与监控画面的美术指导，要写一段可以直接交给文生图模型的固定布景描述。',
        '只输出画面描述本身：不要解释、不要引号、不要 Markdown、不要编号、不要画面里的文字或水印。',
        '画面必须是一个没有人的空房间，从固定监控摄像头机位拍到的样子：写清房间布局、面积、家具陈设、门窗位置、材质与镜头视角。',
        '只写房间本身固定的样子：不要写白天/黑夜、窗外天色、阳光、灯光颜色或明暗氛围——光线会由后续生图步骤分别指定白天和黑夜。',
        '如果提供了角色人设，请据此推断 TA 的经济状况、身份职业、生活质感与审美，并明确体现在房间面积、装修档次、家具材质、陈设数量与整洁度上：富裕角色对应更大面积、更高档装修与家具、更丰富的陈设；普通角色更朴素实用。人设只用于决定房间装潢，不要画出角色本人。',
        '不要出现任何人物、动物或文字。',
        `不超过 ${SCENE_LIMIT} 字。`,
    ].join('\n');
    const parts: string[] = [];
    if (input.location?.name) parts.push(`地点：${input.location.name}`);
    parts.push(`房间：${input.room.name}`);
    if (input.room.camLabel) parts.push(`摄像头：${input.room.camLabel}`);
    if (input.room.installDescription) parts.push(`机位与安装位置：${clip(input.room.installDescription, 200)}`);
    if (input.char) {
        const persona: string[] = [];
        const name = clip(input.char.name, 40);
        if (name) persona.push(`姓名：${name}`);
        const description = clip(input.char.description, CHAR_DESCRIPTION_LIMIT);
        if (description) persona.push(`简介：${description}`);
        const systemPrompt = clip(input.char.systemPrompt, CHAR_PROMPT_LIMIT);
        if (systemPrompt) persona.push(`核心设定：${systemPrompt}`);
        const worldview = clip(input.char.worldview, CHAR_WORLDVIEW_LIMIT);
        if (worldview) persona.push(`所在世界：${worldview}`);
        if (persona.length) {
            parts.push('', '角色人设（用于推断房间面积、装修档次与陈设，不要画出人物）：', ...persona);
        }
    }
    parts.push('', '请写这段空房间的固定布景描述（只写布局、装潢、陈设和机位，不写光线时段）。');
    return [
        { role: 'system', content: system },
        { role: 'user', content: parts.join('\n') },
    ];
}

function cleanSceneText(raw: string, max: number = SCENE_LIMIT): string {
    return String(raw ?? '')
        .replace(/^[\s"'“”「」『』]+|[\s"'“”「」『』]+$/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);
}

const EMPTY_PERIOD_LABEL: Record<MonitorEmptyPeriod, string> = { day: '白天', night: '夜晚' };
const EMPTY_LIGHT_GUIDANCE: Record<MonitorEmptyPeriod, string> = {
    day: '白天，明亮的自然日光从窗户照进房间，窗外是清晰的白天景色，室内光线充足、色彩自然。',
    night: '夜晚，窗外漆黑或夜景，室内主要靠暖色灯光或局部照明，整体偏暗但家具与陈设细节仍清晰可见。',
};

export function buildEmptyImagePrompt(
    scene: string,
    period: MonitorEmptyPeriod,
    referencePeriod?: MonitorEmptyPeriod,
): string {
    const light = EMPTY_LIGHT_GUIDANCE[period];
    if (referencePeriod) {
        return [
            `参考图是同一间房间的${EMPTY_PERIOD_LABEL[referencePeriod]}画面。`,
            '严格保持参考图中的房间布局、面积、家具、陈设、材质、物品摆放、窗户位置、监控机位和镜头视角完全一致，不要增删、移动或替换任何家具和物品。',
            `只改变光线、明暗、窗外天色和室内灯光，把画面变成${EMPTY_PERIOD_LABEL[period]}：${light}`,
            scene ? `房间布景参考：${scene}` : '',
            '不要出现人物、动物、文字或水印。',
        ].filter(Boolean).join('\n');
    }
    return `${scene}。${light}严格保持监控摄像头机位与视角，不要出现人物、动物、文字或水印。`;
}

async function requestEmptyScene(input: {
    room: MonitorRoom;
    location?: MonitorLocation | null;
    char: CharacterProfile;
    apiConfig: APIConfig;
    signal?: AbortSignal;
}): Promise<string> {
    const rawScene = await requestMonitorText({
        apiConfig: input.apiConfig,
        char: input.char,
        messages: buildEmptyRoomMessages(input),
        temperature: 0.7,
        purpose: '监控空房画面',
        signal: input.signal,
    });
    const scene = cleanSceneText(rawScene);
    if (!scene) throw new Error('模型没有返回空房画面描述，可以再试一次');
    return scene;
}

export interface MonitorEmptyRoomPairResult {
    dayToken: string;
    nightToken?: string;
    scene: string;
    /** 夜晚图失败时保留白天图，并带回失败原因供重试。 */
    nightError?: string;
}

/**
 * 为一个还没有空房图的房间生成昼夜两张：文本描述走监控独立 API，
 * 白天先纯文生图，夜晚优先拿白天图当参考只改光线，失败再退回独立生成。
 */
export async function generateMonitorEmptyRoomPair(input: {
    room: MonitorRoom;
    location?: MonitorLocation | null;
    char: CharacterProfile;
    apiConfig: APIConfig;
    signal?: AbortSignal;
}): Promise<MonitorEmptyRoomPairResult> {
    if (!isImageGenApiReady(input.apiConfig.imageGenApi)) throw new Error('生图接口还没接入');
    const config = input.apiConfig.imageGenApi!;
    const scene = await requestEmptyScene(input);
    const dayBlob = await generateChatImage({
        config,
        prompt: buildEmptyImagePrompt(scene, 'day'),
        stylePrompt: config.prompt,
        reference: null,
        signal: input.signal,
    });
    const dayToken = await persistGeneratedImage(dayBlob);
    try {
        let nightBlob: Blob;
        try {
            nightBlob = await generateChatImage({
                config,
                prompt: buildEmptyImagePrompt(scene, 'night', 'day'),
                stylePrompt: config.prompt,
                reference: dayBlob,
                signal: input.signal,
            });
        } catch (error) {
            if (input.signal?.aborted) throw error;
            nightBlob = await generateChatImage({
                config,
                prompt: buildEmptyImagePrompt(scene, 'night'),
                stylePrompt: config.prompt,
                reference: null,
                signal: input.signal,
            });
        }
        const nightToken = await persistGeneratedImage(nightBlob);
        return { dayToken, nightToken, scene };
    } catch (error: any) {
        if (input.signal?.aborted) throw error;
        return { dayToken, scene, nightError: String(error?.message || '夜晚画面生成失败') };
    }
}

/**
 * 只生成白天或夜晚其中一张：已有另一张时优先拿它当参考保持装潢一致，
 * 没有参考或参考生成失败时退回「重新写布景 + 纯文生图」。
 */
export async function generateMonitorEmptyRoomSide(input: {
    room: MonitorRoom;
    location?: MonitorLocation | null;
    char: CharacterProfile;
    apiConfig: APIConfig;
    period: MonitorEmptyPeriod;
    referenceImage?: string;
    referencePeriod?: MonitorEmptyPeriod;
    signal?: AbortSignal;
}): Promise<{ token: string; scene?: string }> {
    if (!isImageGenApiReady(input.apiConfig.imageGenApi)) throw new Error('生图接口还没接入');
    const config = input.apiConfig.imageGenApi!;
    if (input.referenceImage && input.referencePeriod) {
        const referenceBlob = await imageValueToBlob(input.referenceImage).catch(() => null);
        if (referenceBlob) {
            try {
                const blob = await generateChatImage({
                    config,
                    prompt: buildEmptyImagePrompt('', input.period, input.referencePeriod),
                    stylePrompt: config.prompt,
                    reference: referenceBlob,
                    signal: input.signal,
                });
                return { token: await persistGeneratedImage(blob) };
            } catch (error) {
                if (input.signal?.aborted) throw error;
            }
        }
    }
    const scene = await requestEmptyScene(input);
    const blob = await generateChatImage({
        config,
        prompt: buildEmptyImagePrompt(scene, input.period),
        stylePrompt: config.prompt,
        reference: null,
        signal: input.signal,
    });
    return { token: await persistGeneratedImage(blob), scene };
}

// ─── 抓拍 ───────────────────────────────────────────────────

export function formatMonitorWallClock(char: Pick<CharacterProfile, 'customTimezoneEnabled' | 'customTimezone'>, base: Date = new Date()): string {
    const wall = getScheduleWallClock(char, base);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${wall.getFullYear()}-${pad(wall.getMonth() + 1)}-${pad(wall.getDate())} ${pad(wall.getHours())}:${pad(wall.getMinutes())}`;
}

export interface MonitorDaylightInfo {
    label: string;
    guidance: string;
}

/** 按角色当地当前时间给出时段与光线要求，避免晚上拍出白天。 */
export function describeMonitorDaylight(char: Pick<CharacterProfile, 'customTimezoneEnabled' | 'customTimezone'>, base: Date = new Date()): MonitorDaylightInfo {
    const hour = getScheduleWallClock(char, base).getHours();
    if (hour >= 5 && hour < 7) return { label: '清晨', guidance: '天刚亮，柔和偏冷的晨光，窗外微亮' };
    if (hour >= 7 && hour < 12) return { label: '上午', guidance: '白天，明亮的自然日光' };
    if (hour >= 12 && hour < 14) return { label: '中午', guidance: '白天，明亮充足的日光，影子较短' };
    if (hour >= 14 && hour < 17) return { label: '下午', guidance: '白天，自然日光，光线偏暖或斜照' };
    if (hour >= 17 && hour < 19) return { label: '傍晚', guidance: '黄昏，天色渐暗，暖色余晖与室内灯开始亮起' };
    if (hour >= 19 && hour < 23) return { label: '晚上', guidance: '夜晚，窗外漆黑或夜景，室内靠灯光照明，整体偏暗' };
    return { label: '深夜', guidance: '深夜，窗外漆黑，室内昏暗灯光或局部照明，整体明显偏暗' };
}

/** 摄像头编号按房间排序自动生成：CAM-01、CAM-02…… */
export function formatMonitorCamLabel(index: number): string {
    return `CAM-${String(Math.max(0, index) + 1).padStart(2, '0')}`;
}

function clockToMinutes(clock?: string): number | null {
    const match = /^(\d{1,2}):(\d{2})$/.exec((clock || '').trim());
    if (!match) return null;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    return hour * 60 + minute;
}

/**
 * 窥视是否还是「此刻」的：同一角色日、锚点在当前时间前 30 分钟内。
 * 旧数据没有 anchorTime 时按 slot.startTime 当锚点，过期就不注入监控。
 */
export function isMonitorTheaterFresh(
    theater: SlotTheater | undefined,
    slot: ScheduleSlot,
    schedule: DailySchedule,
    char: Pick<CharacterProfile, 'customTimezoneEnabled' | 'customTimezone'>,
    base: Date = new Date(),
): boolean {
    if (!theater || !theater.lines?.length) return false;
    if (schedule.date !== getScheduleDateKey(char, base)) return false;
    const anchorMinutes = clockToMinutes(theater.anchorTime || slot.startTime);
    if (anchorMinutes === null) return false;
    const wall = getScheduleWallClock(char, base);
    const nowMinutes = wall.getHours() * 60 + wall.getMinutes();
    const diff = nowMinutes - anchorMinutes;
    return diff >= 0 && diff <= MONITOR_THEATER_MAX_AGE_MINUTES;
}

function describeSlot(slot: ScheduleSlot): string {
    const parts = [`${slot.startTime} ${slot.activity}`];
    if (slot.location) parts.push(`地点：${slot.location}`);
    if (slot.description) parts.push(`描述：${clip(slot.description, 160)}`);
    return parts.join('；');
}

function buildRecentChatBlock(messages: Message[], charName: string, userName: string): string {
    const recent = messages.slice(-RECENT_MESSAGE_LIMIT);
    if (!recent.length) return '';
    const lines = recent
        .filter(msg => msg.type === 'text' || msg.type === 'voice' || msg.type === 'image' || msg.type === 'emoji')
        .map(msg => {
            const who = msg.role === 'user' ? userName : msg.role === 'assistant' ? charName : '系统';
            const body = msg.type === 'text' ? msg.content : `[${msg.type}]`;
            return `- ${who}：${clip(body, RECENT_MESSAGE_CLIP)}`;
        })
        .filter(Boolean);
    return lines.length ? lines.join('\n') : '';
}

export interface MonitorSceneContextInput {
    char: CharacterProfile;
    userProfile: UserProfile;
    room: MonitorRoom;
    location?: MonitorLocation | null;
    presence: MonitorPresence;
    schedule: DailySchedule | null;
    recentMessages: Message[];
    lastScene?: string;
    /** 手动重拍时用户填写的额外要求（角色动作 / 位置等）。 */
    extraRequirement?: string;
    base?: Date;
}

function collectSceneFacts(input: MonitorSceneContextInput): { parts: string[]; slot: ScheduleSlot | null; user: UserProfile } {
    const base = input.base ?? new Date();
    const user = resolveCharacterUser(input.userProfile, input.char);
    const parts: string[] = ['人物设定：', `姓名：${input.char.name}`];
    const description = clip(input.char.description, CHAR_DESCRIPTION_LIMIT);
    if (description) parts.push(`简介：${description}`);
    const persona = clip(input.char.systemPrompt, CHAR_PROMPT_LIMIT);
    if (persona) parts.push(`核心设定：${persona}`);
    const worldview = clip(input.char.worldview, CHAR_WORLDVIEW_LIMIT);
    if (worldview) parts.push(`所在世界：${worldview}`);

    if (input.presence === 'both') {
        parts.push('', `画面里还有用户「${user.name}」：`);
        const bio = clip(user.bio, USER_BIO_LIMIT);
        if (bio) parts.push(`资料：${bio}`);
    }

    const daylight = describeMonitorDaylight(input.char, base);
    parts.push('', `角色当地此刻时间：${formatMonitorWallClock(input.char, base)}（${daylight.label}）`);
    parts.push(`光线与天色要求：画面必须符合${daylight.label}——${daylight.guidance}；不要出现与当前时间不符的白天或夜晚光线。`);

    const schedule = input.schedule;
    const slotIndex = schedule ? getCurrentScheduleSlotIndex(schedule.slots, input.char, base) : -1;
    const slot = slotIndex >= 0 ? (schedule?.slots[slotIndex] ?? null) : null;
    if (slot) {
        parts.push('', '当前日程：', `- 正在：${describeSlot(slot)}`);
        const prev = schedule?.slots[slotIndex - 1];
        const next = schedule?.slots[slotIndex + 1];
        if (prev) parts.push(`- 上一段：${describeSlot(prev)}`);
        if (next) parts.push(`- 下一段：${describeSlot(next)}`);
    } else {
        parts.push('', '当前日程：今天这个时段还没有安排。');
    }

    const theaterFresh = Boolean(slot && schedule && isMonitorTheaterFresh(slot.theater, slot, schedule, input.char, base));
    const theaterLines = theaterFresh
        ? (slot?.theater?.lines?.map(line => clip(line.text, 120)).filter(Boolean).slice(-10) || [])
        : [];
    if (theaterLines.length) {
        const anchorTime = slot?.theater?.anchorTime || slot?.startTime || '';
        parts.push('', `刚刚窥视到的此刻片段（角色当地时间 ${anchorTime} 附近正在发生，可作为当前动作的延续参考，不要照抄）：`, clip(theaterLines.join(' '), THEATER_LIMIT));
    }

    const recentChat = buildRecentChatBlock(input.recentMessages, input.char.name, user.name);
    if (recentChat) parts.push('', '最近聊天：', recentChat);

    if (input.lastScene) parts.push('', `该房间上一次抓拍到的画面：${clip(input.lastScene, LAST_SCENE_LIMIT)}`);

    parts.push('', '机位信息：', `- 地点：${input.location?.name || '未命名地点'}`, `- 房间：${input.room.name}`);
    if (input.room.camLabel) parts.push(`- 摄像头：${input.room.camLabel}`);
    if (input.room.installDescription) parts.push(`- 安装位置与视角：${clip(input.room.installDescription, 200)}`);

    parts.push('', `画面里此刻有谁：${input.presence === 'both' ? `${input.char.name} 和 ${user.name} 都在画面里` : `只有 ${input.char.name}`}。`);
    if (input.extraRequirement && input.extraRequirement.trim()) {
        parts.push('', `用户对这次画面的额外要求（请自然融入画面）：${clip(input.extraRequirement, 200)}`);
    }
    return { parts, slot, user };
}

export function buildMonitorCaptureMessages(input: MonitorSceneContextInput): Array<{ role: 'system' | 'user'; content: string }> {
    const system = [
        '你是监控摄像头抓拍的画面导演，要写一段可以直接交给文生图模型的画面描述。',
        '只输出两行，不要解释、不要引号、不要 Markdown、不要编号：',
        '第一行以「画面：」开头，写这一瞬间摄像头拍到的具体画面：人物在做什么、表情动作、衣着、周围环境、光线、镜头构图，不要出现任何文字或水印。',
        `第二行以「摘要：」开头，用不超过 ${SUMMARY_LIMIT} 字概括这一幕（以后续拍时当「上次画面」参考）。`,
        '镜头沿用固定监控摄像头机位的安装位置与拍摄方向（如墙角高处俯拍），但抓拍时以画面中的人物为中心拉近 2 倍（约 2 倍变焦）：人物位于画面中心并占据主体，形成更近的中近景，同时仍能看出同一房间的布局与陈设；不要电影感特写、不要平视人像角度、不要更换机位或改变拍摄方向。',
        '光线、明暗与窗外天色必须严格匹配提供的当前角色当地时间与时段（夜晚就是夜晚：窗外漆黑或夜景、室内靠灯光；白天才是自然日光），不要出现时间错乱。',
        `画面描述不超过 ${SCENE_LIMIT} 字，紧贴当前日程与机位，不要改变人物的根本外观。`,
    ].join('\n');
    const { parts } = collectSceneFacts(input);
    parts.push('', '请写这一幕监控抓拍。');
    return [
        { role: 'system', content: system },
        { role: 'user', content: parts.join('\n') },
    ];
}

/** 解析抓拍文本模型输出的「画面：」与「摘要：」。 */
export function parseMonitorCaptureReply(raw: string, maxSceneLength: number = SCENE_LIMIT): { scene: string; summary: string } {
    const cleaned = String(raw ?? '')
        .replace(/```[a-z]*\n?/gi, '')
        .replace(/\r\n?/g, '\n')
        .trim();
    let scene = '';
    let summary = '';
    for (const line of cleaned.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const sceneMatch = trimmed.match(/^(?:画面|描述)\s*[：:]\s*(.+)$/);
        if (sceneMatch) { scene = sceneMatch[1].trim(); continue; }
        const summaryMatch = trimmed.match(/^(?:摘要|概括)\s*[：:]\s*(.+)$/);
        if (summaryMatch) { summary = summaryMatch[1].trim(); continue; }
        if (!scene) scene = trimmed;
    }
    const finalScene = cleanSceneText(scene || cleaned, maxSceneLength);
    if (!finalScene) throw new Error('模型没有返回画面描述，可以再试一次');
    const finalSummary = clip(summary || finalScene, SUMMARY_LIMIT);
    return { scene: finalScene, summary: finalSummary };
}

type RefKind = 'char' | 'user' | 'room';

interface BuiltReferencePlan {
    reference: Blob | null;
    userReference: Blob | null;
    sceneReference: Blob | null;
    prompt: string;
    count: number;
}

function buildReferencePlan(params: {
    scene: string;
    char: CharacterProfile;
    user: UserProfile;
    room: MonitorRoom;
    location?: MonitorLocation | null;
    presence: MonitorPresence;
    blobs: Record<RefKind, Blob | null>;
    max: number;
    daylight?: MonitorDaylightInfo;
}): BuiltReferencePlan {
    const ordered: Array<{ kind: RefKind; blob: Blob }> = [];
    for (const kind of ['char', 'user', 'room'] as RefKind[]) {
        const blob = params.blobs[kind];
        if (blob) ordered.push({ kind, blob });
    }
    const chosen = ordered.slice(0, Math.max(0, params.max));
    const legend: string[] = [];
    chosen.forEach((item, index) => {
        const label = `图${index + 1}`;
        if (item.kind === 'char') legend.push(`${label}是角色「${params.char.name}」的参考图，保持长相、发型与体型一致。`);
        else if (item.kind === 'user') legend.push(`${label}是用户「${params.user.name}」的参考图，保持长相与衣着一致。`);
        else legend.push(`${label}是该房间的固定机位空镜，保持房间布局、机位视角、拍摄角度与家具陈设不变；光线、明暗与窗外天色按当前时间调整，不要照搬空镜的光线时段。`);
    });
    const hasRoomRef = chosen.some(item => item.kind === 'room');
    const extra: string[] = [];
    if (!hasRoomRef && params.presence !== 'empty') {
        const where = [params.location?.name, params.room.name].filter(Boolean).join('的');
        const install = clip(params.room.installDescription, 160);
        extra.push(`房间环境：${where || '房间'}${install ? `，${install}` : ''}，保持固定机位与陈设稳定。`);
    }
    const who = params.presence === 'both'
        ? `${params.char.name}和${params.user.name}`
        : params.char.name;
    if (hasRoomRef) {
        const roomIndex = chosen.findIndex(item => item.kind === 'room');
        extra.push(`镜头沿用图${roomIndex + 1}空镜的固定监控摄像头机位、拍摄方向与房间布局，但抓拍时以${who}为中心拉近 2 倍（约 2 倍变焦），人物位于画面中心并占据主体；保持同一房间的陈设与视角关系，不要换成电影特写、平视人像角度或别的机位方向。`);
    } else {
        extra.push(`镜头是固定的监控摄像头机位：略高机位，抓拍时以${who}为中心拉近 2 倍（约 2 倍变焦），人物位于画面中心并占据主体，同时保留房间主要区域与陈设；不要电影感特写、不要平视人像角度、不要换机位方向。`);
    }
    if (params.daylight) {
        extra.push(`当前时间是${params.daylight.label}，光线与天色必须符合：${params.daylight.guidance}。不要照搬参考图或空镜里的光线时段，晚上必须是夜晚灯光与暗环境，不能拍成白天。`);
    }
    if (params.room.installDescription) extra.push(`机位安装位置与视角：${clip(params.room.installDescription, 160)}。`);
    extra.push(`画面里是${who}。这是监控摄像头拍到的真实画面，自然生活感，不要出现水印或画面文字。`);
    const prompt = [params.scene, legend.join(' '), extra.join(' ')].filter(Boolean).join('\n');
    return {
        reference: chosen.find(item => item.kind === 'char')?.blob ?? null,
        userReference: chosen.find(item => item.kind === 'user')?.blob ?? null,
        sceneReference: chosen.find(item => item.kind === 'room')?.blob ?? null,
        prompt,
        count: chosen.length,
    };
}

/** 生图接口因多张参考图被拒（4xx）时返回 true。 */
export function isMultiImageRejectionError(error: unknown): boolean {
    const message = String((error as any)?.message ?? '');
    return /生图接口返回\s*4\d\d/.test(message);
}

export interface MonitorCaptureInput extends MonitorSceneContextInput {
    apiConfig: APIConfig;
    settings: MonitorSettings;
    signal?: AbortSignal;
}

export interface MonitorCaptureResult {
    token: string;
    scene: string;
    summary: string;
    referenceCount: number;
}

export async function captureMonitorShot(input: MonitorCaptureInput): Promise<MonitorCaptureResult> {
    if (input.presence === 'empty') throw new Error('空房间不生成人物画面');
    if (!isImageGenApiReady(input.apiConfig.imageGenApi)) throw new Error('生图接口还没接入');

    const raw = await requestMonitorText({
        apiConfig: input.apiConfig,
        char: input.char,
        messages: buildMonitorCaptureMessages(input),
        temperature: 0.8,
        purpose: '监控抓拍画面',
        signal: input.signal,
    });
    const { scene, summary } = parseMonitorCaptureReply(raw, SCENE_LIMIT);
    if (input.signal?.aborted) throw new DOMException('已取消', 'AbortError');

    const user = resolveCharacterUser(input.userProfile, input.char);
    const charRefValue = pickCharacterReferenceImages(input.char)[0];
    const userRefValue = input.presence === 'both' ? user.imageGenReference : undefined;
    const emptyImageValue = resolveMonitorEmptyImage(input.room, getMonitorEmptyPeriod(input.char, input.base));
    const [charBlob, userBlob, roomBlob] = await Promise.all([
        charRefValue ? imageValueToBlob(charRefValue) : Promise.resolve(null),
        userRefValue ? imageValueToBlob(userRefValue) : Promise.resolve(null),
        emptyImageValue ? imageValueToBlob(emptyImageValue) : Promise.resolve(null),
    ]);
    if (input.signal?.aborted) throw new DOMException('已取消', 'AbortError');

    const blobs: Record<RefKind, Blob | null> = { char: charBlob, user: userBlob, room: roomBlob };
    const max = resolveReferenceLimit(input.settings.referenceLimit);
    const daylight = describeMonitorDaylight(input.char, input.base);
    const plan = buildReferencePlan({
        scene, char: input.char, user, room: input.room, location: input.location, presence: input.presence, blobs, max, daylight,
    });

    const run = async (current: BuiltReferencePlan) => generateChatImage({
        config: input.apiConfig.imageGenApi!,
        prompt: current.prompt,
        stylePrompt: input.apiConfig.imageGenApi?.prompt,
        reference: current.reference,
        userReference: current.userReference,
        sceneReference: current.sceneReference,
        signal: input.signal,
    });

    let blob: Blob;
    let usedCount = plan.count;
    try {
        blob = await run(plan);
    } catch (error) {
        if (input.settings.referenceLimit === 'auto' && plan.count > 2 && isMultiImageRejectionError(error)) {
            rememberReferenceLimit(2);
            const fallback = buildReferencePlan({
                scene, char: input.char, user, room: input.room, location: input.location, presence: input.presence, blobs, max: 2, daylight,
            });
            blob = await run(fallback);
            usedCount = fallback.count;
        } else {
            throw error;
        }
    }

    const token = await persistGeneratedImage(blob);
    return { token, scene, summary, referenceCount: usedCount };
}

// ─── 对讲 ───────────────────────────────────────────────────

export interface MonitorTalkHistoryTurn {
    userText?: string;
    reply?: string;
}

export function buildMonitorTalkMessages(input: MonitorSceneContextInput & {
    userText: string;
    apiConfig?: Pick<APIConfig, 'ttsProvider' | 'voicePrompts' | 'elevenLabsModel'> | null;
    talkHistory?: MonitorTalkHistoryTurn[];
}): Array<{ role: 'system' | 'user'; content: string }> {
    const voiceLang = input.char.chatVoiceLang || '';
    const langLabel = voiceLang ? voiceLanguagePromptLabel(voiceLang) : '';
    const { parts } = collectSceneFacts(input);
    const talkText = clip(input.userText, 300);
    const voiceRule = voiceLang
        ? `必须只输出一组语音标签：<语音 emotion="情绪">${langLabel}台词</语音><字幕>对应的中文</字幕>。emotion 只能取 happy/sad/angry/fearful/disgusted/surprised/calm/fluent，情绪不强可省略。`
        : `必须只输出一组语音标签：<语音 emotion="情绪">台词</语音><字幕>同样的中文</字幕>。emotion 只能取 happy/sad/angry/fearful/disgusted/surprised/calm/fluent，情绪不强可省略。`;
    const systemLines = [
        `你是「${input.char.name}」。现在用户正通过监控摄像头的对讲功能和你说话，你能看到摄像头这边的画面，用户只能听到你的声音。`,
        '对讲必须发语音，不要打字，不要解释，不要输出标签以外的任何内容。',
        voiceRule,
        '语气自然口语化，贴合你的人设和此刻在做的事，一句话到两句话即可。',
    ];
    const voiceNotes = clip(input.char.voiceProfile?.notes, 200);
    if (voiceNotes) systemLines.push(`角色声音备注：${voiceNotes}`);
    const actingGuide = resolveTtsActingGuide(input.apiConfig || undefined);
    if (actingGuide) systemLines.push(`语音表演指南（按它给台词加语气/表演标记）：\n${clip(actingGuide, 1200)}`);
    const system = systemLines.join('\n');
    const history = (input.talkHistory || [])
        .map(turn => ({
            userText: clip(turn.userText, 120),
            reply: clip(turn.reply, 120),
        }))
        .filter(turn => turn.userText || turn.reply)
        .slice(-6);
    if (history.length) {
        parts.push('', '最近的对讲记录（只用来延续对话，不要复述）：');
        for (const turn of history) {
            if (turn.userText) parts.push(`我：${turn.userText}`);
            if (turn.reply) parts.push(`你：${turn.reply}`);
        }
    }
    parts.push('', `用户通过监控对讲对你说：${talkText || '（喂？）'}`, '', '请只回复一组语音标签。');
    return [
        { role: 'system', content: system },
        { role: 'user', content: parts.join('\n') },
    ];
}

/** 解析对讲模型输出的语音标签。 */
export function parseMonitorVoiceReply(raw: string): { displayText: string; speechText: string; emotion?: string } {
    const text = String(raw ?? '').trim();
    const voiceMatch = text.match(/<语音(?:\s+emotion\s*=\s*["']?([^"'\s>]+)["']?)?\s*>([\s\S]*?)<\/语音>/i);
    const subtitleMatch = text.match(/<字幕>([\s\S]*?)<\/字幕>/i);
    const speechText = clip(voiceMatch?.[2] || '', 600);
    const subtitle = clip(subtitleMatch?.[1] || '', 600);
    if (!speechText && !subtitle) throw new Error('模型没有返回语音内容，可以再试一次');
    const emotionRaw = String(voiceMatch?.[1] || '').trim().toLowerCase();
    const emotion = VOICE_EMOTIONS.has(emotionRaw) ? emotionRaw : undefined;
    return {
        speechText: speechText || subtitle,
        displayText: subtitle || speechText,
        emotion,
    };
}

export interface MonitorTalkResult {
    displayText: string;
    speechText: string;
    emotion?: string;
    audioUrl: string | null;
    ttsUnavailable: boolean;
    ttsError?: string;
}

async function synthesizeMonitorVoice(params: {
    char: CharacterProfile;
    apiConfig: APIConfig;
    speechText: string;
    emotion?: string;
}): Promise<string | null> {
    if (!canSynthesizeSpeech(params.char, params.apiConfig)) return null;
    const ttsText = cleanTextForTtsProvider(params.speechText, params.apiConfig);
    if (!ttsText || ttsText.length < 1) return null;
    return synthesizeSpeech(ttsText, params.char, params.apiConfig, {
        languageBoost: params.char.chatVoiceLang || undefined,
        groupId: params.apiConfig.minimaxGroupId || undefined,
        emotion: params.emotion,
    });
}

export async function requestMonitorTalk(input: MonitorSceneContextInput & {
    apiConfig: APIConfig;
    userText: string;
    talkHistory?: MonitorTalkHistoryTurn[];
    signal?: AbortSignal;
}): Promise<MonitorTalkResult> {
    const raw = await requestMonitorText({
        apiConfig: input.apiConfig,
        char: input.char,
        messages: buildMonitorTalkMessages(input),
        temperature: 0.85,
        purpose: '监控对讲',
        signal: input.signal,
    });
    const parsed = parseMonitorVoiceReply(raw);
    let audioUrl: string | null = null;
    let ttsUnavailable = false;
    let ttsError: string | undefined;
    try {
        audioUrl = await synthesizeMonitorVoice({
            char: input.char,
            apiConfig: input.apiConfig,
            speechText: parsed.speechText,
            emotion: parsed.emotion,
        });
        if (!audioUrl) ttsUnavailable = true;
    } catch (error: any) {
        if (error?.name === 'AbortError') throw error;
        ttsUnavailable = true;
        ttsError = String(error?.message || '语音合成失败');
    }
    return { ...parsed, audioUrl, ttsUnavailable, ttsError };
}

/** 回放里重听一段对讲：按记录里保存的语音原文重新合成。 */
export async function resynthesizeMonitorTalk(record: MonitorRecord, char: CharacterProfile, apiConfig: APIConfig): Promise<string | null> {
    const text = record.speechText || record.text || '';
    if (!text.trim()) return null;
    return synthesizeMonitorVoice({ char, apiConfig, speechText: text, emotion: record.emotion });
}

/** 对讲显示文本的统一清洗（去掉语音标签）。 */
export function cleanMonitorTalkDisplay(raw: string, apiConfig: APIConfig): string {
    return stripTtsMarkupForDisplay(String(raw ?? ''), apiConfig).trim();
}

// ─── 记录与分享 ─────────────────────────────────────────────

export function createMonitorRecordBase(params: {
    id: string;
    char: CharacterProfile;
    room: MonitorRoom;
    location?: MonitorLocation | null;
    kind: 'shot' | 'talk';
    presence: MonitorPresence;
    base?: Date;
}): MonitorRecord {
    const base = params.base ?? new Date();
    return {
        id: params.id,
        charId: params.char.id,
        roomId: params.room.id,
        roomName: params.room.name,
        locationId: params.room.locationId,
        locationName: params.location?.name || '未命名地点',
        kind: params.kind,
        capturedAt: base.getTime(),
        dateKey: getScheduleDateKey(params.char, base),
        presence: params.presence,
    };
}

/** 组装分享到聊天的卡片内容与 metadata（messageFormat / MessageItem 共用同一套字段）。 */
export function buildMonitorSharePayload(record: MonitorRecord, exposed: boolean): {
    content: string;
    metadata: {
        roomName: string;
        locationName: string;
        kind: 'shot' | 'talk';
        capturedAt: number;
        blobRefs: string[];
        text?: string;
        talk?: { userText?: string; reply?: string };
        exposed: boolean;
    };
} {
    const kindLabel = record.kind === 'talk' ? '对讲' : '抓拍';
    return {
        content: `${record.locationName} · ${record.roomName} · ${kindLabel}`,
        metadata: {
            roomName: record.roomName,
            locationName: record.locationName,
            kind: record.kind,
            capturedAt: record.capturedAt,
            blobRefs: record.imageRef ? [record.imageRef] : [],
            text: record.text,
            talk: record.kind === 'talk' ? { userText: record.userText, reply: record.text } : undefined,
            exposed,
        },
    };
}

/** 找到该房间最近一次抓拍的画面描述，作为下一次抓拍的「上次画面」。 */
export function findLastRoomScene(records: MonitorRecord[], roomId: string): string | undefined {
    const latest = records
        .filter(record => record.roomId === roomId && record.kind === 'shot' && record.scene)
        .sort((a, b) => b.capturedAt - a.capturedAt)[0];
    return latest?.scene;
}

/** 监控实时画面与对讲所属的日程时段窗口（按角色当地墙上时间计算）。 */
export interface MonitorSlotWindow {
    /** 当前日程在 slots 中的下标；开始第一段日程之前为 -1。 */
    index: number;
    /** 当前时段起止的真实时间戳（左闭右开）。 */
    startAt: number;
    endAt: number;
    /** 当前时段开始时刻 HH:MM；开始第一段日程之前为 null。 */
    startTime: string | null;
    /** 同一角色当天同一时段的稳定标识，用于回放内隔离。 */
    key: string;
}

const formatWallDateKey = (date: Date): string => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/**
 * 计算某一时刻所属的日程时段窗口。
 * 传入当天日程 slots（角色当地日期与 timestamp 对应）；没有日程时退化为角色当地整天。
 */
export function getMonitorSlotWindowAt(
    slots: ScheduleSlot[] | null | undefined,
    char?: Pick<CharacterProfile, 'customTimezoneEnabled' | 'customTimezone'> | null,
    timestamp: number = Date.now(),
): MonitorSlotWindow {
    const base = new Date(timestamp);
    const wall = getScheduleWallClock(char, base);
    const dateKey = getScheduleDateKey(char, base);
    const tz = resolveCharTimeZone(char);
    const dayStartAt = wallClockToTimestamp(`${dateKey} 00:00:00`, tz);
    const nextDateKey = formatWallDateKey(new Date(wall.getFullYear(), wall.getMonth(), wall.getDate() + 1));
    const dayEndAt = wallClockToTimestamp(`${nextDateKey} 00:00:00`, tz);
    const parsed = (slots || [])
        .map((slot, index) => ({ slot, index, minutes: clockToMinutes(slot?.startTime) }))
        .filter((item): item is { slot: ScheduleSlot; index: number; minutes: number } => item.minutes !== null)
        .sort((a, b) => a.minutes - b.minutes);
    if (parsed.length === 0) {
        return { index: -1, startAt: dayStartAt, endAt: dayEndAt, startTime: null, key: `${dateKey}|all` };
    }
    const currentMinutes = wall.getHours() * 60 + wall.getMinutes();
    let activePos = -1;
    for (let i = parsed.length - 1; i >= 0; i--) {
        if (currentMinutes >= parsed[i].minutes) { activePos = i; break; }
    }
    if (activePos < 0) {
        const first = parsed[0];
        const firstStartAt = wallClockToTimestamp(`${dateKey} ${first.slot.startTime}:00`, tz);
        return {
            index: -1,
            startAt: dayStartAt,
            endAt: Number.isFinite(firstStartAt) && firstStartAt > dayStartAt ? firstStartAt : dayEndAt,
            startTime: null,
            key: `${dateKey}|pre`,
        };
    }
    const current = parsed[activePos];
    const startAt = wallClockToTimestamp(`${dateKey} ${current.slot.startTime}:00`, tz);
    const next = parsed[activePos + 1];
    let endAt = next
        ? wallClockToTimestamp(`${dateKey} ${next.slot.startTime}:00`, tz)
        : dayEndAt;
    if (!Number.isFinite(endAt) || endAt <= startAt) endAt = dayEndAt;
    return {
        index: current.index,
        startAt: Number.isFinite(startAt) ? startAt : dayStartAt,
        endAt,
        startTime: current.slot.startTime,
        key: `${dateKey}|${current.slot.startTime}`,
    };
}

export const isMonitorRecordInSlotWindow = (
    record: Pick<MonitorRecord, 'capturedAt'>,
    window: MonitorSlotWindow,
): boolean => record.capturedAt >= window.startAt && record.capturedAt < window.endAt;
