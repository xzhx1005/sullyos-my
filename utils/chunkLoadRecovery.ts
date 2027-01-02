/**
 * 懒加载 chunk 失败自愈 — "Importing a module script failed." 一键恢复
 *
 * 触发场景 (iOS Safari standalone PWA 高发):
 *  - PWA 从后台恢复瞬间网络连接还没拉起来, 此时点 App 图标触发的动态 import 失败;
 *  - 部署更新后旧 bundle 还驻留在内存里, 引用的旧 hash chunk 已从服务器消失 (404)。
 *  - 托管平台对缺失的 JS 回退返回首页 HTML (200 + 长缓存), 这个响应会被浏览器 HTTP 缓存
 *    长期记住, 单纯刷新页面仍会拿到 HTML, 必须用 cache: 'reload' 把正确的脚本重新写回缓存。
 *
 * 关键: Safari 会把"加载失败"缓存进模块表 — 同一 URL 在本页生命周期内再 import
 * 直接秒失败、不再发网络请求。所以"返回桌面再点进"永远修不好, 只有整页 reload
 * (用户侧表现为"大退重进") 才能恢复。这里做的就是把这次 reload 自动化。
 *
 * 防循环: sessionStorage 记录上次自动刷新时间, 冷却期内不再自刷 (留给手动按钮),
 * 避免服务器真把 chunk 弄丢时无限刷新。大退后 sessionStorage 自然清空, 护栏复位。
 */

const RELOAD_MARK_KEY = 'sullyos_chunk_reload_at';
const RELOAD_COOLDOWN_MS = 60_000;
const REPAIR_TIMEOUT_MS = 5_000;
const SW_WAIT_MS = 3_000;

export type ChunkAutoReloadResult = 'reloading' | 'offline' | 'cooldown' | 'storage-unavailable';

// EOF 本身不能证明是 chunk：JSON / 用户脚本也会报语法错误。
// 只为懒加载 Promise 的拒绝记录来源，保留原 Error 和堆栈（也兼容 frozen Error）。
const moduleLoadErrors = new WeakSet<object>();
export const markModuleLoadError = (error: unknown): void => {
    if (error !== null && typeof error === 'object') moduleLoadErrors.add(error);
};

const INCOMPLETE_MODULE_RE = /^(?:Unexpected EOF|Unexpected end of (?:input|script))\.?$/i;

/** 各浏览器动态 import / chunk 加载失败的报错指纹 (Safari / Chrome / Firefox / webpack 风格) */
const CHUNK_ERROR_RE = new RegExp(
    [
        'Importing a module script failed',          // iOS/macOS Safari
        'Failed to fetch dynamically imported module', // Chrome
        'error loading dynamically imported module',   // Firefox
        'Failed to load module script',                 // MIME/网络层失败
        'not a valid JavaScript MIME type',             // Safari: 'text/html' is not a valid JavaScript MIME type
        'server responded with a MIME type of ["\']?text/html', // Chromium: SPA fallback returned HTML for a module
        'Unable to preload CSS',                        // Vite __vitePreload CSS 依赖失败
        'ChunkLoadError',
        'Loading chunk \\S+ failed',
    ].join('|'),
    'i',
);

export const isChunkLoadError = (err: unknown): boolean => {
    const msg = err instanceof Error
        ? `${err.name}: ${err.message}`
        : typeof err === 'string' ? err : '';
    if (CHUNK_ERROR_RE.test(msg)) return true;
    return err instanceof Error
        && moduleLoadErrors.has(err)
        && err.name === 'SyntaxError'
        && INCOMPLETE_MODULE_RE.test(err.message.trim());
};

