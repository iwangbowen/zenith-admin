/**
 * WS 可靠投递（② Phase 3）：business 级消息先落 ws_delivery_outbox 再经既有扇出推送，
 * 客户端处理后回 ack，服务端删除该行；重连时按 hello.lastAckedId 补投未 ack 行（at-least-once，客户端按业务幂等键去重）。
 *
 * 分级：
 * - business：站内信、聊天消息、任务终态、工作流/支付事件等「丢了用户会感知」的消息，走本模块；
 * - ephemeral：进度 tick、presence、typing、RTC 信令等仍走 ws-manager 直推（不落库）；
 * - control：协议预留，当前没有生产者。强制下线等会话级控制必须实时生效、不能重放
 *   （重放会误杀新会话），不落本表。
 *
 * 帧形态：{ type: '__reliable', id, kind, replay?, message: <原 WsMessage> }。
 * 客户端解包后按原帧分发并回 { type: '__ack', id }；hello 帧 { type: 'hello', lastAckedId } 触发补投。
 */
import { and, asc, eq, gt, lt } from 'drizzle-orm';
import type { WSContext } from 'hono/ws';
import type { WsMessage } from '@zenith/shared/platform';
import { db } from '../db';
import { wsDeliveryOutbox } from '../db/schema';
import logger from './logger';
import { scheduleSendPerUser, scheduleSendToUsers, sendRawToSocket, sendToUser } from './ws-manager';
import { deferTransactionEffectIfActive } from './transaction-effects';

let wsOutboxDeferSeq = 0;
const wsOutboxDeferKey = (): string => `ws-outbox:${++wsOutboxDeferSeq}`;

/** 未 ack 行保留时长：超期由清理任务删除（重连补投窗口） */
export const WS_OUTBOX_TTL_MS = 3 * 24 * 60 * 60 * 1000;
/** 单次 hello 补投上限（防大积压下一次刷爆连接；客户端 ack 后可再次 hello 续拉） */
export const WS_REPLAY_LIMIT = 200;

export type WsReliableKind = 'business' | 'control';

export interface ReliableFrame {
  type: '__reliable';
  id: number;
  kind: WsReliableKind;
  replay?: boolean;
  message: WsMessage;
}

export function wrapReliableMessage(
  id: number,
  kind: WsReliableKind,
  message: WsMessage,
  replay = false,
): ReliableFrame {
  return { type: '__reliable', id, kind, ...(replay ? { replay: true } : {}), message };
}

/** 落库 + 即时推送（单用户，business 级）。fan-out 断线期未达行靠 hello 补投。 */
export async function sendToUserReliable(userId: number, message: WsMessage): Promise<number> {
  const [row] = await db
    .insert(wsDeliveryOutbox)
    .values({
      userId,
      kind: 'business',
      event: message.type,
      payload: message as unknown as Record<string, unknown>,
      expiresAt: new Date(Date.now() + WS_OUTBOX_TTL_MS),
    })
    .returning({ id: wsDeliveryOutbox.id });
  const id = row!.id;
  sendToUser(userId, wrapReliableMessage(id, 'business', message) as unknown as WsMessage);
  return id;
}

/** 批量落库 + 延后一拍批量推送（聊天群发等同载荷多收件人；schedule 语义与 ws-manager 的 scheduleSendToUsers 一致）。 */
export function scheduleSendToUsersReliable(members: { userId: number }[], message: WsMessage): void {
  if (members.length === 0) return;
  const run = () => {
    void scheduleSendToUsersReliableNow(members, message).catch((err) => {
      // 落库失败时回退旧的直推语义：在线用户至少能收到，离线用户靠重连后的 HTTP 刷新兜底
      logger.error('[ws-outbox] 批量可靠投递落库失败，回退直推', err);
      scheduleSendToUsers(members, message);
    });
  };
  if (deferTransactionEffectIfActive(wsOutboxDeferKey(), async () => run())) return;
  setImmediate(run);
}

