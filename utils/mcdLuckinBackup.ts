/**
 * 麦当劳 / 瑞幸 点单功能已下线（入口、小程序、MCP 调用均已移除），但用户本机
 * 曾保存的 token / 启用开关仍留在 localStorage，旧备份里也带 mcdLocal / luckinLocal 段。
 *
 * 这里只保留「备份导出 / 导入」所需的纯 localStorage 读写，让旧备份仍能恢复、
 * 新备份继续把这两个键带走（设置键与已产生数据不丢）。不含任何网络 / MCP 调用。
 *
 * 对应 localStorage 键：
 *   aetheros.mcd.mcpToken     aetheros.mcd.mcpEnabled
 *   aetheros.luckin.mcpToken  aetheros.luckin.mcpEnabled
 */

const MCD_TOKEN_KEY = 'aetheros.mcd.mcpToken';
const MCD_ENABLED_KEY = 'aetheros.mcd.mcpEnabled';
const LUCKIN_TOKEN_KEY = 'aetheros.luckin.mcpToken';
const LUCKIN_ENABLED_KEY = 'aetheros.luckin.mcpEnabled';

export function exportMcdLocal(): Record<string, string> | undefined {
    try {
        const out: Record<string, string> = {};
        const tk = localStorage.getItem(MCD_TOKEN_KEY); if (tk) out[MCD_TOKEN_KEY] = tk;
        const en = localStorage.getItem(MCD_ENABLED_KEY); if (en) out[MCD_ENABLED_KEY] = en;
        return Object.keys(out).length ? out : undefined;
    } catch { return undefined; }
}

export function importMcdLocal(data: Record<string, string> | null | undefined): void {
    if (!data || typeof data !== 'object') return;
    try {
        if (typeof data[MCD_TOKEN_KEY] === 'string') localStorage.setItem(MCD_TOKEN_KEY, data[MCD_TOKEN_KEY]);
        if (typeof data[MCD_ENABLED_KEY] === 'string') localStorage.setItem(MCD_ENABLED_KEY, data[MCD_ENABLED_KEY]);
    } catch { /* ignore */ }
}

export function exportLuckinLocal(): Record<string, string> | undefined {
    try {
        const out: Record<string, string> = {};
        const tk = localStorage.getItem(LUCKIN_TOKEN_KEY); if (tk) out[LUCKIN_TOKEN_KEY] = tk;
        const en = localStorage.getItem(LUCKIN_ENABLED_KEY); if (en) out[LUCKIN_ENABLED_KEY] = en;
        return Object.keys(out).length ? out : undefined;
    } catch { return undefined; }
}

export function importLuckinLocal(data: Record<string, string> | null | undefined): void {
    if (!data || typeof data !== 'object') return;
    try {
        if (typeof data[LUCKIN_TOKEN_KEY] === 'string') localStorage.setItem(LUCKIN_TOKEN_KEY, data[LUCKIN_TOKEN_KEY]);
        if (typeof data[LUCKIN_ENABLED_KEY] === 'string') localStorage.setItem(LUCKIN_ENABLED_KEY, data[LUCKIN_ENABLED_KEY]);
    } catch { /* ignore */ }
}
