/**
 * 管理端实时 WebSocket 通道。
 *
 * 安全边界：
 * - 升级鉴权复用 HTTP 口径（lib/ws-auth.ts）：只接受管理端 access token，实时校验用户 / 租户状态与黑名单
 * - 入站帧经 zod 校验，只接受 ping / chat:typing / rtc:* 有限类型；其余静默丢弃
 * - 身份字段（typing 的 userId / nickname、rtc 的 from）一律由服务端按连接主体覆写，客户端声明无效
 * - typing 与 rtc 信令要求发送者是目标会话成员；rtc 的 callId 绑定到发起时的会话，
 *   定向目标 `to` 也必须是该会话成员（不能给任意用户推送信令）
 * - 每连接令牌桶限速；单帧大小由 WebSocketServer.maxPayload 限制（见 src/index.ts）
 */
import { Hono } from 'hono';
import type { UpgradeWebSocket } from 'hono/ws';
import { z } from 'zod';
import type { JwtPayload } from '../../middleware/auth';
import { authenticateAdminWs } from '../../lib/ws-auth';
import { maintenanceRealtimeAllowed } from '../../lib/maintenance-realtime';
import { getClientIp } from '../../lib/request-helpers';
import {
  registerConnection,
  removeConnection,
  sendToUser,
  sendWsControl,
  incWsRecv,
  isUserOnline,
} from '../../lib/ws-manager';
import { WS_REPLAY_LIMIT, ackWsDelivery, replayWsDeliveries } from '../../lib/ws-outbox';
import { getCallConversation, joinRoom, leaveAllRooms, leaveRoom } from '../../lib/rtc-manager';
import { getConversationMemberIds } from '../../lib/chat-member-cache';
import type { RtcPeerInfo } from '@zenith/shared/chat';
import type { WsMessage } from '@zenith/shared/platform';
import { scopeFromUser, withDbScope } from '../../db/scope';
import { getEffectiveTenantId } from '../../lib/tenant';

// ─── 入站帧 schema ────────────────────────────────────────────────────────────

const positiveInt = z.number().int().positive();
/** 可靠投递游标 / ack id 与 ws_delivery_outbox.id（int4 identity）对齐，避免越界值触发数据库参数错误 */
const outboxId = z.number().int().min(1).max(2_147_483_647);
const callId = z.string().min(1).max(128);
const sdp = z
  .string()
  .min(1)
  .max(64 * 1024);
const peerInfo = z
  .object({ userId: z.number(), nickname: z.string().max(200), avatar: z.string().max(2048).nullable() })
  .passthrough();
const iceCandidate = z.object({
  candidate: z.string().max(4096).optional(),
  sdpMid: z.string().max(64).nullable().optional(),
  sdpMLineIndex: z.number().int().nullable().optional(),
  usernameFragment: z.string().max(256).nullable().optional(),
});

const inboundFrameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  // 可靠投递（② Phase 3）：hello 触发按 lastAckedId 补投未 ack 行；__ack 确认已处理一条，服务端删行
  z.object({ type: z.literal('hello'), lastAckedId: z.number().int().min(0).max(2_147_483_647).optional() }),
  z.object({ type: z.literal('__ack'), id: outboxId }),
  z.object({ type: z.literal('chat:typing'), payload: z.object({ conversationId: positiveInt }).passthrough() }),
  z.object({
    type: z.literal('rtc:invite'),
    payload: z.object({
      callId,
      conversationId: positiveInt,
      callType: z.enum(['audio', 'video']),
      mode: z.enum(['p2p', 'group']),
      from: peerInfo.optional(),
      to: positiveInt.optional(),
      conversationName: z.string().max(200).nullable().optional(),
    }),
  }),
  z.object({
    type: z.literal('rtc:join'),
    payload: z.object({ callId, conversationId: positiveInt, from: peerInfo.optional() }),
  }),
  z.object({
    type: z.literal('rtc:accept'),
    payload: z.object({ callId, to: positiveInt, from: peerInfo.optional() }),
  }),
  z.object({
    type: z.literal('rtc:reject'),
    payload: z.object({ callId, to: positiveInt, reason: z.string().max(200).optional() }),
  }),
  z.object({ type: z.literal('rtc:busy'), payload: z.object({ callId, to: positiveInt }) }),
  z.object({
    type: z.literal('rtc:cancel'),
    payload: z.object({ callId, conversationId: positiveInt, to: positiveInt.optional() }),
  }),
  z.object({
    type: z.literal('rtc:leave'),
    payload: z.object({
      callId,
      conversationId: positiveInt.or(z.literal(0)),
      from: z.number().optional(),
      to: positiveInt.optional(),
    }),
  }),
  z.object({
    type: z.literal('rtc:offer'),
    payload: z.object({ callId, to: positiveInt, from: z.number().optional(), sdp }),
  }),
  z.object({
    type: z.literal('rtc:answer'),
    payload: z.object({ callId, to: positiveInt, from: z.number().optional(), sdp }),
  }),
  z.object({
    type: z.literal('rtc:ice'),
    payload: z.object({ callId, to: positiveInt, from: z.number().optional(), candidate: iceCandidate }),
  }),
]);

type InboundFrame = z.infer<typeof inboundFrameSchema>;

/** 单连接令牌桶：ICE 候选在建连瞬间会成簇到达，上限放宽到 60 帧 / 秒（突发 120） */
const RATE_CAPACITY = 120;
const RATE_REFILL_PER_MS = 60 / 1000;
/**
 * 补投确认独立令牌桶：一次 hello 最多补投一页、客户端回同量 ack，容量覆盖连续十页；
 * 与业务桶分离后 ack 不会耗尽业务桶饿死后续 hello / 心跳，也仍能拦住无限刷 ack。
 */
const ACK_RATE_CAPACITY = WS_REPLAY_LIMIT * 10;
const ACK_RATE_REFILL_PER_MS = 120 / 1000;

class TokenBucket {
  private tokens: number;
  private last = Date.now();
  constructor(
    private readonly capacity = RATE_CAPACITY,
    private readonly refillPerMs = RATE_REFILL_PER_MS,
  ) {
    this.tokens = capacity;
  }

  take(): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + (now - this.last) * this.refillPerMs);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

/** 单帧最大字节数（与 WebSocketServer.maxPayload 对齐，这里再挡一次以兼容其它适配器） */
const MAX_FRAME_BYTES = 64 * 1024;
/** 小控制帧上限：ping / hello / `{"type":"__ack","id":n}` 都远小于此；只有小帧先解析再分流 */
const CONTROL_FRAME_MAX_BYTES = 128;

// ─── 转发 ─────────────────────────────────────────────────────────────────────

async function isMember(conversationId: number, userId: number): Promise<boolean> {
  return (await getConversationMemberIds(conversationId)).includes(userId);
}

/** 转发给会话内其他成员（成员列表走短 TTL 缓存，避免 typing 等高频事件反复查库） */
async function relayToConversation(conversationId: number, senderId: number, msg: WsMessage): Promise<void> {
  const memberIds = await getConversationMemberIds(conversationId);
  for (const userId of memberIds) {
    if (userId !== senderId) sendToUser(userId, msg);
  }
}

/**
 * 定向信令：`to` 必须与发送者同属该通话所在会话；否则丢弃。
 * 没有定向目标时按会话广播。
 */
async function relayRtc(
  conversationId: number,
  senderId: number,
  to: number | undefined,
  msg: WsMessage,
): Promise<void> {
  const memberIds = await getConversationMemberIds(conversationId);
  if (!memberIds.includes(senderId)) return;
  if (to !== undefined) {
    if (to !== senderId && memberIds.includes(to)) sendToUser(to, msg);
    return;
  }
  for (const userId of memberIds) {
    if (userId !== senderId) sendToUser(userId, msg);
  }
}

interface ConnectionIdentity {
  payload: JwtPayload;
  self: RtcPeerInfo;
}