// AppID → Vite 懒加载 chunk 的文件名前缀（与 components/PhoneShell.tsx 的 lazyApp 指向同一批模块）。
// 仅用于恢复时在入口主包里找到该 App 的 chunk 地址，把被回退 HTML 污染的 HTTP 缓存重新写回。
const APP_CHUNK_PREFIX: Record<string, string> = {
    settings: 'Settings',
    api_call_log: 'ApiCallLogApp',
    photo_studio: 'PhotoStudioApp',
    buy_approval: 'BuyApprovalApp',
    extras: 'ExtrasApp',
    monitor: 'MonitorApp',
    character: 'Character',
    chat: 'Chat',
    group_chat: 'GroupChat',
    thememaker: 'LegacyBubbleMakerEntry',
    appearance: 'Appearance',
    gallery: 'Gallery',
    date: 'DateApp',
    user: 'UserApp',
    life_record: 'LifeRecordApp',
    journal: 'JournalApp',
    schedule: 'ScheduleApp',
    check_phone: 'CheckPhone',
    friend_feed: 'FriendFeedApp',
    faq: 'FAQApp',
    worldbook: 'WorldbookApp',
    browser: 'BrowserApp',
    call: 'CallApp',
    voice_designer: 'VoiceDesignerApp',
    memory_palace: 'MemoryPalaceApp',
    handbook: 'HandbookApp',
    qq_bridge: 'QQBridge',
    custom_app: 'CustomAppRunner',
    app_manager: 'AppManagerApp',
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const withTimeout = <T>(promise: Promise<T>, fallback: T): Promise<T> => new Promise(resolve => {
    let settled = false;
    const finish = (value: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
    };
    const timer = setTimeout(() => finish(fallback), REPAIR_TIMEOUT_MS);
    promise.then(value => finish(value), () => finish(fallback));
});

/**
 * 修复被托管平台回退 HTML 污染的 chunk HTTP 缓存。
 * 从入口主包里解析出该 App 的 chunk 地址，再用 cache: 'reload' 重新下载一次：
 * 正确的 JS 会写回浏览器缓存，下次整页刷新就能正常加载。
 */
async function repairChunkCache(appId: string | undefined): Promise<void> {
    const hint = appId ? APP_CHUNK_PREFIX[appId] : undefined;
    if (!hint || typeof document === 'undefined' || typeof fetch !== 'function') return;
    if (import.meta.env?.MODE === 'capacitor') return;
    const src = document.querySelector('script[type="module"][src]')?.getAttribute('src');
    if (!src) return;
    try {
        const mainUrl = new URL(src, document.baseURI || location.href);
        const mainResponse = await fetch(mainUrl.href, { cache: 'reload' });
        if (!mainResponse.ok) return;
        const source = await mainResponse.text();
        // 主包本身被回退成 HTML 时没有可解析的 chunk 映射。
        if (/^\s*</.test(source)) return;
        const match = source.match(new RegExp(`\\.\\/${escapeRegExp(hint)}-[A-Za-z0-9_-]{8,}\\.js`));
        if (!match) return;
        const chunkUrl = new URL(match[0].slice(2), mainUrl).href;
        const chunkResponse = await fetch(chunkUrl, { cache: 'reload' });
        if (!chunkResponse.ok) return;
        const contentType = chunkResponse.headers.get('content-type') || '';
        if (contentType && !/javascript|ecmascript/i.test(contentType)) {
            void chunkResponse.body?.cancel().catch(() => {});
            return;
        }
        // 读完响应，确保新内容完整落回 HTTP 缓存。
        await chunkResponse.arrayBuffer();
    } catch {
        // 恢复是尽力而为，失败后照常刷新页面。
    }
}

/**
 * 让最新版 Service Worker 尽快接管：触发更新、等待安装完成，并在有等待中的
 * Worker 时请求跳过等待。旧 Worker 可能持有旧入口或缺少 HTML 回退识别，
 * 不接管就会一直从旧缓存里取页面。
 */
async function refreshServiceWorker(): Promise<void> {
    const container = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (!container || typeof container.getRegistration !== 'function') return;
    let registration = await container.getRegistration().catch(() => undefined);
    if (!registration) {
        try {
            const base = new URL((import.meta.env && import.meta.env.BASE_URL) || '/', location.href);
            registration = await container.register(new URL('sw-keep-alive.js', base).href, {
                scope: base.href,
                updateViaCache: 'none',
            });
        } catch {
            return;
        }
    }
    try { await registration.update(); } catch { /* 离线时保留现有 Worker */ }
    const installing = registration.installing;
    if (installing) {
        await new Promise<void>(resolve => {
            const done = () => {
                if (installing.state === 'installing') return;
                clearTimeout(timer);
                installing.removeEventListener('statechange', done);
                resolve();
            };
            const timer = setTimeout(() => {
                installing.removeEventListener('statechange', done);
                resolve();
            }, SW_WAIT_MS);
            installing.addEventListener('statechange', done);
            done();
        });
    }
    const waiting = registration.waiting;
    if (!waiting) return;
    await new Promise<void>(resolve => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            container.removeEventListener?.('controllerchange', finish);
            resolve();
        };
        const timer = setTimeout(finish, SW_WAIT_MS);
        container.addEventListener?.('controllerchange', finish);
        try { waiting.postMessage({ type: 'SULLY_ACTIVATE_UPDATE' }); }
        catch { finish(); }
    });
}

/**
 * 整页刷新前的资源修复：修正失败的 App chunk 缓存，并让最新版 SW 接管。
 * 全部步骤都有超时，最坏情况下也会继续刷新页面。
 */
export const prepareChunkRecovery = async (resetKey?: string): Promise<void> => {
    const appId = resetKey?.split(':')[0];
    await Promise.all([
        withTimeout(repairChunkCache(appId), undefined),
        withTimeout(refreshServiceWorker(), undefined),
    ]);
};

/**
 * 尝试自动整页刷新来恢复 chunk 加载失败。
 * 明确离线时保留当前页面，不消耗冷却额度；联网后由用户手动重试。
 * 返回发起刷新或阻止刷新的原因，调用方据此展示手动恢复提示。
 */
export const tryAutoReloadForChunkError = (beforeReload?: () => Promise<unknown> | void): ChunkAutoReloadResult => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'offline';
    try {
        const last = parseInt(sessionStorage.getItem(RELOAD_MARK_KEY) || '0', 10) || 0;
        const now = Date.now();
        if (now - last < RELOAD_COOLDOWN_MS) return 'cooldown';
        sessionStorage.setItem(RELOAD_MARK_KEY, String(now));
    } catch {
        // sessionStorage 不可用时没法防刷新循环 → 不自动刷, 走手动按钮兜底
        return 'storage-unavailable';
    }
    const reload = () => window.location.reload();
    if (beforeReload) {
        void Promise.resolve().then(beforeReload).catch(() => {}).then(reload);
    } else {
        reload();
    }
    return 'reloading';
};
