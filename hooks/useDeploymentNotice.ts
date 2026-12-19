/**
 * 自用版停用了启动时的「版本来源提醒」。
 *
 * 原来的实现会在确认来源之前一直挡住开机流程和其它启动提示，非官方域名还会弹一个
 * 必须点「确定」的公告。这里直接返回「不拦截」，弹窗就不会再出现，开机照常往下走。
 * 来源识别本身（utils/deploymentSource.ts）保留，使用统计等地方仍按需读取。
 */
import type { DeploymentSource } from '../utils/deploymentSource';

export function useDeploymentNotice(): {
  source: DeploymentSource | 'checking';
  blocked: boolean;
  accept: () => void;
} {
  const source: DeploymentSource = 'official';
  return {
    source,
    blocked: false,
    accept: () => {},
  };
}
