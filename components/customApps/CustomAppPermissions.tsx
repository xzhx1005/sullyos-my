// 自定义 App 申请的权限，用大白话列出来。安装页、应用管理的详情页共用；以后的授权页也读这份文案。
// 用途的 label 来自不可信的包，只当文本显示。
import React from 'react';
import type { CustomAppManifest, CustomAppPermission } from '../../utils/customApps/types';

export const CUSTOM_APP_PERMISSION_TEXT: Record<CustomAppPermission, string> = {
  characters: '读取你亲手挑选的角色的名字、头像和设定',
  'user.profile': '读取你的名字和人设',
  'chat.read': '读取你允许的角色的最近聊天',
  'memory.recall': '查询你允许的角色的记忆',
  model: '用你配置的 API 调模型，会消耗额度',
  speech: '用角色的音色朗读文字，会消耗语音合成额度',
  audio: '播放 App 自带的声音（底噪、音效）',
  write: '往角色私聊发送卡片或写入日度记忆，每次写入都要你确认',
};

export const CUSTOM_APP_TRIGGER_TEXT = { user: '手动', auto: '自动' } as const;

export const CUSTOM_APP_WRITE_TARGET_TEXT = {
  'chat.html': '发卡片到私聊',
  'memory.daily': '写进日度记忆',
} as const;

const CustomAppPermissions: React.FC<Pick<CustomAppManifest, 'permissions' | 'requiredPermissions' | 'modelPurposes' | 'writePurposes'>> = ({
  permissions, requiredPermissions = [], modelPurposes, writePurposes = [],
}) => {
  if (!permissions.length) return <p className="text-sm text-slate-600">只使用它自己的存储</p>;
  return (
    <ul className="space-y-2">
      {permissions.map((permission) => {
        const purposes = permission === 'model'
          ? modelPurposes.filter((purpose) => purpose.kind !== 'speech')
          : permission === 'speech'
            ? modelPurposes.filter((purpose) => purpose.kind === 'speech')
            : [];
        return (
          <li key={permission} className="text-sm text-slate-700">
            <span className="flex gap-2">
              <span className="text-slate-300">•</span>
              <span className="min-w-0 flex-1">{CUSTOM_APP_PERMISSION_TEXT[permission]}</span>
              {/* 必需的：打开前就会问，拒绝就不启动 */}
              {requiredPermissions.includes(permission) && <span className="shrink-0 self-start rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">必需</span>}
            </span>
            {purposes.length > 0 && (
              <ul className="mt-1.5 ml-4 space-y-1">
                {purposes.map((purpose) => (
                  <li key={purpose.id} className="flex items-baseline justify-between gap-3 text-xs text-slate-500">
                    <span className="min-w-0 break-words">{purpose.label}</span>
                    <span className={`shrink-0 ${purpose.trigger === 'auto' ? 'text-amber-600' : 'text-slate-400'}`}>{CUSTOM_APP_TRIGGER_TEXT[purpose.trigger]}</span>
                  </li>
                ))}
              </ul>
            )}
            {permission === 'write' && writePurposes.length > 0 && (
              <ul className="mt-1.5 ml-4 space-y-1">
                {writePurposes.map((purpose) => (
                  <li key={purpose.id} className="flex items-baseline justify-between gap-3 text-xs text-slate-500">
                    <span className="min-w-0 break-words">{purpose.label}<span className="ml-1 text-slate-400">（{CUSTOM_APP_WRITE_TARGET_TEXT[purpose.target]}）</span></span>
                    <span className={`shrink-0 ${purpose.trigger === 'auto' ? 'text-amber-600' : 'text-slate-400'}`}>{CUSTOM_APP_TRIGGER_TEXT[purpose.trigger]}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
};

export default CustomAppPermissions;
