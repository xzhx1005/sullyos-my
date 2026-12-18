/**
 * MiniMax API endpoint resolution + native HTTP for Capacitor.
 *
 * Web/dev mode: prefers `/api/minimax/*` when a proxy exists.
 * Static web/file previews: falls back to MiniMax upstream directly.
 * Capacitor native: uses CapacitorHttp to bypass browser CORS.
 *
 * Region-aware: resolves upstream to either
 *   - 国内站   https://api.minimaxi.com   ('domestic', default)
 *   - 海外站   https://api.minimax.io     ('overseas')
 * The region is synced from OSContext via `setMinimaxRegion()` and also
 * forwarded on every request as `X-MiniMax-Region`, so server-side proxies
 * (Vite dev proxy, Vercel serverless, dev middleware) can route correctly.
 */

import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { MinimaxRegion } from '../types';
import { isStaticWebDeployment } from './staticWebDeployment';
import { summarizeHtmlErrorBody } from './networkFailureDiagnosis';

type MiniMaxResponseLike = {
  ok: boolean;
  status: number;
  json: () => Promise<any>;
};

const REGION_BASE_URLS: Record<MinimaxRegion, string> = {
  domestic: 'https://api.minimaxi.com',
  overseas: 'https://api.minimax.io',
};

// Proxy path → upstream endpoint (concatenated with region base).
const PROXY_ENDPOINTS: Record<string, string> = {
  '/api/minimax/t2a': '/v1/t2a_v2',
  '/api/minimax/stt': '/v1/speech_to_text',
  '/api/minimax/get-voice': '/v1/get_voice',
  '/api/minimax/music': '/v1/music_generation',
};

let currentRegion: MinimaxRegion = 'domestic';

export const normalizeMinimaxRegion = (raw: unknown): MinimaxRegion =>
  raw === 'overseas' ? 'overseas' : 'domestic';

export function setMinimaxRegion(region: MinimaxRegion | string | undefined | null): void {
  currentRegion = normalizeMinimaxRegion(region);
}

export function getMinimaxRegion(): MinimaxRegion {
  return currentRegion;
}

export function getMinimaxBaseUrl(region: MinimaxRegion = currentRegion): string {
  return REGION_BASE_URLS[normalizeMinimaxRegion(region)];
}

const isNative = (): boolean => {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
};

const getUpstreamUrl = (proxyPath: string, region: MinimaxRegion = currentRegion): string | null => {
  const endpoint = PROXY_ENDPOINTS[proxyPath];
  if (!endpoint) return null;
  return `${getMinimaxBaseUrl(region)}${endpoint}`;
};

const parseMinimaxJsonOrError = (raw: string): any => {
  const trimmed = (raw || '').trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    const summary = /^\s*<(?:!doctype|html|head|body)\b/i.test(trimmed)
      ? summarizeHtmlErrorBody(trimmed).headline
      : trimmed.slice(0, 200);
    return { error: summary };
  }
};

const wrapWebResponse = (response: Response): MiniMaxResponseLike => ({
  ok: response.ok,
  status: response.status,
  json: async () => parseMinimaxJsonOrError(await response.clone().text().catch(() => '')),
});

/**
 * Return the actual URL to fetch for a given proxy path.
 * Native platforms always hit the upstream directly (no CORS).
 */
export function resolveMinimaxUrl(proxyPath: string): string {
  const upstream = getUpstreamUrl(proxyPath);
  if (upstream && isNative()) {
    return upstream;
  }
  return proxyPath;
}

const normalizeHeaders = (headers: Record<string, string> = {}): Record<string, string> => {
  const normalized: Record<string, string> = {};
  Object.entries(headers).forEach(([k, v]) => {
    normalized[k.toLowerCase()] = v;
  });
  return normalized;
};

const withRegionHeader = (
  headers: Record<string, string> = {},
  region: MinimaxRegion,
): Record<string, string> => ({
  ...headers,
  'X-MiniMax-Region': region,
});

const buildUpstreamWebInit = (
  init: { method?: string; headers?: Record<string, string>; body?: string },
): { method?: string; headers?: Record<string, string>; body?: string } => {
  const headers = normalizeHeaders(init.headers || {});
  const groupId = (headers['x-minimax-group-id'] || '').trim();

  // MiniMax upstream CORS does not accept these custom headers.
  delete headers['x-minimax-api-key'];
  delete headers['x-minimax-group-id'];
  delete headers['x-minimax-region'];

  if (!groupId || !init.body) {
    return { ...init, headers };
  }

  try {
    const body = JSON.parse(init.body);
    if (body && typeof body === 'object' && !body.group_id) {
      body.group_id = groupId;
      return { ...init, headers, body: JSON.stringify(body) };
    }
  } catch {
    // Keep the original body when it is not JSON.
  }

  return { ...init, headers };
};

