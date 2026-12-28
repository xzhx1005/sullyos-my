// 自定义 App 写入宿主数据后广播的事件。运行 App 时私聊页不在前台，页面打开时从库里重读。
import type { MemoryFragment } from '../../types';

/** 私聊里多了自定义 App 写进来的消息。detail: { charId }。 */
export const CUSTOM_APP_CHAT_CHANGED_EVENT = 'custom-app-chat-changed';

/** 私聊以外的数据被 App 写进来。detail 是 CustomAppDataChange。 */
export const CUSTOM_APP_DATA_CHANGED_EVENT = 'custom-app-data-changed';

export type CustomAppDataChange = { kind: 'memory.added'; charId: string; memory: MemoryFragment };
