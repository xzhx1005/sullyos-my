// 私聊里自定义 App 写进来的 HTML 卡片下面的「打开」按钮：回到那个 App，并带上这笔写入的编号。
import React from 'react';
import { useOS } from '../../context/OSContext';
import { useInstalledCustomApps } from '../../utils/customApps/installed';

const CustomAppCardButton: React.FC<{ metadata: any; selectionMode: boolean }> = ({ metadata, selectionMode }) => {
  const { openCustomApp } = useOS();
  const { apps } = useInstalledCustomApps();
  if (selectionMode || !metadata || metadata.source !== 'custom_app') return null;
  const initiated = metadata.initiatedBy;
  if (!initiated || typeof initiated.appId !== 'string' || typeof initiated.purposeId !== 'string' || typeof initiated.writeId !== 'string' || !initiated.writeId) return null;
  const app = apps.find((item) => item.id === initiated.appId);
  if (!app || app.disabled) return null;
  const purpose = app.writePurposes.find((item) => item.id === initiated.purposeId && item.target === 'chat.html' && item.openButton === true);
  if (!purpose) return null;
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        openCustomApp(app.id, { source: 'card', writeId: initiated.writeId });
      }}
      className="max-w-[85%] truncate rounded-full border border-slate-200 bg-white/95 px-3 py-1.5 text-xs font-bold text-slate-700 shadow-sm active:scale-95 transition-transform"
    >
      打开「{app.name}」
    </button>
  );
};

export default CustomAppCardButton;