/**
 * 本机记住「这个源没有 /api/minimax 代理」。
 * 自定义域名挂在纯静态托管上时，白名单认不出它，请求会打到站点自己并被拒（400 POST not allowed）；
 * 撞过一次之后直接连官方，省掉每次语音都要先发一遍必然失败的请求。
 */
const PROXY_ABSENT_ORIGINS_KEY = 'sullyos_minimax_proxy_absent_v1';

const readProxyAbsentOrigins = (): string[] => {
  if (typeof localStorage === 'undefined') return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(PROXY_ABSENT_ORIGINS_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
};

const rememberProxyAbsent = (origin: string): void => {
  if (typeof localStorage === 'undefined' || !origin) return;
  try {
    const next = Array.from(new Set([...readProxyAbsentOrigins(), origin])).slice(-8);
    localStorage.setItem(PROXY_ABSENT_ORIGINS_KEY, JSON.stringify(next));
  } catch {
    // 存不进去不影响本次请求，下次再撞一次也只是多一个 400。
  }
};

const shouldBypassWebProxy = (proxyPath: string): boolean => {
  if (!PROXY_ENDPOINTS[proxyPath]) return false;
  if (typeof window === 'undefined') return false;
  if (isStaticWebDeployment(window.location.protocol, window.location.hostname)) return true;

  return readProxyAbsentOrigins().includes(window.location.origin);
};

const shouldRetryAgainstUpstream = (proxyPath: string, response: Response): boolean => {
  if (!PROXY_ENDPOINTS[proxyPath]) return false;
  if (response.status === 404 || response.status === 405) return true;

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  return contentType.includes('text/html') || contentType.includes('application/xhtml+xml');
};

/**
 * 代理路由被纯静态托管拒掉的样子：400 + 明文「POST not allowed」。
 * 404 / 405 与 HTML 已由 shouldRetryAgainstUpstream 覆盖，这里补上 400 这一档。
 * 只认这句固定答复，上游自己的 400 不会命中。
 */
const looksLikeMissingProxy = async (response: Response): Promise<boolean> => {
  if (response.status !== 400) return false;
  const text = await response.clone().text().catch(() => '');
  return /post\s+not\s+allowed|method\s+not\s+allowed/i.test(text);
};

const fetchUpstreamWeb = async (
  proxyPath: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
  region: MinimaxRegion,
): Promise<MiniMaxResponseLike> => {
  const upstream = getUpstreamUrl(proxyPath, region);
  if (!upstream) throw new Error(`No upstream mapping for ${proxyPath}`);
  return wrapWebResponse(await fetch(upstream, buildUpstreamWebInit(init)));
};

/**
 * A fetch-like wrapper that uses CapacitorHttp on native platforms
 * and safe JSON parsing on web. The current MiniMax region is
 * appended as `X-MiniMax-Region` so server-side proxies can route.
 */
export async function minimaxFetch(
  proxyPath: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<MiniMaxResponseLike> {
  const region = currentRegion;
  const enrichedInit = { ...init, headers: withRegionHeader(init.headers, region) };
  const url = resolveMinimaxUrl(proxyPath);

  if (!isNative()) {
    if (shouldBypassWebProxy(proxyPath)) {
      return fetchUpstreamWeb(proxyPath, enrichedInit, region);
    }

    try {
      const res = await fetch(url, enrichedInit);
      // Static preview servers can rewrite missing /api routes to index.html.
      if (shouldRetryAgainstUpstream(proxyPath, res)) {
        return fetchUpstreamWeb(proxyPath, enrichedInit, region);
      }
      // 自定义域名挂在纯静态托管上时，站点自己会拒掉 POST（400 POST not allowed）：这里没有代理，
      // 当场改连官方，并把这个源记在本机，后续直接连官方。
      if (PROXY_ENDPOINTS[proxyPath] && await looksLikeMissingProxy(res)) {
        if (typeof window !== 'undefined') rememberProxyAbsent(window.location.origin);
        return fetchUpstreamWeb(proxyPath, enrichedInit, region);
      }
      return wrapWebResponse(res);
    } catch (error) {
      if (PROXY_ENDPOINTS[proxyPath]) {
        return fetchUpstreamWeb(proxyPath, enrichedInit, region);
      }
      throw error;
    }
  }

  const response = await CapacitorHttp.request({
    url,
    method: enrichedInit.method || 'POST',
    headers: enrichedInit.headers || {},
    data: enrichedInit.body ? JSON.parse(enrichedInit.body) : undefined,
  });

  return {
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
    json: async () => typeof response.data === 'string'
      ? parseMinimaxJsonOrError(response.data)
      : response.data,
  };
}