type RtcFrame = Exclude<InboundFrame, { type: 'ping' | 'chat:typing' | 'hello' | '__ack' }>;

async function handleRtc(identity: ConnectionIdentity, frame: RtcFrame): Promise<void> {
  const senderId = identity.payload.userId;
  switch (frame.type) {
    case 'rtc:invite': {
      const { conversationId, callId: id } = frame.payload;
      if (!(await isMember(conversationId, senderId))) return;
      // 发起方登记房间（把 callId 绑定到会话）；已存在但会话不一致 → 拒绝
      if (joinRoom(id, conversationId, identity.self) === null) return;
      const outbound: WsMessage = { type: 'rtc:invite', payload: { ...frame.payload, from: identity.self } };
      await relayRtc(conversationId, senderId, frame.payload.to, outbound);
      return;
    }
    case 'rtc:join': {
      const { conversationId, callId: id } = frame.payload;
      if (!(await isMember(conversationId, senderId))) return;
      const existing = joinRoom(id, conversationId, identity.self);
      if (existing === null) return;
      sendToUser(senderId, { type: 'rtc:room-participants', payload: { callId: id, participants: existing } });
      return;
    }
    case 'rtc:accept': {
      const conversationId = getCallConversation(frame.payload.callId);
      if (conversationId === null) return;
      if (joinRoom(frame.payload.callId, conversationId, identity.self) === null) return;
      await relayRtc(conversationId, senderId, frame.payload.to, {
        type: 'rtc:accept',
        payload: { ...frame.payload, from: identity.self },
      });
      return;
    }
    case 'rtc:reject':
    case 'rtc:busy': {
      const conversationId = getCallConversation(frame.payload.callId);
      if (conversationId === null) return;
      await relayRtc(conversationId, senderId, frame.payload.to, frame as WsMessage);
      // 单聊被拒 / 忙线即结束：把发起方移出房间，房间随之回收
      leaveRoom(frame.payload.callId, frame.payload.to);
      return;
    }
    case 'rtc:cancel': {
      // 取消可能发生在被叫尚未加入前，但房间已由发起方登记；会话必须一致
      const conversationId = getCallConversation(frame.payload.callId);
      if (conversationId === null || conversationId !== frame.payload.conversationId) return;
      await relayRtc(conversationId, senderId, frame.payload.to, frame as WsMessage);
      leaveRoom(frame.payload.callId, senderId);
      return;
    }
    case 'rtc:leave': {
      const conversationId = getCallConversation(frame.payload.callId);
      if (conversationId === null) return;
      const outbound: WsMessage = { type: 'rtc:leave', payload: { ...frame.payload, conversationId, from: senderId } };
      await relayRtc(conversationId, senderId, frame.payload.to, outbound);
      leaveRoom(frame.payload.callId, senderId);
      return;
    }
    case 'rtc:offer':
    case 'rtc:answer':
    case 'rtc:ice': {
      const conversationId = getCallConversation(frame.payload.callId);
      if (conversationId === null) return;
      const outbound = { type: frame.type, payload: { ...frame.payload, from: senderId } } as WsMessage;
      await relayRtc(conversationId, senderId, frame.payload.to, outbound);
      return;
    }
    default:
      return;
  }
}

