import React, { Suspense, useEffect, useRef } from 'react';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { FloatingSettingsContext } from '../../utils/settingsNavigation';
import { SETTINGS_SHORTCUTS, type SettingsShortcutId } from '../../utils/navigationShortcuts';
import { useOS } from '../../context/OSContext';
import { trackSettingsPanel } from '../../utils/navigationSettingsAnalytics';
import FloatingPanelFrame from './FloatingPanelFrame';

const Settings = React.lazy(() => import('../../apps/Settings'));
const NavigationBallSettings = React.lazy(() => import('./NavigationBallSettings'));
const QuickChatPresetPicker = React.lazy(() => import('./QuickChatPresetPicker'));

class PanelBoundary extends React.Component<{ entry: SettingsShortcutId; fallback: React.ReactNode; children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { trackSettingsPanel(this.props.entry, '面板载入失败'); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

function PanelReady({ entry }: { entry: SettingsShortcutId }) {
  const reported = useRef(false);
  useEffect(() => {
    if (!reported.current) { reported.current = true; trackSettingsPanel(entry, '已显示'); }
  }, [entry]);
  return null;
}

function PanelFrame({ entry, children }: { entry: SettingsShortcutId; children: React.ReactNode }) {
  return <FloatingPanelFrame title={SETTINGS_SHORTCUTS[entry]}>{children}</FloatingPanelFrame>;
}

export default function FloatingSettingsPanel({ entry, close, open }: {
  entry: SettingsShortcutId; close: () => void; open: (entry: SettingsShortcutId) => void;
}) {
  const { characters, sysOperation, isDataLoaded } = useOS();
  useLocalBackHandler(() => { if (sysOperation?.status !== 'processing') close(); return true; }, 1);
  const loading = <PanelFrame entry={entry}><p role="status" className="p-5">正在读取设置…</p></PanelFrame>;
  const failure = <PanelFrame entry={entry}><p role="alert" className="p-5">设置面板未能打开，请关闭后重试。</p></PanelFrame>;
  return <FloatingSettingsContext.Provider value={{ entry, open, close }}>
    <PanelBoundary key={entry} entry={entry} fallback={failure}><Suspense fallback={loading}>
      {entry === 'chat-presets' ? <QuickChatPresetPicker onDismiss={close} /> : <PanelFrame entry={entry}>
        {entry === 'navigation' ? <NavigationBallSettings characters={characters} /> : <Settings />}
      </PanelFrame>}
      {isDataLoaded && <PanelReady entry={entry} />}
    </Suspense></PanelBoundary>
  </FloatingSettingsContext.Provider>;
}
