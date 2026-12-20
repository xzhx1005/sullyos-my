import React, { useLayoutEffect, useRef } from 'react';
import { handleLocalBack } from '../../utils/localBackHandlers';

/**
 * 悬浮球弹窗外壳（设置面板与调用记录共用）：遮罩、卡片、标题栏、关闭键、焦点限制与 Escape。
 * 返回／关闭统一走 handleLocalBack，由面板自己注册的返回处理器决定行为。
 */
export default function FloatingPanelFrame({ title, children }: { title: string; children: React.ReactNode }) {
    const panel = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        if (!panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true });
    }, [title]);
    return <div className="floating-settings-overlay">
        <div className="absolute inset-0 bg-black/35" onClick={() => handleLocalBack()} />
        <section ref={panel} role="dialog" aria-modal="true" aria-label={title}
            tabIndex={-1} className="floating-settings-panel sully-system-ui" onKeyDown={event => {
                if (event.defaultPrevented || (event.target as Element).closest('dialog[open], .navigation-picker')) return;
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); handleLocalBack(); }
                if (event.key !== 'Tab') return;
                const controls = Array.from(panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href], textarea, select, summary, [tabindex="0"]'))
                    .filter(node => node.getClientRects().length && !node.closest('[hidden], [inert]'));
                const first = controls[0], last = controls.at(-1);
                if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last?.focus(); }
                else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }}>
            <header className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-2">
                <h1 className="text-base font-semibold text-slate-700">{title}</h1>
                <button type="button" className="min-h-11 px-2 text-sm text-slate-600" onClick={() => handleLocalBack()}>关闭</button>
            </header>
            <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {children}
            </div>
        </section>
    </div>;
}
