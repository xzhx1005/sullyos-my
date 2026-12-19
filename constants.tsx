import React from 'react';
import BibiIcon from './components/os/BibiIcon';
import { AppConfig, AppID } from './types';
import { packageHas } from './utils/iosPackage';
import {
  UserCircle,
  IdentificationCard,
  ChatTeardrop,
  UsersThree,
  GearSix,
  Images,
  PaintBrush,
  Palette,
  Heart,
  BookOpenText,
  SealCheck,
  DeviceMobileCamera,
  Question,
  Globe,
  GlobeSimple,
  PhoneCall,
  Brain,
  Notebook,
  Plugs,
  SquaresFour,
  Leaf,
  Receipt,
} from '@phosphor-icons/react';

// SVG 图标库 - Phosphor Icons
export const Icons: Record<string, React.FC<{ className?: string }>> = {
  Character: ({ className }) => <UserCircle className={className} weight="regular" />,
  User: ({ className }) => <IdentificationCard className={className} weight="regular" />,
  Chat: ({ className }) => <ChatTeardrop className={className} weight="regular" />,
  GroupChat: ({ className }) => <UsersThree className={className} weight="regular" />,
  Settings: ({ className }) => <GearSix className={className} weight="regular" />,
  Gallery: ({ className }) => <Images className={className} weight="regular" />,
  ThemeMaker: ({ className }) => <PaintBrush className={className} weight="regular" />,
  Appearance: ({ className }) => <Palette className={className} weight="regular" />,
  Date: ({ className }) => <Heart className={className} weight="regular" />,
  Journal: ({ className }) => <BookOpenText className={className} weight="regular" />,
  Schedule: ({ className }) => <SealCheck className={className} weight="regular" />,
  CheckPhone: ({ className }) => <DeviceMobileCamera className={className} weight="regular" />,
  // 哔哔 = 朋友圈的空心光圈：只描边、不填色，配色跟其他图标一样走 currentColor
  FriendFeed: ({ className }) => {
    const BLADES = 8;
    const GAP = 8;
    const point = (radius: number, degree: number) => {
      const rad = ((degree - 90) * Math.PI) / 180;
      return `${(12 + radius * Math.cos(rad)).toFixed(2)} ${(12 + radius * Math.sin(rad)).toFixed(2)}`;
    };
    return (
      <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden="true">
        <g stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round">
          {Array.from({ length: BLADES }, (_, index) => {
            const from = index * (360 / BLADES) + GAP / 2;
            const to = (index + 1) * (360 / BLADES) - GAP / 2;
            return (
              <path
                key={index}
                d={`M${point(9.6, from)} A9.6 9.6 0 0 1 ${point(9.6, to)} L${point(4.8, to)} A4.8 4.8 0 0 0 ${point(4.8, from)} Z`}
              />
            );
          })}
        </g>
      </svg>
    );
  },
  FAQ: ({ className }) => <Question className={className} weight="regular" />,
  Worldbook: ({ className }) => <Globe className={className} weight="regular" />,
  Browser: ({ className }) => <GlobeSimple className={className} weight="regular" />,
  Call: ({ className }) => <PhoneCall className={className} weight="regular" />,
  MemoryPalace: ({ className }) => <Brain className={className} weight="regular" />,
  Handbook: ({ className }) => <Notebook className={className} weight="regular" />,
  QQBridge: ({ className }) => <Plugs className={className} weight="regular" />,
  AppManager: ({ className }) => <SquaresFour className={className} weight="regular" />,
  LifeRecord: ({ className }) => <Leaf className={className} weight="regular" />,
  ApiCallLog: ({ className }) => <Receipt className={className} weight="regular" />,
};

