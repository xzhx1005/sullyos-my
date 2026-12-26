import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { AppID } from '../types';
import { shellHandlesSafeArea, SELF_SAFE_AREA_APPS } from './safeAreaApps';

// 已迁移成自理安全区的 App：外壳不该再替它加 padding（否则顶部双重让位、留白过多）。
// 这是回归守卫——谁把某个 App 从 SELF_SAFE_AREA_APPS 删了，对应断言立刻挂。
const SELF_HANDLED: AppID[] = [
    AppID.Launcher, AppID.Chat, AppID.GroupChat,
    AppID.Settings, AppID.Character, AppID.ThemeMaker, AppID.Appearance, AppID.Gallery,
    AppID.Date, AppID.User, AppID.Journal, AppID.Schedule, AppID.CheckPhone,
    AppID.FAQ, AppID.Worldbook,
    AppID.Browser,
    AppID.Call, AppID.VoiceDesigner, AppID.MemoryPalace,
    AppID.Handbook, AppID.QQBridge,
    AppID.FriendFeed, AppID.CustomApp, AppID.AppManager, AppID.LifeRecord,
    AppID.PhotoStudio, AppID.BuyApproval, AppID.Extras, AppID.Monitor,
];

describe('shellHandlesSafeArea', () => {
    it('所有已登记 App 都自理安全区，外壳不加 padding', () => {
        for (const appId of SELF_HANDLED) {
            expect(shellHandlesSafeArea(appId)).toBe(false);
        }
    });

    // 双向一致：名单里有的断言里也要有，反之亦然，防止以后加/删 App 时漏更新其中一处。
    it('自理名单与断言列表一一对应（防漏登记）', () => {
        expect([...SELF_HANDLED].sort()).toEqual([...SELF_SAFE_AREA_APPS].sort());
    });

    // 名单里的 App 顶栏要用 --chrome-top：只写 --safe-top 时，电脑和手机网页里安全区是 0，
    // 顶栏会压到 SullyOS 状态栏上（见 docs/ui-conventions.md「顶栏与状态栏」）。
    // 下面这些文件里目前没有弹窗/浮层需要 --safe-top，所以整份文件都不该再出现；
    // 以后真有弹窗要用，把那个文件挪到按行断言，别直接删守卫。
    const CHROME_TOP_SOURCES = [
        'BrowserApp',
        'WorldbookApp', 'VoiceDesignerApp', 'PersonaSim', 'DateApp',
        'CheckPhone', 'Gallery', 'HandbookApp', 'Settings', 'JournalApp',
        'UserApp', 'CallApp',
        'MemoryPalaceApp', 'FAQApp', 'Character', 'ScheduleApp', 'QQBridge', 'Appearance', 'BuyApprovalApp',
        'MonitorApp',
    ];
    const readApp = (name: string) => readFileSync(path.resolve(__dirname, `../apps/${name}.tsx`), 'utf8');

    it.each(CHROME_TOP_SOURCES)('%s 的顶栏用 --chrome-top 让开状态栏', (name) => {
        const source = readApp(name);
        expect(source).not.toMatch(/var\(--safe-top/);
        expect(source).not.toMatch(/env\(safe-area-inset-top/);
    });

    it('查手机不再自己画时间电量的假状态栏', () => {
        const source = readApp('CheckPhone');
        expect(source).not.toMatch(/const clock = new Date\(\)\.toLocaleTimeString/);
    });
});
