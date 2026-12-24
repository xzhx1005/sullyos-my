// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../context/OSContext', () => ({ useOS: () => ({}) }));
const { markUpdateNotificationsSeen, shouldShowUpdateNotification } = await import('../components/UpdateNotificationEvent');
const { AMSG_RECENT_UPDATE_KEY, HELP_STICKERS_UPDATE_KEY, SULLY_SUPPORT_NOTICE_KEY } = await import('./novemberNotices');

const phoneShell = readFileSync(path.resolve(__dirname, '../components/PhoneShell.tsx'), 'utf8');

describe('启动弹窗链', () => {
    beforeEach(() => localStorage.clear());

    it('新设备确认使用说明后版本公告记为已读，不打赏报告不进入启动队列', () => {
        markUpdateNotificationsSeen();
        expect(localStorage.getItem(HELP_STICKERS_UPDATE_KEY)).toBe('1');
        expect(localStorage.getItem(AMSG_RECENT_UPDATE_KEY)).toBe('1');
        expect(localStorage.getItem(SULLY_SUPPORT_NOTICE_KEY)).toBeNull();
        expect(shouldShowUpdateNotification()).toBe(false);
    });

    it('自用版不再弹首启说明：首次启动直接按已确认处理', () => {
        expect(phoneShell).not.toContain('DisclaimerPopup');
        expect(phoneShell).toContain('markUpdateNotificationsSeen()');
    });

    it('过期的活动弹窗不再挂在启动链上', () => {
        for (const gone of ['AnniversaryGiftPopup', 'QixiLaunchPopup', 'Like520Controller', 'showAuthorLetter']) {
            expect(phoneShell).not.toContain(gone);
        }
    });
});
