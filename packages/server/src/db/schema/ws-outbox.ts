import { index, integer, jsonb, pgTable, varchar } from 'drizzle-orm/pg-core';
import { idColumn, timestamptz, timestampColumns } from './common';

/**
 * WS 可靠投递发件箱（② Phase 3）：business 级消息先落库再推送，客户端 ack 后删除，
 * 重连时按全局递增 id 游标补投未 ack 行。ephemeral 消息不入此表（仍走 pub/sub 直推）。
 * kind 当前只有 business 有写入路径；control 为协议预留值，暂无生产者。
 * 强制下线等会话级控制消息不落此表（重放会误杀新会话）。
 */
export const wsDeliveryOutbox = pgTable(
  'ws_delivery_outbox',
  {
    id: idColumn(),
    userId: integer().notNull(),
    /** business | control（当前仅 business 有写入路径） */
    kind: varchar({ length: 16 }).notNull().default('business'),
    /** 原始 WsMessage.type（重放时与 payload 一同还原原帧） */
    event: varchar({ length: 64 }).notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    /** 过期时间：清理任务据此删除从不 ack 的行 */
    expiresAt: timestamptz().notNull(),
    ...timestampColumns(),
  },
  (t) => [
    index('ws_delivery_outbox_user_id_idx').on(t.userId, t.id),
    index('ws_delivery_outbox_expires_idx').on(t.expiresAt),
  ],
);

export type WsDeliveryOutboxRow = typeof wsDeliveryOutbox.$inferSelect;
