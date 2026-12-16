/**
 * 小小窝（3D 小屋 / 家园）App 已下线，这里只保留旧数据契约。
 *
 * 用户要求保留数据库表与历史数据（含旧备份里的 home3D 状态、家园小记），
 * 聊天上下文、备份导入与迁移仍要能读懂这些记录，因此保留最小类型定义：
 * 不包含任何渲染、家具或场景逻辑，也不再新增字段。
 */

/** 3D 小屋状态：只用于读旧数据，结构不再收窄。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Home3DState = any;

/** 家园小记 / 事件记录（历史数据仍然存在，聊天上下文还会展开它们）。 */
export interface HomeRecord {
    id: string;
    at: number;
    kind: 'message' | 'action' | 'presence';
    actor: 'user' | 'character';
    source: 'user' | 'local' | 'model';
    text: string;
    roomId: string;
    roomName: string;
    initiative?: boolean;
    replyTo?: string;
    editedAt?: number;
    contextSegmentId?: string;
    actorId?: string;
    actorName?: string;
    targetIds?: string[];
    sharedScene?: { participantIds?: string[]; [key: string]: unknown };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
}
