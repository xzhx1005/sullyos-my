import { afterEach, expect, it, vi } from 'vitest';
import { AppID } from '../types';
import { normalizeNavigationShortcut, matchesShortcutSearch, SETTINGS_SHORTCUTS } from './navigationShortcuts';
import { trackSettingsPanel } from './navigationSettingsAnalytics';
import * as analytics from './analytics';
import { launchNavigationShortcut } from './navigationShortcutLaunch';
import { characterLaunch } from './characterLaunch';
import { appShortcutLaunch } from './appShortcutLaunch';
afterEach(() => { characterLaunch.consume(); });
it('opens each saved Settings destination in-place and only reports registered panel names and outcomes', () => {
  const actions = { characters: [], openApp: vi.fn(), setActiveCharacterId: vi.fn(), onMissingTarget: vi.fn(), openSettingsPanel: vi.fn() };
  for (const entryId of Object.keys(SETTINGS_SHORTCUTS)) {
    const saved = normalizeNavigationShortcut({ appId: AppID.Settings, entryId })!;
    launchNavigationShortcut(saved, actions);
    expect(actions.openSettingsPanel).toHaveBeenLastCalledWith(entryId);
  }
  expect(actions.openApp).not.toHaveBeenCalled();
  const event = vi.spyOn(analytics, 'trackEvent').mockImplementation(() => {});
  trackSettingsPanel('private-value' as never, '点击入口'); trackSettingsPanel('api', 'private-value' as never);
  trackSettingsPanel('api', '已显示');
  expect(event.mock.calls).toEqual([['悬浮球打开设置面板', { 面板: 'API 配置', 动作: '已显示' }]]);
  event.mockRestore();
});
it('accepts legacy app IDs, allows Settings, constrains targets to their app and searches case/width/words', () => {
  expect(normalizeNavigationShortcut(AppID.Settings)).toEqual({ appId: AppID.Settings });
  expect(normalizeNavigationShortcut({ appId: AppID.Room, characterId: 'c' })).toBeNull();
  expect(normalizeNavigationShortcut({ appId: AppID.WorldHome, worldId: 'w' })).toBeNull();
  expect(normalizeNavigationShortcut({ appId: AppID.Settings, characterId: 'c' })).toEqual({ appId: AppID.Settings });
  expect(normalizeNavigationShortcut(AppID.CharCreatorDev)).toBeNull();
  expect(matchesShortcutSearch('Message CHAT 聊天', '  ＣＨＡＴ  聊天 ')).toBe(true);
  expect(matchesShortcutSearch('群聊', '星星')).toBe(false);
});
it('routes chat and character targets and reports a missing character without opening the app', () => {
  const actions = { characters: [{ id: 'c', name: '角色' }], openApp: vi.fn(), setActiveCharacterId: vi.fn(), onMissingTarget: vi.fn(), openSettingsPanel: vi.fn() };
  launchNavigationShortcut({ appId: AppID.Chat, characterId: 'c' }, actions);
  expect(actions.setActiveCharacterId).toHaveBeenCalledWith('c'); expect(actions.openApp).toHaveBeenLastCalledWith(AppID.Chat);
  launchNavigationShortcut({ appId: AppID.Character, characterId: 'c' }, actions);
  expect(characterLaunch.consume()).toEqual({ charId: 'c' });
  actions.openApp.mockClear();
  launchNavigationShortcut({ appId: AppID.Chat, characterId: 'deleted' }, actions);
  expect(actions.onMissingTarget).toHaveBeenCalledOnce(); expect(actions.openApp).not.toHaveBeenCalled();
});
it('delivers intents to an already mounted app and removes subscriptions on exit', () => {
  const characterApplied = vi.fn(() => characterLaunch.consume()), removeCharacter = characterLaunch.subscribe(characterApplied);
  characterLaunch.request({ charId: 'a' }); characterLaunch.request({ charId: 'b' });
  expect(characterApplied.mock.results.map(result => result.value.charId)).toEqual(['a', 'b']); removeCharacter();
  characterLaunch.request({ charId: 'c' }); expect(characterApplied).toHaveBeenCalledTimes(2);
});
it('preserves valid nested entries and prevents mismatched or unsupported targets', () => {
  expect(normalizeNavigationShortcut({ appId: AppID.CheckPhone, entryId: 'contacts', characterId: 'c', resourceId: 'wrong' })).toEqual({ appId: AppID.CheckPhone, entryId: 'contacts', characterId: 'c' });
  expect(normalizeNavigationShortcut({ appId: AppID.MemoryPalace, entryId: 'globalSettings', characterId: 'wrong' })).toEqual({ appId: AppID.MemoryPalace, entryId: 'globalSettings' });
  expect(normalizeNavigationShortcut({ appId: AppID.Worldbook, resourceId: 'book', characterId: 'wrong' })).toEqual({ appId: AppID.Worldbook, resourceId: 'book' });
  const actions = { characters: [{ id: 'c', name: '角色' }], openApp: vi.fn(), setActiveCharacterId: vi.fn(), onMissingTarget: vi.fn(), openSettingsPanel: vi.fn() };
  launchNavigationShortcut({ appId: AppID.Character, entryId: 'stats', characterId: 'c' }, actions);
  expect(characterLaunch.consume()).toEqual({ charId: 'c', detailTab: 'stats' });
  launchNavigationShortcut({ appId: AppID.CheckPhone, entryId: 'contacts', characterId: 'c' }, actions);
  expect(appShortcutLaunch.consume(AppID.CheckPhone)).toEqual({ appId: AppID.CheckPhone, entryId: 'contacts', characterId: 'c' });
  expect(actions.setActiveCharacterId).not.toHaveBeenCalled();
});