function parseFrame(raw: unknown): InboundFrame | null {
  if (typeof raw !== 'string' || raw.length > MAX_FRAME_BYTES) return null;
  try {
    const parsed = inboundFrameSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * Create the WebSocket route.
 * Requires `upgradeWebSocket` from `@hono/node-server`（以参数注入便于测试替身）。
 */
export function createWsRoute(upgradeWebSocket: UpgradeWebSocket) {
  const wsApp = new Hono();

  wsApp.get(
    '/',
    upgradeWebSocket(async (c) => {
      const auth = await authenticateAdminWs(c);
      const identity: ConnectionIdentity | null = auth
        ? { payload: auth.payload, self: { userId: auth.payload.userId, nickname: auth.nickname, avatar: null } }
        : null;
      const bucket = new TokenBucket();
      const ackBucket = new TokenBucket(ACK_RATE_CAPACITY, ACK_RATE_REFILL_PER_MS);

      return {
        onOpen(_evt, ws) {
          if (!identity) {
            ws.close(4001, 'Unauthorized');
            return;
          }
          // 握手期一次采集：IP 经可信代理链判定，UA 原文供监控页派生端形态
          registerConnection(identity.payload.userId, identity.payload.jti ?? '', ws, {
            ip: getClientIp(c),
            userAgent: c.req.header('user-agent') ?? null,
            tenantScopeId: getEffectiveTenantId(identity.payload),
            platformScope: identity.payload.tenantId === null,
          });
        },
        async onMessage(evt, ws) {
          if (!identity) return;
          await withDbScope(scopeFromUser(identity.payload), async () => {
            // 先解析小帧：__ack 走独立令牌桶，避免一页 200 个补投确认耗尽业务桶后把后续 hello / 心跳挤掉
            const smallFrame =
              typeof evt.data === 'string' && evt.data.length <= CONTROL_FRAME_MAX_BYTES ? parseFrame(evt.data) : null;
            let frame: InboundFrame | null;
            if (smallFrame?.type === '__ack') {
              const ackAllowed = ackBucket.take();
              incWsRecv(ws, evt.data, ackAllowed, false);
              if (!ackAllowed) return;
              frame = smallFrame;
            } else {
              const rateAllowed = bucket.take();
              frame = rateAllowed ? (smallFrame ?? parseFrame(evt.data)) : null;
              // success 只描述协议接收，不表示会话业务处理 / 转发已被确认；限速和解析失败仍计入全帧收包。
              incWsRecv(ws, evt.data, Boolean(frame), rateAllowed && !frame);
              if (!frame) return;
            }
            try {
              if (frame.type === 'ping') {
                sendWsControl(ws, { type: 'pong' });
                return;
              }
              // hello / __ack 先于维护门禁处理：门禁限制的是客户端发起的业务动作（typing / RTC），
              // 补投与确认只是读取 / 清理本用户已持久化的通知；若被门禁挡住，ack 会积压到 TTL。
              if (frame.type === 'hello') {
                await replayWsDeliveries(ws, identity.payload.userId, frame.lastAckedId ?? 0);
                return;
              }
              if (frame.type === '__ack') {
                await ackWsDelivery(identity.payload.userId, frame.id);
                return;
              }
              if (!(await maintenanceRealtimeAllowed(identity.payload))) return;
              if (frame.type === 'chat:typing') {
                const { conversationId } = frame.payload;
                if (!(await isMember(conversationId, identity.payload.userId))) return;
                await relayToConversation(conversationId, identity.payload.userId, {
                  type: 'chat:typing',
                  payload: { conversationId, userId: identity.payload.userId, nickname: identity.self.nickname },
                });
                return;
              }
              await handleRtc(identity, frame);
            } catch {
              /* 成员查询失败等：丢弃该帧 */
            }
          });
        },
        onClose(evt, ws) {
          if (!identity) return;
          const { userId } = identity.payload;
          const reason =
            evt && typeof evt === 'object' && 'reason' in evt && typeof (evt as { reason: unknown }).reason === 'string'
              ? (evt as { reason: string }).reason || 'close'
              : 'close';
          removeConnection(ws, reason);
          // 通话房间按用户记账：仅当用户最后一条连接断开时才离开所有房间并通知其余成员；
          // 断网重连的新旧连接并存、其它标签页关闭都不会打断进行中的通话
          if (isUserOnline(userId)) return;
          for (const { callId: id, conversationId, remaining } of leaveAllRooms(userId)) {
            for (const target of remaining) {
              sendToUser(target, {
                type: 'rtc:leave',
                payload: { callId: id, conversationId, from: userId, to: target },
              });
            }
          }
        },
        onError() {
          // 连接级错误由 @hono/node-server 的 WS 适配器内部处理
        },
      };
    }),
  );

  return wsApp;
}
