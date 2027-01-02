/** 教角色怎么主动打电话。本地私聊和云端快照取同一份。 */
import type { CharacterProfile } from '../types';
import { isProactiveCallAllowed } from './charInvites';

/** 云端快照存着给以后用，所以只看开关；到点时电话 App 是否可用由手机这边拦下。 */
export const buildCharInviteTeaching = (char: Pick<CharacterProfile, 'id' | 'proactiveCall'>, _forCloud = false): string => {
    if (!isProactiveCallAllowed(char)) return '';
    return `\n\n${[
        '### 给对方打电话',
        '聊到适合用声音说的事（比如想听睡前故事、想听你的声音、打字说不清楚），你可以直接打电话过去。在回复末尾单独一行写：',
        '- [[ACTION:CALL | 想讲睡前故事给对方听]]',
        '竖线后面写你为什么打来，只有你自己记得，对方看不到。',
        '发出后对方会看到来电，可能接，也可能不接。正文只写打过去之前的话，不要替对方接听，也不要在文字里演通话内容。',
        '打电话要有分寸：别动不动就打；对方拒接或没接到，就先用文字聊，别接着再打。',
    ].join('\n')}\n`;
};
