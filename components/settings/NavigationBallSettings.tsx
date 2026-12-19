import React, { useEffect, useId, useRef, useState } from 'react';
import { resetNavigationBallPosition, setNavigationBallEnabled, setNavigationBallIcon, setNavigationBallSlot, useNavigationBallEnabled, useNavigationBallIcon, useNavigationBallSlots } from '../../utils/navigationBall';
import { describeNavigationShortcut, type ShortcutCharacter, type ShortcutResources } from '../../utils/navigationShortcuts';
import { FloatingSettingsContext, useSettingsFocus } from '../../utils/settingsNavigation';
import { useOS } from '../../context/OSContext';
import { AppID } from '../../types';
import { trackEvent } from '../../utils/analytics';
import { processImage } from '../../utils/file';
const NavigationSlotPicker = React.lazy(() => import('./NavigationSlotPicker'));
// Only mounted when a slot is being edited. Project titles, never message/book bodies.
function SlotPickerWithResources(props: React.ComponentProps<typeof NavigationSlotPicker>) {
  const { groups = [], worldbooks = [] } = useOS();
  const resources = React.useMemo(() => ({
    [AppID.GroupChat]: groups.map(item => ({ id: item.id, name: item.name })),
    [AppID.Worldbook]: worldbooks.map(item => ({ id: item.id, name: item.title })),
  }), [groups, worldbooks]);
  return <NavigationSlotPicker {...props} resources={props.resources || resources} />;
}
export default function NavigationBallSettings({ characters = [], resources }: { characters?: readonly ShortcutCharacter[]; resources?: ShortcutResources }) {
  const enabled = useNavigationBallEnabled();
  const slots = useNavigationBallSlots();
  const icon = useNavigationBallIcon();
  const iconInput = useRef<HTMLInputElement>(null);
  const [iconBusy, setIconBusy] = useState(false);
  const [iconStatus, setIconStatus] = useState<{ text: string; error: boolean } | null>(null);
  const applyIcon = async (file: File) => {
    setIconBusy(true);
    try {
      setNavigationBallIcon(await processImage(file, { maxWidth: 256, quality: 0.9 }));
      trackEvent('更换悬浮球图片'); setIconStatus({ text: '图片已更新，悬浮球立即生效。', error: false });
    } catch (error) {
      setIconStatus({ text: error instanceof Error ? error.message : '图片读取失败', error: true });
    } finally { setIconBusy(false); }
  };
  const section = useRef<HTMLElement>(null);
  const floating = React.useContext(FloatingSettingsContext);
  const [expanded, setExpanded] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const contentId = useId();
  const [editingSlot, setEditingSlot] = useState<number | null>(null);
  const [positionReset, setPositionReset] = useState(false);
  useSettingsFocus('navigation', () => { setExpanded(true); setFocusRequest(value => value + 1); });
  useEffect(() => {
    if (focusRequest) section.current?.scrollIntoView({ block: 'start' });
  }, [focusRequest]);
  return <section ref={section} className="bg-[#fffefe] rounded-3xl p-5 shadow-[0_8px_24px_rgba(15,23,42,0.05)] border border-slate-200/80">
    {!floating && <button type="button" aria-expanded={expanded} aria-controls={contentId} onClick={() => setExpanded(value => !value)}
      className={`flex items-center gap-2 w-full text-left ${expanded ? 'mb-4' : ''}`}>
      <div className="p-2 bg-slate-100 rounded-xl text-slate-600">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} className="w-4 h-4">
          <rect x="3" y="3" width="18" height="18" rx="6" /><circle cx="12" cy="12" r="4" />
        </svg>
      </div>
      <h2 className="text-sm font-semibold text-slate-600 tracking-wider">悬浮球设置</h2>
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5}
        className={`ml-auto w-3 h-3 text-slate-300 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`}>
        <path strokeLinecap="round" strokeLinejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
      </svg>
    </button>}
    {(expanded || floating) && <div id={contentId}>
    <div className="flex items-center justify-between gap-4">
      <div><h3 className="text-xs font-medium text-slate-600">开启快捷导航悬浮球</h3>
        <p className="mt-2 text-xs leading-relaxed text-slate-500">拖动调整位置，点开可返回、回桌面或打开快捷入口。</p></div>
      <button type="button" role="switch" aria-label="开启快捷导航悬浮球" aria-checked={enabled}
        onClick={() => setNavigationBallEnabled(!enabled)}
        className={`h-7 w-12 shrink-0 rounded-full p-1 transition-colors ${enabled ? 'bg-primary' : 'bg-slate-200'}`}>
        <span className={`block h-5 w-5 rounded-full bg-white shadow-sm transition-transform ${enabled ? 'translate-x-5' : ''}`} />
      </button>
    </div>
    <div className="mt-4 border-t border-slate-100 pt-4">
      <button type="button" onClick={() => { resetNavigationBallPosition(); setPositionReset(true); trackEvent('点悬浮球复位抢救'); }}
        className="rounded-xl bg-slate-100 px-4 py-2.5 text-xs font-medium text-slate-600 hover:bg-slate-200">悬浮球复位抢救</button>
      <p className="mt-2 text-[11px] leading-relaxed text-slate-400" role="status">{positionReset ? '位置已复位，开关和快捷入口均已保留。' : '找不到悬浮球或位置不顺手时，可恢复默认位置。快捷入口会保留。'}</p>
    </div>
    <div className="mt-4 border-t border-slate-100 pt-4">
      <div className="flex items-center gap-3">
        <span className="flex h-14 w-14 shrink-0 items-center justify-center">
          {icon ? <img src={icon} alt="" className="h-14 w-auto max-w-[3.5rem] object-contain" />
            : <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#23262b]">
              <span aria-hidden="true" className="h-6 w-6 rounded-full border-4 border-white shadow-[0_0_0_3px_#ffffff35]" />
            </span>}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-xs font-medium text-slate-600">悬浮球图片</h3>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-400">选一张图片直接当球本体：高 56px、宽度按图片比例，不裁切，也不再有方框和深色底。只保存在本机。</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={iconBusy} onClick={() => iconInput.current?.click()}
          className="rounded-xl bg-slate-100 px-4 py-2.5 text-xs font-medium text-slate-600 hover:bg-slate-200 disabled:opacity-60">
          {iconBusy ? '处理中…' : icon ? '更换图片' : '选择图片'}
        </button>
        {icon && <button type="button" onClick={() => { setNavigationBallIcon(null); setIconStatus({ text: '已恢复默认图标。', error: false }); trackEvent('恢复悬浮球默认图标'); }}
          className="rounded-xl bg-slate-100 px-4 py-2.5 text-xs font-medium text-slate-600 hover:bg-slate-200">恢复默认图标</button>}
      </div>
      {iconStatus && <p role="status" className={`mt-2 text-[11px] leading-relaxed ${iconStatus.error ? 'text-red-500' : 'text-slate-400'}`}>{iconStatus.text}</p>}
    </div>
    {enabled && <div className="mt-5 border-t border-slate-100 pt-4">
      <p className="mb-3 text-xs text-slate-500">自定义 App 槽位 · 仅保存在本机</p>
      {slots.map((shortcut, index) => {
        const label = describeNavigationShortcut(shortcut, characters);
        return <button type="button" key={index} aria-label={`配置悬浮球槽位 ${index + 1}`} onClick={() => setEditingSlot(index)}
          className="mb-2 flex w-full items-center gap-3 rounded-2xl bg-slate-50 px-3 py-3 text-left hover:bg-slate-100">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white text-xs text-slate-400">{index + 1}</span>
          <span className="min-w-0 flex-1"><span className="block truncate text-xs font-medium text-slate-600">{label.name}</span><span className="mt-1 block truncate text-[10px] text-slate-400">{label.detail}</span></span>
          <span className="text-slate-400" aria-hidden="true">›</span>
        </button>;
      })}
    </div>}
    {editingSlot !== null && <React.Suspense fallback={<p role="status" className="mt-3 text-xs text-slate-400">正在打开入口选择…</p>}>
      <SlotPickerWithResources slot={editingSlot} characters={characters} resources={resources}
        onSelect={shortcut => { setNavigationBallSlot(editingSlot, shortcut); setEditingSlot(null); }} onClose={() => setEditingSlot(null)} />
    </React.Suspense>}
    </div>}
    <input ref={iconInput} type="file" accept="image/*" className="hidden" aria-label="选择悬浮球图片"
      onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void applyIcon(file); }} />
  </section>;
}
