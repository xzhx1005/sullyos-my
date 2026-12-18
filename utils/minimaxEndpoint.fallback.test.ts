// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const PROXY_ABSENT_KEY = 'sullyos_minimax_proxy_absent_v1';
const UPSTREAM_T2A = 'https://api.minimaxi.com/v1/t2a_v2';

const jsonResponse = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json;charset=utf-8' },
});

beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
});

afterEach(() => vi.unstubAllGlobals());

describe('MiniMax 代理缺失时的回退', () => {
    it('自定义域名上的静态站拒掉 POST 时改连官方，并记住本机', async () => {
        const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
            const url = String(input);
            if (url.startsWith('/api/minimax/')) {
                return jsonResponse({ code: 'bad_request', message: 'POST not allowed', status: 400 }, 400);
            }
            return jsonResponse({ data: { audio: '49443300' }, base_resp: { status_code: 0 } });
        });
        vi.stubGlobal('fetch', fetchMock);

        const { minimaxFetch } = await import('./minimaxEndpoint');
        const first = await minimaxFetch('/api/minimax/t2a', { method: 'POST', body: '{}' });

        expect(first.ok).toBe(true);
        expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual(['/api/minimax/t2a', UPSTREAM_T2A]);
        expect(localStorage.getItem(PROXY_ABSENT_KEY)).toContain(window.location.origin);

        // 第二次直接用官方地址，不再先撞一遍静态站。
        const second = await minimaxFetch('/api/minimax/t2a', { method: 'POST', body: '{}' });
        expect(second.ok).toBe(true);
        expect(String(fetchMock.mock.calls[2][0])).toBe(UPSTREAM_T2A);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('上游自己的 400 不做回退，照实返回', async () => {
        const fetchMock = vi.fn(async () => jsonResponse({
            base_resp: { status_code: 1004, status_msg: 'invalid api key' },
        }, 400));
        vi.stubGlobal('fetch', fetchMock);

        const { minimaxFetch } = await import('./minimaxEndpoint');
        const result = await minimaxFetch('/api/minimax/t2a', { method: 'POST', body: '{}' });

        expect(result.ok).toBe(false);
        expect(result.status).toBe(400);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(localStorage.getItem(PROXY_ABSENT_KEY)).toBeNull();
    });
});