export const INSTALLED_APPS: AppConfig[] = [
  { id: AppID.Character, name: '神经链接', icon: 'Character', color: 'indigo' },
  { id: AppID.MemoryPalace, name: '记忆宫殿', icon: 'MemoryPalace', color: 'violet' },
  { id: AppID.Chat, name: 'Message', icon: 'Chat', color: 'green' },
  { id: AppID.Call, name: '电话', icon: 'Call', color: 'emerald' },
  { id: AppID.GroupChat, name: '群聊', icon: 'GroupChat', color: 'violet' },
  { id: AppID.CheckPhone, name: '查手机', icon: 'CheckPhone', color: 'slate' },
  { id: AppID.FriendFeed, name: '哔哔', icon: 'FriendFeed', color: 'emerald' },
  // { id: AppID.Browser, name: '浏览器', icon: 'Browser', color: 'blue' }, // Hidden
  { id: AppID.Date, name: '见面', icon: 'Date', color: 'pink' },
  { id: AppID.User, name: '档案', icon: 'User', color: 'blue' },
  { id: AppID.LifeRecord, name: '生活记录', icon: 'LifeRecord', color: 'emerald' },
  { id: AppID.Journal, name: '交换日记', icon: 'Journal', color: 'amber' },
  // { id: AppID.Handbook, name: '手账', icon: 'Handbook', color: 'fuchsia' }, // Hidden temporarily, pending update
  { id: AppID.Schedule, name: '时光契约', icon: 'Schedule', color: 'cyan' },
  { id: AppID.Worldbook, name: '世界书', icon: 'Worldbook', color: 'indigo' },
  { id: AppID.FAQ, name: '使用帮助', icon: 'FAQ', color: 'indigo' },
  { id: AppID.Gallery, name: '相册', icon: 'Gallery', color: 'orange' },
  { id: AppID.Appearance, name: '外观', icon: 'Appearance', color: 'slate' },
  { id: AppID.Settings, name: '设置', icon: 'Settings', color: 'slate' },
  { id: AppID.ApiCallLog, name: '调用记录', icon: 'ApiCallLog', color: 'blue' },
  // 新 App 接在末尾：没整理过、也没存过图标顺序的桌面按这份顺序排，插在中间会让后面的图标全挪一格
  // iOS 包不带自定义 App，应用管理不进桌面（docs/ios-package.md）；openApp 里另有一道闸。
  ...(packageHas('customApps') ? [
    { id: AppID.AppManager, name: '应用管理', icon: 'AppManager', color: 'slate' },
  ] : []),
  // { id: AppID.QQBridge, name: 'QQ 桥', icon: 'QQBridge', color: 'sky' }, // Hidden temporarily
];

/**
 * 这份构建能不能进这个 App。iOS 包不带的 App 不只是桌面上没图标：快捷导航、旧数据或别处直接打开也不进去
 * （docs/ios-package.md）。OSContext 的 openApp 用它拦。
 */
export const isAppInPackage = (appId: AppID): boolean => {
  if (appId === AppID.AppManager || appId === AppID.CustomApp) return packageHas('customApps');
  return true;
};

/** 只在开发模式显示的 App：桌面（apps/Launcher.tsx）在开发模式外隐藏它们。 */
export const DEV_ONLY_APP_IDS: ReadonlySet<string> = new Set([]);

/**
 * 桌面模板组件的 open 能填的 App：已安装、且不是开发用的。组件库导入、协同安装、制作提示词和渲染时的点击都用这一份。
 * 开发用的 App 不放进来，因为模板会随外观预设分享给别人，那边多半没开开发模式，桌面上也看不到这个 App。
 */
export const LAUNCHER_WIDGET_ALLOWED_APPS: readonly string[] = INSTALLED_APPS
  .filter(app => !DEV_ONLY_APP_IDS.has(app.id))
  .map(app => app.id);

// 桌面上没有图标、但仍能从别处进去的 App。使用统计要靠这份补上中文名——
// 只查 INSTALLED_APPS 的话这些 App 会被静默漏掉。
export const HIDDEN_APP_NAMES: Partial<Record<AppID, string>> = {
  [AppID.CustomApp]: '自定义 App',
};

export const DOCK_APPS = [AppID.Chat, AppID.GroupChat, AppID.FriendFeed, AppID.Settings];