async function scheduleSendToUsersReliableNow(members: { userId: number }[], message: WsMessage): Promise<void> {
  const targets = [...new Set(members.map((m) => m.userId))];
  const expiresAt = new Date(Date.now() + WS_OUTBOX_TTL_MS);
  const rows = await db
    .insert(wsDeliveryOutbox)
    .values(
      targets.map((userId) => ({
        userId,
        kind: 'business' as const,
        event: message.type,
        payload: message as unknown as Record<string, unknown>,
        expiresAt,
      })),
    )
    .returning({ id: wsDeliveryOutbox.id, userId: wsDeliveryOutbox.userId });
  scheduleSendPerUser(
    rows.map((row) => ({
      userId: row.userId,
      message: wrapReliableMessage(row.id, 'business', message) as unknown as WsMessage,
    })),
  );
}

/** 每收件人一份专属载荷的可靠批量投递（站内信群发） */
export function scheduleSendPerUserReliable(entries: Array<{ userId: number; message: WsMessage }>): void {
  if (entries.length === 0) return;
  const run = () => {
    void (async () => {
      const expiresAt = new Date(Date.now() + WS_OUTBOX_TTL_MS);
      const rows = await db
        .insert(wsDeliveryOutbox)
        .values(
          entries.map((e) => ({
            userId: e.userId,
            kind: 'business' as const,
            event: e.message.type,
            payload: e.message as unknown as Record<string, unknown>,
            expiresAt,
          })),
        )
        .returning({ id: wsDeliveryOutbox.id, userId: wsDeliveryOutbox.userId });
      // RETURNING 的行序不由 SQL 标准保证：按 userId 回查原载荷，避免把甲的消息 id 套到乙的载荷上。
      // 调用方（站内信群发）已按 userId 去重；同用户多行时按 returning 序依次配对。
      const pending = new Map<number, WsMessage[]>();
      for (const entry of entries) {
        const queue = pending.get(entry.userId);
        if (queue) queue.push(entry.message);
        else pending.set(entry.userId, [entry.message]);
      }
      const pushed: Array<{ userId: number; message: WsMessage }> = [];
      for (const row of rows) {
        const message = pending.get(row.userId)?.shift();
        if (message) {
          pushed.push({
            userId: row.userId,
            message: wrapReliableMessage(row.id, 'business', message) as unknown as WsMessage,
          });
        }
      }
      scheduleSendPerUser(pushed);
    })().catch((err) => {
      logger.error('[ws-outbox] 按人可靠投递落库失败，回退直推', err);
      scheduleSendPerUser(entries);
    });
  };
  if (deferTransactionEffectIfActive(wsOutboxDeferKey(), async () => run())) return;
  setImmediate(run);
}

/** 客户端 ack：删除已处理行（幂等，重复 ack 无副作用） */
export async function ackWsDelivery(userId: number, id: number): Promise<void> {
  await db.delete(wsDeliveryOutbox).where(and(eq(wsDeliveryOutbox.userId, userId), eq(wsDeliveryOutbox.id, id)));
}

/** hello 补投：把 id > lastAckedId 且未过期的行按序重放给当前连接 */
export async function replayWsDeliveries(ws: WSContext, userId: number, lastAckedId: number): Promise<number> {
  const rows = await db
    .select()
    .from(wsDeliveryOutbox)
    .where(
      and(
        eq(wsDeliveryOutbox.userId, userId),
        gt(wsDeliveryOutbox.id, lastAckedId),
        gt(wsDeliveryOutbox.expiresAt, new Date()),
      ),
    )
    .orderBy(asc(wsDeliveryOutbox.id))
    .limit(WS_REPLAY_LIMIT);
  for (const row of rows) {
    const kind = row.kind === 'control' ? 'control' : 'business';
    sendRawToSocket(ws, wrapReliableMessage(row.id, kind, row.payload as unknown as WsMessage, true));
  }
  if (rows.length > 0) logger.info(`[ws-outbox] 用户 ${userId} 补投 ${rows.length} 条未 ack 消息`);
  return rows.length;
}

/** 清理过期未 ack 行（周期任务调用） */
export async function cleanupExpiredWsDeliveries(now: Date = new Date()): Promise<number> {
  const deleted = await db
    .delete(wsDeliveryOutbox)
    .where(lt(wsDeliveryOutbox.expiresAt, now))
    .returning({ id: wsDeliveryOutbox.id });
  return deleted.length;
}
