import { Capacitor } from '@capacitor/core';

export type DeploymentSource = 'official' | 'unofficial' | 'unknown';

// infra/amsg-relay/relay.py 的 ALLOWED_ORIGINS 按这份名单放行，utils/amsgRelay.test.ts 对照两边
export const OFFICIAL_HOSTS = new Set([
  'qegj567-cloud.github.io',
  'sully-os-nu.vercel.app',
  'friedsully.com',
]);

const OFFICIAL_IOS_BUNDLE_ID = 'com.friedsully.os';
// 官方苹果开发者团队编号（10 位大写字母和数字），已在真机上用原生插件读出核对过。
// 不在这里的团队签出来的包都判为非官方：照常显示来源提示，不上报使用统计，不能用官方中转。
const OFFICIAL_IOS_TEAM_IDS: ReadonlySet<string> = new Set(['M64BGP2R68']);

export function classifyWebDeployment(href: string): DeploymentSource {
  try {
    const { protocol, hostname } = new URL(href);
    if (protocol !== 'http:' && protocol !== 'https:') return 'unknown';
    if (OFFICIAL_HOSTS.has(hostname)) return 'official';
    // Local hostnames and IP addresses cannot establish who supplied the app.
    if (!hostname.includes('.') || hostname.endsWith('.localhost') || hostname.endsWith('.local')
      || hostname.startsWith('[') || /^\d+(\.\d+){3}$/.test(hostname)) return 'unknown';
    return 'unofficial';
  } catch {
    return 'unknown';
  }
}

/** iOS：包名与实际签名的团队编号都对得上才算官方。officialTeamIds 只给测试换名单用。 */
export function classifyIosDeployment(
  info: unknown,
  officialTeamIds: ReadonlySet<string> = OFFICIAL_IOS_TEAM_IDS,
): DeploymentSource {
  if (!info || typeof info !== 'object') return 'unknown';
  const { bundleId, teamId } = info as Record<string, unknown>;
  if (typeof bundleId !== 'string' || !bundleId.trim() || typeof teamId !== 'string') return 'unknown';
  // 模拟器和没签名的包读不出团队编号，原生侧回空串。
  if (!/^[A-Z0-9]{10}$/.test(teamId)) return 'unknown';
  return bundleId === OFFICIAL_IOS_BUNDLE_ID && officialTeamIds.has(teamId) ? 'official' : 'unofficial';
}

export async function detectDeploymentSource(href: string): Promise<DeploymentSource> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!Capacitor.isNativePlatform()) return classifyWebDeployment(href);
    const platform = Capacitor.getPlatform();
    const plugin = platform === 'ios' ? 'AppIdentity' : '';
    if (!plugin || !Capacitor.isPluginAvailable(plugin)) return 'unknown';
    // No network or update check: read the installed package's own signing identity.
    // Old/broken bridges must not leave the startup screen waiting indefinitely.
    const identity = async (): Promise<DeploymentSource> => {
      const { getInstalledIosAppInfo } = await import('./iosAppIdentity');
      return classifyIosDeployment(await getInstalledIosAppInfo());
    };
    return await Promise.race([
      identity(),
      new Promise<DeploymentSource>(resolve => { timeout = setTimeout(() => resolve('unknown'), 3000); }),
    ]);
  } catch {
    return 'unknown';
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

let currentSource: Promise<DeploymentSource> | undefined;

/**
 * 当前这次启动的来源，只识别一次。来源提示和使用统计都从这里取，原生身份不读两遍。
 * 没有页面地址（非浏览器环境）时传空串，结果是 unknown。
 */
export const getDeploymentSource = (): Promise<DeploymentSource> =>
  currentSource ??= detectDeploymentSource(globalThis.location?.href ?? '');
