/**
 * dsh-web-service - Session list ordering helpers
 *
 * 会话摘要的时间字段在不同 DSH 核心版本里可能是 epoch 毫秒数字、ISO 字符串
 * 或 Date。列表展示约定「最近活动在前」，这里统一成可比较的毫秒数，并对
 * 非法/缺失值返回 0，保证排序稳定、不抛错。
 */
/** 把会话时间（epoch 毫秒 / ISO 字符串 / Date）归一为毫秒数；无法解析时返回 0。 */
export declare function sessionTimeValue(value: unknown): number;
/** 会话的有效最近活动时间：updatedAt > lastActivityAt > createdAt。 */
export declare function sessionActivityTime(session: unknown): number;
/** 最近活动降序比较器：最新在前的会话排在最前面。 */
export declare function compareSessionsByActivityDesc(a: unknown, b: unknown): number;
