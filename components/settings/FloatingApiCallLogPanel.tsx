import React, { Suspense } from 'react';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import FloatingPanelFrame from './FloatingPanelFrame';

// 调用记录页和设置一样按需载入：悬浮球常驻，不该把整页日志组件塞进首屏。
const ApiCallLogModal = React.lazy(() => import('./ApiCallLogModal'));

/**
 * 悬浮球槽位选「调用记录」时的弹窗形态：不切换 App，直接叠在当前页面上。
 * 内容复用独立 App 的 embedded 形态，数据、分页、清空都不另写一份。
 */
export default function FloatingApiCallLogPanel({ close }: { close: () => void }) {
  useLocalBackHandler(() => { close(); return true; }, 1);
  return <FloatingPanelFrame title="调用记录">
    <Suspense fallback={<p role="status" className="p-5 text-sm text-slate-500">正在读取调用记录…</p>}>
      <div className="px-4 py-4">
        <ApiCallLogModal embedded isOpen onClose={close} />
      </div>
    </Suspense>
  </FloatingPanelFrame>;
}
