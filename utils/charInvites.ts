/**
 * 角色主动来电：谁能用、存成什么样的消息、状态怎么变。
 */
import type { CharacterProfile } from '../types';
import { DB } from './db';
import { loadCallPreferences } from './callPreferences';
import { trackCharInviteSaved } from './charInviteAnalytics';
import type { CharInviteDirective } from './charInviteParse';
import { CHAR_INVITE_CARD, CHAR_INVITE_SETTLED_EVENT, charInvitePreview, type CharInvite } from './charInviteCard';

type InviteChar = Pick<CharacterProfile, 'id' | 'proactiveCall'>;

/** 角色没单独设置时跟随「通话偏好」里的默认值。 */
export const isProactiveCallAllowed = (char: Pick<CharacterProfile, 'proactiveCall'>): boolean =>
    char.proactiveCall ? char.proactiveCall === 'allow' : loadCallPreferences().proactiveCallDefault;

/** 此刻能不能发起。电话 App 被锁或当前不可用时仍然先落卡片，由响铃侧决定响不响。 */
export const canSendCall = (char: InviteChar): boolean => isProactiveCallAllowed(char);

/** 界面从库里重读这个角色的聊天。改卡片状态不经过 saveMessage，要自己通知一声。 */
const refreshChat = (charId: string) => {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('active-msg-progress', { detail: { charId } }));
};

const setStatus = (messageId: number, status: CharInvite['status']): Promise<void> =>
    DB.updateMessageMetadata(messageId, previous => ({ ...previous, invite: { ...previous?.invite, status } }));

/** 用户作出回应。写不进去只影响卡片上的字样，不挡住通话，留一条日志。 */
export const settleCharInvite = async (charId: string, messageId: number, status: CharInvite['status']): Promise<void> => {
    try {
        await setStatus(messageId, status);
        refreshChat(charId);
        window.dispatchEvent(new CustomEvent(CHAR_INVITE_SETTLED_EVENT, { detail: charId }));
    } catch (error) {
        console.warn('[charInvites] 来电的状态没能写进聊天记录', { messageId, status, error });
    }
};

export const INCOMING_CALL_EVENT = 'sully-incoming-call';
export interface IncomingCallOffer { charId: string; messageId: number; spokenAt: number }

type SaveCard = (card: { type: typeof CHAR_INVITE_CARD; content: string; metadata: { invite: CharInvite } }) => Promise<number>;

/**
 * 把一条回复里的来电落成卡片，再交给界面响铃（接不接得到由 IncomingCallHost 判断）。
 * 一次回复里只认最后一条来电。
 */
export const deliverCharInvites = async ({ char, directives, spokenAt, fromCloud, save }: {
    char: InviteChar;
    directives: CharInviteDirective[];
    malformedCount?: number;
    spokenAt: number;
    fromCloud: boolean;
    save: SaveCard;
}): Promise<void> => {
    const directive = directives.filter(item => item.kind === 'call').at(-1);
    if (!directive) return;
    if (!canSendCall(char)) { trackCharInviteSaved(fromCloud, 'not-allowed'); return; }
    const invite: CharInvite = { ...directive, status: 'missed' };
    const messageId = await save({ type: CHAR_INVITE_CARD, content: charInvitePreview(directive), metadata: { invite } });
    trackCharInviteSaved(fromCloud, 'saved');
    window.dispatchEvent(new CustomEvent<IncomingCallOffer>(INCOMING_CALL_EVENT, { detail: { charId: char.id, messageId, spokenAt } }));
};
