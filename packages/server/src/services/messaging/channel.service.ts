import type { SemanticStatus } from '@zenith/shared/core';
/**
 * Channel（站内公众号 / 系统号）服务
 *
 * 两种投递语义：
 *  - broadcast：全员可见（系统公告）
 *  - targeted ：仅指定用户可见（工作流待办等定向通知）
 *
 * 发送者身份由频道（name/avatar）承载，消息 publishedById 仅记录触发的管理员/系统（可空），
 * 不依赖 users 表的机器人假用户。
 */
import { and, desc, eq, exists, gt, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../../db';
import { rememberTransactionEffect, flushTransactionEffects } from '../../lib/transaction-effects';
import type { DbExecutor, DbTransaction } from '../../db/types';
import {
  channels,
  channelMessages,
  channelSubscriptions,
  channelMessageTargets,
  users,
  userRoles,
  type ChannelRow,
  type ChannelMessageRow,
} from '../../db/schema';
import type { ChatCard, ChatMessageExtra } from '@zenith/shared/chat';
import type { PaginatedResponse, QueryOutputOf } from '@zenith/shared/core';
import {
  channelContract,
  channelMessageContract,
  type Channel,
  type ChannelAdmin,
  type ChannelMessage,
  type ChannelMessageType,
  type ChannelSubscriber,
  type CreateChannelInput,
  type UpdateChannelInput,
  type ChannelPublishAudienceInput,
} from '@zenith/shared/messaging';
import type { PublishChannelInput } from '@zenith/shared/mp';
import { SYSTEM_CHANNEL_CODE } from '@zenith/shared/platform';
import { HTTPException } from 'hono/http-exception';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import { requireRow } from '../../lib/db-assert';
import { buildListResult, listRows } from '../../lib/list-query';
import { currentUser } from '../../lib/context';
import { exactTenantCondition, isPlatformAdmin } from '../../lib/tenant';
import { config } from '../../config';
import { formatDateTime, formatNullableDateTime, formatTimestamps, parseDateTimeInput } from '../../lib/datetime';
import { broadcast, scheduleBroadcast, scheduleSendToUsers } from '../../lib/ws-manager';
import { keywordCondition, withPagination, buildWhere } from '../../lib/where-helpers';
import { sanitizeCmsHtml } from '../cms/cms-html-sanitizer';
import logger from '../../lib/logger';
import {
  collectScheduledJobs,
  listOverdueScheduledJobs,
  type ScheduledMonitorQuery,
} from '../../lib/job-monitor/scheduled';

/** 频道为平台资源。租户账号通过用户侧入口消费启用频道。 */
export async function ensurePlatformChannel(
  channelId: number,
  options: { enabledOnly?: boolean } = {},
): Promise<ChannelRow> {
  return requireRow(
    await db.query.channels.findFirst({
      where: buildWhere(
        eq(channels.id, channelId),
        exactTenantCondition(channels.tenantId, null),
        options.enabledOnly ? eq(channels.status, 'enabled') : undefined,
      ),
    }),
    '频道不存在',
  );
}

/** 频道导出由通用导出接口执行，沿用频道管理的授权规则。 */
export function assertPlatformChannelManagement(user = currentUser()): void {
  if (config.multiTenantMode && !isPlatformAdmin(user)) {
    throw new HTTPException(403, { message: '仅平台管理员可管理频道' });
  }
}

export function channelScheduledMessageDueCondition(asOf: Date) {
  return and(eq(channelMessages.status, 'scheduled'), lte(channelMessages.scheduledAt, asOf));
}

const scheduledMonitor: ScheduledMonitorQuery = {
  key: 'channel-message',
  label: '频道定时消息',
  table: channelMessages,
  due: channelScheduledMessageDueCondition,
  id: channelMessages.id,
  title: sql`coalesce(nullif(${channelMessages.title}, ''), '频道定时消息 #' || ${channelMessages.id})`,
  status: channelMessages.status,
  dueAt: channelMessages.scheduledAt,
  dateColumn: channelMessages.scheduledAt,
  drillDown: { path: '/system/channels', label: '查看频道管理' },
};

export function getChannelScheduledHealth() {
  return collectScheduledJobs(scheduledMonitor);
}
export function listOverdueChannelScheduled(limit: number) {
  return listOverdueScheduledJobs(scheduledMonitor, limit);
}

interface PublishInput {
  type: ChannelMessageType;
  content: string;
  title?: string | null;
  extra?: ChatMessageExtra | null;
  publishedById?: number | null;
  dedupeKey?: string | null;
}

export function mapChannelMessage(
  row: ChannelMessageRow,
  isRead: boolean,
  senderUserName: string | null = null,
): ChannelMessage {
  const retracted = row.retractedAt != null;
  return {
    id: row.id,
    channelId: row.channelId,
    audienceType: row.audienceType,
    type: row.type,
    title: retracted ? null : row.title,
    content: retracted ? '' : row.content,
    extra: retracted ? null : ((row.extra as ChatMessageExtra | null) ?? null),
    publishedById: row.publishedById,
    direction: row.direction,
    senderUserId: row.senderUserId,
    senderUserName,
    isRead,
    status: row.status,
    scheduledAt: formatNullableDateTime(row.scheduledAt),
    isRetracted: retracted,
    retractedAt: formatNullableDateTime(row.retractedAt),
    createdAt: formatDateTime(row.createdAt),
  };
}

/** 当前用户对频道可见消息的 WHERE 条件（broadcast 全员 ∪ targeted 命中本人 ∪ 本人发出的 in 消息） */
function visibleMessagesWhere(channelCondition: SQL, userId: number) {
  return and(
    channelCondition,
    eq(channelMessages.status, 'sent'),
    or(
      eq(channelMessages.audienceType, 'broadcast'),
      and(eq(channelMessages.direction, 'in'), eq(channelMessages.senderUserId, userId)),
      exists(
        db
          .select({ x: sql`1` })
          .from(channelMessageTargets)
          .where(
            and(eq(channelMessageTargets.messageId, channelMessages.id), eq(channelMessageTargets.userId, userId)),
          ),
      ),
    ),
  );
}

/** 单频道形态：消息流分页与 markRead 使用 */
function visibleMessageWhere(channelId: number, userId: number) {
  return visibleMessagesWhere(eq(channelMessages.channelId, channelId), userId);
}

// ─── 系统号定位 ──────────────────────────────────────────────────────────────
let cachedSystemChannelId: number | null = null;

/** 内置「Zenith 助手」系统号 ID（种子写入，缓存命中后不再查库） */
export async function getSystemChannelId(): Promise<number | null> {
  if (cachedSystemChannelId != null) return cachedSystemChannelId;
  const ch = await db.query.channels.findFirst({
    where: and(eq(channels.code, SYSTEM_CHANNEL_CODE), exactTenantCondition(channels.tenantId, null)),
    columns: { id: true },
  });
  cachedSystemChannelId = ch?.id ?? null;
  return cachedSystemChannelId;
}

// ─── 发布 ────────────────────────────────────────────────────────────────────

/** 广播：发布一条全员可见的频道消息，并实时推送给所有用户 */
export async function publishBroadcast(channelId: number, input: PublishInput): Promise<ChannelMessage> {
  const [row] = await db
    .insert(channelMessages)
    .values({
      channelId,
      audienceType: 'broadcast',
      type: input.type,
      title: input.title ?? null,
      content: input.content,
      extra: input.extra ?? null,
      publishedById: input.publishedById ?? null,
    })
    .returning();

  const msg = mapChannelMessage(row, false);
  // 全员消息直接推给全部在线连接（WS 仅管理员可连，与 users 全表等价），省掉整表查询
  scheduleBroadcast({ type: 'channel:message', payload: msg });
  return msg;
}

/** Caller commits the message, target rows and consumer receipt together; WS is only a post-commit hint. */
export async function publishTargetedWithin(
  tx: DbTransaction,
  channelId: number,
  userIds: number[],
  input: PublishInput,
): Promise<ChannelMessage | null> {
  const unique = [...new Set(userIds)].filter((id) => id > 0);
  if (unique.length === 0) return null;
  const dedupeKey = input.dedupeKey?.slice(0, 192) || null;
  const result = await (async () => {
    const [inserted] = await tx
      .insert(channelMessages)
      .values({
        channelId,
        audienceType: 'targeted',
        type: input.type,
        title: input.title ?? null,
        content: input.content,
        extra: input.extra ?? null,
        publishedById: input.publishedById ?? null,
        dedupeKey,
      })
      .onConflictDoNothing({
        target: channelMessages.dedupeKey,
        where: sql`${channelMessages.dedupeKey} is not null`,
      })
      .returning();
    if (!inserted) {
      if (!dedupeKey) throw new Error('频道定向消息写入失败');
      const [existing] = await tx
        .select()
        .from(channelMessages)
        .where(eq(channelMessages.dedupeKey, dedupeKey))
        .limit(1);
      if (!existing) throw new Error('频道定向消息幂等回查失败');
      return { row: existing, inserted: false };
    }
    await tx.insert(channelMessageTargets).values(unique.map((userId) => ({ messageId: inserted.id, userId })));
    return { row: inserted, inserted: true };
  })();
  const msg = mapChannelMessage(result.row, false);
  if (result.inserted)
    rememberTransactionEffect(tx, `channel-message:${msg.id}`, async () => {
      scheduleSendToUsers(
        unique.map((userId) => ({ userId })),
        { type: 'channel:message', payload: msg },
      );
    });
  return msg;
}

/** 定向发布的请求入口。 */
export async function publishTargeted(
  channelId: number,
  userIds: number[],
  input: PublishInput,
): Promise<ChannelMessage | null> {
  let committed: DbTransaction | undefined;
  const message = await db.transaction((tx) => {
    committed = tx;
    return publishTargetedWithin(tx, channelId, userIds, input);
  });
  await flushTransactionEffects(committed!);
  return message;
}

export async function getSystemChannelIdWithin(tx: DbTransaction): Promise<number | null> {
  const [row] = await tx
    .select({ id: channels.id })
    .from(channels)
    .where(and(eq(channels.code, SYSTEM_CHANNEL_CODE), exactTenantCondition(channels.tenantId, null)))
    .limit(1);
  return row?.id ?? null;
}

// ─── 查询（HTTP 上下文） ───────────────────────────────────────────────────────

type SubscriptionState = Pick<typeof channelSubscriptions.$inferSelect, 'lastReadAt' | 'isMuted'>;

/** 当前用户的全部订阅：channelId → 订阅状态（未订阅的频道不在其中） */
async function loadSubscriptionMap(userId: number, executor: DbExecutor = db): Promise<Map<number, SubscriptionState>> {
  const rows = await executor
    .select({
      channelId: channelSubscriptions.channelId,
      lastReadAt: channelSubscriptions.lastReadAt,
      isMuted: channelSubscriptions.isMuted,
    })
    .from(channelSubscriptions)
    .where(eq(channelSubscriptions.userId, userId));
  return new Map(rows.map((r) => [r.channelId, { lastReadAt: r.lastReadAt, isMuted: r.isMuted }]));
}

/**
 * 批量装配频道视图：未读数与最后一条消息按频道集合一次聚合，查询数与频道数无关（固定 3 条），
 * 不逐频道 `findFirst` + 两次 `$count` + 取尾消息（后者每频道 4 次、`Promise.all` 一次打满连接池）。
 *
 * - 广播未读：与该用户的订阅行 LEFT JOIN，`created_at > last_read_at`（无订阅 / 未读过 → 全部计入），与旧语义一致；
 * - 定向未读：`channel_message_targets` 本人未读 ⋈ 频道为 `targeted` 的已发送未撤回消息；
 * - 尾消息：对用户可见的消息按频道 `DISTINCT ON` 取 id 最大的一条。
 */
export async function buildChannelViews(
  chs: ChannelRow[],
  userId: number,
  subscriptions: Map<number, SubscriptionState>,
  isSubscribed: (ch: ChannelRow) => boolean,
  executor: DbExecutor = db,
): Promise<Channel[]> {
  if (chs.length === 0) return [];
  const channelIds = chs.map((ch) => ch.id);
  const inChannels = inArray(channelMessages.channelId, channelIds);
  const sentAndVisible = and(eq(channelMessages.status, 'sent'), isNull(channelMessages.retractedAt));
  const unread = sql<number>`count(*)::int`;

  const [broadcastRows, targetedRows, lastRows] = await Promise.all([
    executor
      .select({ channelId: channelMessages.channelId, unread })
      .from(channelMessages)
      .leftJoin(
        channelSubscriptions,
        and(eq(channelSubscriptions.channelId, channelMessages.channelId), eq(channelSubscriptions.userId, userId)),
      )
      .where(
        and(
          inChannels,
          eq(channelMessages.audienceType, 'broadcast'),
          sentAndVisible,
          or(isNull(channelSubscriptions.lastReadAt), gt(channelMessages.createdAt, channelSubscriptions.lastReadAt)),
        ),
      )
      .groupBy(channelMessages.channelId),
    executor
      .select({ channelId: channelMessages.channelId, unread })
      .from(channelMessageTargets)
      .innerJoin(channelMessages, eq(channelMessages.id, channelMessageTargets.messageId))
      .where(
        and(
          eq(channelMessageTargets.userId, userId),
          isNull(channelMessageTargets.readAt),
          inChannels,
          eq(channelMessages.audienceType, 'targeted'),
          sentAndVisible,
        ),
      )
      .groupBy(channelMessages.channelId),
    executor
      .selectDistinctOn([channelMessages.channelId])
      .from(channelMessages)
      .where(visibleMessagesWhere(inChannels, userId))
      .orderBy(channelMessages.channelId, desc(channelMessages.id)),
  ]);

  const broadcastUnread = new Map(broadcastRows.map((r) => [r.channelId, r.unread]));
  const targetedUnread = new Map(targetedRows.map((r) => [r.channelId, r.unread]));
  const lastMessage = new Map(lastRows.map((r) => [r.channelId, r]));

  return chs.map((ch) => {
    const sub = subscriptions.get(ch.id);
    const last = lastMessage.get(ch.id);
    return {
      id: ch.id,
      code: ch.code,
      name: ch.name,
      avatar: ch.avatar,
      description: ch.description,
      type: ch.type,
      builtin: ch.builtin,
      status: ch.status,
      unreadCount: (broadcastUnread.get(ch.id) ?? 0) + (targetedUnread.get(ch.id) ?? 0),
      lastMessage: last ? mapChannelMessage(last, true) : null,
      isMuted: sub?.isMuted ?? false,
      isSubscribed: isSubscribed(ch),
      tenantId: ch.tenantId,
      ...formatTimestamps(ch),
    };
  });
}

/** 我的频道列表（系统号全部强制可见 + 已订阅的运营号） */
export async function listMyChannels(): Promise<Channel[]> {
  const me = currentUser().userId;
  const subscriptions = await loadSubscriptionMap(me);
  const chs = await db.query.channels.findMany({
    where: and(eq(channels.status, 'enabled'), exactTenantCondition(channels.tenantId, null)),
    orderBy: [desc(channels.builtin), channels.id],
  });
  const visible = chs.filter((ch) => ch.type === 'system' || subscriptions.has(ch.id));
  return buildChannelViews(visible, me, subscriptions, (ch) => ch.type === 'system' || subscriptions.has(ch.id));
}

/** 频道消息流（仅当前用户可见的消息，分页，按时间倒序） */
export async function listChannelMessages(channelId: number, q: QueryOutputOf<typeof channelContract.messages>) {
  await ensurePlatformChannel(channelId, { enabledOnly: true });
  const { page, pageSize } = q;
  const me = currentUser().userId;
  const sub = await db.query.channelSubscriptions.findFirst({
    where: and(eq(channelSubscriptions.channelId, channelId), eq(channelSubscriptions.userId, me)),
    columns: { lastReadAt: true },
  });
  const lastReadAt = sub?.lastReadAt ?? null;
  const where = visibleMessageWhere(channelId, me);

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(channelMessages, where),
    rows: async () => {
      const rows = await withPagination(
        db.select().from(channelMessages).where(where).orderBy(desc(channelMessages.id)).$dynamic(),
        page,
        pageSize,
      );

      const targetedIds = rows.filter((r) => r.audienceType === 'targeted').map((r) => r.id);
      const readMap = new Map<number, Date | null>();
      if (targetedIds.length > 0) {
        const tg = await db
          .select({ messageId: channelMessageTargets.messageId, readAt: channelMessageTargets.readAt })
          .from(channelMessageTargets)
          .where(and(inArray(channelMessageTargets.messageId, targetedIds), eq(channelMessageTargets.userId, me)));
        tg.forEach((t) => readMap.set(t.messageId, t.readAt));
      }

      return rows.map((r) => {
        const isRead =
          r.audienceType === 'broadcast' ? lastReadAt != null && r.createdAt <= lastReadAt : readMap.get(r.id) != null;
        return mapChannelMessage(r, isRead);
      });
    },
  });
}

/** 标记频道已读：更新订阅已读基线 + 把定向消息收件人标记已读 */
export async function markChannelRead(channelId: number): Promise<void> {
  await ensurePlatformChannel(channelId, { enabledOnly: true });
  const me = currentUser().userId;
  const now = new Date();

  await db
    .insert(channelSubscriptions)
    .values({ channelId, userId: me, lastReadAt: now })
    .onConflictDoUpdate({
      target: [channelSubscriptions.channelId, channelSubscriptions.userId],
      set: { lastReadAt: now },
    });

  const targetedMsgIds = db
    .select({ id: channelMessages.id })
    .from(channelMessages)
    .where(and(eq(channelMessages.channelId, channelId), eq(channelMessages.audienceType, 'targeted')));
  await db
    .update(channelMessageTargets)
    .set({ readAt: now })
    .where(
      and(
        inArray(channelMessageTargets.messageId, targetedMsgIds),
        eq(channelMessageTargets.userId, me),
        isNull(channelMessageTargets.readAt),
      ),
    );
}

/** 将某条卡片消息标记为已处理（置灰按钮 + 结果文案），并广播实时更新 */
export async function markChannelCardDoneWithin(
  tx: DbTransaction,
  messageId: number,
  semanticStatus: SemanticStatus,
): Promise<void> {
  const row = await tx.query.channelMessages.findFirst({ where: eq(channelMessages.id, messageId) });
  if (!row || row.type !== 'card') return;
  const extra = (row.extra as ChatMessageExtra | null) ?? {};
  if (!extra.card || extra.card.status === 'done') return;

  const newExtra: ChatMessageExtra = { ...extra, card: { ...extra.card, status: 'done', semanticStatus } };
  const [updated] = await tx
    .update(channelMessages)
    .set({ extra: newExtra })
    .where(eq(channelMessages.id, messageId))
    .returning();

  const msg = mapChannelMessage(updated, false);
  if (updated.audienceType === 'broadcast') {
    rememberTransactionEffect(tx, `channel-card:${msg.id}`, async () => {
      scheduleBroadcast({ type: 'channel:message', payload: msg });
    });
  } else {
    const tg = await tx
      .select({ userId: channelMessageTargets.userId })
      .from(channelMessageTargets)
      .where(eq(channelMessageTargets.messageId, messageId));
    rememberTransactionEffect(tx, `channel-card:${msg.id}`, async () => {
      scheduleSendToUsers(tg, { type: 'channel:message', payload: msg });
    });
  }
}

/** 将某工作流任务对应的待审批卡片置灰（jsonb 包含查询定位，重启后仍可靠） */
export async function markChannelTaskCardsDoneWithin(
  tx: DbTransaction,
  taskId: number,
  semanticStatus: SemanticStatus,
): Promise<void> {
  const match = JSON.stringify({ card: { status: 'pending', actions: [{ taskId }] } });
  const rows = await tx
    .select({ id: channelMessages.id })
    .from(channelMessages)
    .where(and(eq(channelMessages.type, 'card'), sql`${channelMessages.extra} @> ${match}::jsonb`));
  for (const r of rows) {
    await markChannelCardDoneWithin(tx, r.id, semanticStatus);
  }
}

export async function markChannelCardDone(messageId: number, semanticStatus: SemanticStatus): Promise<void> {
  let committed: DbTransaction | undefined;
  await db.transaction((tx) => {
    committed = tx;
    return markChannelCardDoneWithin(tx, messageId, semanticStatus);
  });
  await flushTransactionEffects(committed!);
}
export async function markChannelTaskCardsDone(taskId: number, semanticStatus: SemanticStatus): Promise<void> {
  let committed: DbTransaction | undefined;
  await db.transaction((tx) => {
    committed = tx;
    return markChannelTaskCardsDoneWithin(tx, taskId, semanticStatus);
  });
  await flushTransactionEffects(committed!);
}

// ─── 管理后台 ────────────────────────────────────────────────────────────────

function mapChannelAdmin(ch: ChannelRow, subscriberCount: number, messageCount: number): ChannelAdmin {
  return {
    id: ch.id,
    code: ch.code,
    name: ch.name,
    avatar: ch.avatar,
    description: ch.description,
    type: ch.type,
    builtin: ch.builtin,
    status: ch.status,
    subscriberCount,
    messageCount,
    ...formatTimestamps(ch),
  };
}

/** 系统号订阅数按全员计（懒创建订阅行不可靠），运营号按订阅表计 */
async function countSubscribers(ch: ChannelRow, userCount: number): Promise<number> {
  return ch.type === 'system' ? userCount : db.$count(channelSubscriptions, eq(channelSubscriptions.channelId, ch.id));
}

export async function listChannelsAdmin(q: QueryOutputOf<typeof channelContract.list>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    exactTenantCondition(channels.tenantId, null),
    keywordCondition(q.keyword, [channels.name, channels.code], 'ilike'),
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(channels, where),
    rows: async () => {
      const [rows, userCount] = await Promise.all([
        withPagination(
          db.select().from(channels).where(where).orderBy(desc(channels.builtin), channels.id).$dynamic(),
          page,
          pageSize,
        ),
        db.$count(users),
      ]);
      // 两条 GROUP BY 聚合取齐本页频道计数，查询数与页大小无关。
      const ids = rows.map((ch) => ch.id);
      const [subRows, msgRows] =
        ids.length === 0
          ? [[], []]
          : await Promise.all([
              db
                .select({ channelId: channelSubscriptions.channelId, count: sql<number>`count(*)::int` })
                .from(channelSubscriptions)
                .where(inArray(channelSubscriptions.channelId, ids))
                .groupBy(channelSubscriptions.channelId),
              db
                .select({ channelId: channelMessages.channelId, count: sql<number>`count(*)::int` })
                .from(channelMessages)
                .where(inArray(channelMessages.channelId, ids))
                .groupBy(channelMessages.channelId),
            ]);
      const subCounts = new Map(subRows.map((r) => [r.channelId, Number(r.count)]));
      const msgCounts = new Map(msgRows.map((r) => [r.channelId, Number(r.count)]));
      return rows.map((ch) =>
        mapChannelAdmin(
          ch,
          // 与 countSubscribers 同一口径：系统号订阅数按全员计（懒创建订阅行不可靠）
          ch.type === 'system' ? userCount : (subCounts.get(ch.id) ?? 0),
          msgCounts.get(ch.id) ?? 0,
        ),
      );
    },
  });
}

export async function getChannelBeforeAudit(id: number): Promise<ChannelAdmin> {
  const ch = await ensurePlatformChannel(id);
  const userCount = await db.$count(users);
  const [subscriberCount, messageCount] = await Promise.all([
    countSubscribers(ch, userCount),
    db.$count(channelMessages, eq(channelMessages.channelId, id)),
  ]);
  return mapChannelAdmin(ch, subscriberCount, messageCount);
}

export async function createChannel(input: CreateChannelInput): Promise<ChannelAdmin> {
  try {
    const [row] = await db
      .insert(channels)
      .values({
        code: input.code,
        name: input.name,
        avatar: input.avatar ?? null,
        description: input.description ?? null,
        type: 'business',
        tenantId: null,
        builtin: false,
        status: 'enabled',
      })
      .returning();
    return mapChannelAdmin(row, 0, 0);
  } catch (err) {
    rethrowPgUniqueViolation(err, '频道 code 已存在');
    throw err;
  }
}

export async function updateChannel(id: number, input: UpdateChannelInput): Promise<ChannelAdmin> {
  const [row] = await db
    .update(channels)
    .set({
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.avatar === undefined ? {} : { avatar: input.avatar }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.status === undefined ? {} : { status: input.status }),
    })
    .where(and(eq(channels.id, id), exactTenantCondition(channels.tenantId, null)))
    .returning();
  requireRow(row, '频道不存在');
  const userCount = await db.$count(users);
  const [subscriberCount, messageCount] = await Promise.all([
    countSubscribers(row, userCount),
    db.$count(channelMessages, eq(channelMessages.channelId, id)),
  ]);
  return mapChannelAdmin(row, subscriberCount, messageCount);
}

export async function deleteChannel(id: number): Promise<void> {
  const ch = await ensurePlatformChannel(id);
  if (ch.builtin) throw new HTTPException(400, { message: '内置系统号不可删除' });
  await db.delete(channels).where(and(eq(channels.id, id), exactTenantCondition(channels.tenantId, null)));
}

// ─── 群发受众展开 ──────────────────────────────────────────────────────────────

/** 将受众定义展开为目标用户 id 列表；mode=all 返回 null（走全员广播） */
async function resolveAudienceUserIds(audience: ChannelPublishAudienceInput): Promise<number[] | null> {
  switch (audience.mode) {
    case 'all':
      return null;
    case 'users':
      return [...new Set(audience.userIds ?? [])];
    case 'departments': {
      const ids = audience.departmentIds ?? [];
      if (ids.length === 0) return [];
      const rows = await db.select({ id: users.id }).from(users).where(inArray(users.departmentId, ids));
      return rows.map((r) => r.id);
    }
    case 'roles': {
      const ids = audience.roleIds ?? [];
      if (ids.length === 0) return [];
      const rows = await db.select({ userId: userRoles.userId }).from(userRoles).where(inArray(userRoles.roleId, ids));
      return [...new Set(rows.map((r) => r.userId))];
    }
    default:
      return null;
  }
}

/** 预估群发受众触达人数（all=全员数；其余=展开去重后的用户数） */
export async function estimateAudience(audience: ChannelPublishAudienceInput): Promise<number> {
  const ids = await resolveAudienceUserIds(audience);
  if (ids === null) return db.$count(users);
  return new Set(ids).size;
}

/** 从富文本 HTML 提取纯文本摘录（列表/会话预览用），截断到 500 字 */
export function htmlToPlainExcerpt(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

/** 由群发入参构造底层消息载荷（type + content + extra） */
function buildPublishPayload(input: PublishChannelInput, publishedById: number): PublishInput {
  if (input.type === 'image') {
    return { type: 'image', title: null, content: (input.imageUrl ?? '').trim(), extra: null, publishedById };
  }
  if (input.type === 'news') {
    // 正文富文本经白名单净化后随卡片投递；content 存纯文本摘录供预览/检索
    const bodyHtml = input.bodyHtml?.trim() ? sanitizeCmsHtml(input.bodyHtml) : null;
    const card: ChatCard = {
      title: (input.title ?? '').trim(),
      text: input.summary ?? null,
      cover: input.cover ?? null,
      bodyHtml,
      actions: input.linkUrl ? [{ key: 'open', label: '查看详情', action: 'link', url: input.linkUrl }] : null,
      source: '图文',
      status: null,
    };
    const excerpt = bodyHtml ? htmlToPlainExcerpt(bodyHtml) : '';
    return {
      type: 'news',
      title: card.title,
      content: excerpt || input.summary || card.title,
      extra: { card },
      publishedById,
    };
  }
  return { type: 'text', title: input.title ?? null, content: input.content, extra: null, publishedById };
}

/** 管理员群发：文本/图片/图文 + 受众(全员/用户/部门/角色) + 立即/定时/草稿 */
export async function publishToChannel(id: number, input: PublishChannelInput): Promise<ChannelMessage> {
  await ensurePlatformChannel(id);
  const me = currentUser();
  const payload = buildPublishPayload(input, me.userId);

  if (input.sendMode !== 'now') {
    return saveDeferredMessage(id, input, payload);
  }
  if (input.audience.mode === 'all') {
    return publishBroadcast(id, payload);
  }
  const userIds = await resolveAudienceUserIds(input.audience);
  const msg = await publishTargeted(id, userIds ?? [], payload);
  if (!msg) throw new HTTPException(400, { message: '目标受众为空，无法发送' });
  return msg;
}

/** 测试发送：仅定向发给当前操作管理员本人，用于群发前预览确认 */
export async function testSend(id: number, input: PublishChannelInput): Promise<ChannelMessage> {
  await ensurePlatformChannel(id);
  const me = currentUser();
  const payload = buildPublishPayload(input, me.userId);
  const msg = await publishTargeted(id, [me.userId], payload);
  if (!msg) throw new HTTPException(400, { message: '测试发送失败' });
  return msg;
}

// ─── 草稿 / 定时群发 ────────────────────────────────────────────────────────────

/** 写入一条草稿/定时消息（不投递；定时由扫描任务到点发布） */
async function saveDeferredMessage(
  channelId: number,
  input: PublishChannelInput,
  payload: PublishInput,
): Promise<ChannelMessage> {
  const audienceType = input.audience.mode === 'all' ? 'broadcast' : 'targeted';
  const scheduledAt = input.sendMode === 'scheduled' ? parseDateTimeInput(input.scheduledAt) : null;
  const [row] = await db
    .insert(channelMessages)
    .values({
      channelId,
      audienceType,
      type: payload.type,
      title: payload.title ?? null,
      content: payload.content,
      extra: payload.extra ?? null,
      publishedById: payload.publishedById ?? null,
      status: input.sendMode === 'draft' ? 'draft' : 'scheduled',
      scheduledAt,
      targetSpec: input.audience,
    })
    .returning();
  return mapChannelMessage(row, false);
}

/** 真正投递一条延迟消息：改 sent + 写 targets + WS 推送 */
async function deliverDeferredRow(row: ChannelMessageRow): Promise<void> {
  await ensurePlatformChannel(row.channelId);
  await db.update(channelMessages).set({ status: 'sent' }).where(eq(channelMessages.id, row.id));
  const msg = mapChannelMessage({ ...row, status: 'sent' }, false);
  if (row.audienceType === 'broadcast') {
    scheduleBroadcast({ type: 'channel:message', payload: msg });
    return;
  }
  const spec = (row.targetSpec as ChannelPublishAudienceInput | null) ?? { mode: 'all' };
  const userIds = [...new Set((await resolveAudienceUserIds(spec)) ?? [])].filter((x) => x > 0);
  if (userIds.length > 0) {
    await db.insert(channelMessageTargets).values(userIds.map((userId) => ({ messageId: row.id, userId })));
    scheduleSendToUsers(
      userIds.map((userId) => ({ userId })),
      { type: 'channel:message', payload: msg },
    );
  }
}

/** 系统定时任务：扫描到期的定时消息并发布（registerSystemRecurringJob 每分钟触发） */
export async function publishDueScheduledMessages(): Promise<void> {
  const due = await db.query.channelMessages.findMany({
    where: channelScheduledMessageDueCondition(new Date()),
    orderBy: [channelMessages.scheduledAt],
    limit: 50,
  });
  for (const row of due) {
    try {
      await deliverDeferredRow(row);
    } catch (err) {
      logger.error(`channel scheduled publish failed (msg ${row.id}):`, err);
    }
  }
}

// ─── 消息记录管理（已发 / 草稿 / 定时） ────────────────────────────────────────

/** 管理端：某频道的群发消息记录列表（direction=out，含已发/草稿/定时） */
export async function listChannelMessageRecords(
  channelId: number,
  q: QueryOutputOf<typeof channelMessageContract.adminMessages>,
): Promise<PaginatedResponse<ChannelMessage>> {
  await ensurePlatformChannel(channelId);
  const { page, pageSize } = q;
  const where = buildWhere(
    eq(channelMessages.channelId, channelId),
    eq(channelMessages.direction, 'out'),
    q.status ? eq(channelMessages.status, q.status) : undefined,
  );
  return listRows({
    page,
    pageSize,
    table: channelMessages,
    where,
    orderBy: [desc(channelMessages.id)],
    map: (r) => mapChannelMessage(r, true),
  });
}

export async function getChannelMessageBeforeAudit(messageId: number): Promise<ChannelMessage> {
  const row = requireRow(
    await db.query.channelMessages.findFirst({ where: eq(channelMessages.id, messageId) }),
    '消息不存在',
  );
  await ensurePlatformChannel(row.channelId);
  return mapChannelMessage(row, true);
}

/** 取出一条可编辑的延迟消息（草稿/定时），已发拒绝 */
async function ensureDeferredMessage(messageId: number): Promise<ChannelMessageRow> {
  const row = requireRow(
    await db.query.channelMessages.findFirst({ where: eq(channelMessages.id, messageId) }),
    '消息不存在',
  );
  await ensurePlatformChannel(row.channelId);
  if (row.status === 'sent') throw new HTTPException(400, { message: '已发送的消息不可修改' });
  return row;
}

/** 编辑草稿/定时消息 */
export async function updateDeferredMessage(messageId: number, input: PublishChannelInput): Promise<ChannelMessage> {
  const row = await ensureDeferredMessage(messageId);
  const me = currentUser();
  const payload = buildPublishPayload(input, me.userId);
  const audienceType = input.audience.mode === 'all' ? 'broadcast' : 'targeted';
  const scheduledAt = input.sendMode === 'scheduled' ? parseDateTimeInput(input.scheduledAt) : null;
  const [updated] = await db
    .update(channelMessages)
    .set({
      audienceType,
      type: payload.type,
      title: payload.title ?? null,
      content: payload.content,
      extra: payload.extra ?? null,
      status: input.sendMode === 'draft' ? 'draft' : 'scheduled',
      scheduledAt,
      targetSpec: input.audience,
    })
    .where(eq(channelMessages.id, row.id))
    .returning();
  return mapChannelMessage(updated, false);
}

/** 删除草稿 / 取消定时 */
export async function deleteDeferredMessage(messageId: number): Promise<void> {
  await ensureDeferredMessage(messageId);
  await db.delete(channelMessages).where(eq(channelMessages.id, messageId));
}

/** 立即发送一条草稿/定时消息 */
export async function publishDeferredMessageNow(messageId: number): Promise<ChannelMessage> {
  const row = await ensureDeferredMessage(messageId);
  await deliverDeferredRow(row);
  const sent = await db.query.channelMessages.findFirst({ where: eq(channelMessages.id, messageId) });
  return mapChannelMessage(sent!, true);
}

/** 撤回一条已发送的群发/客服消息（F）：标记 retractedAt + WS 通知客户端移除 */
export async function retractMessage(messageId: number): Promise<void> {
  const row = requireRow(
    await db.query.channelMessages.findFirst({ where: eq(channelMessages.id, messageId) }),
    '消息不存在',
  );
  await ensurePlatformChannel(row.channelId);
  if (row.status !== 'sent') throw new HTTPException(400, { message: '仅已发送的消息可撤回' });
  if (row.direction !== 'out') throw new HTTPException(400, { message: '仅频道发出的消息可撤回' });
  if (row.retractedAt != null) return;
  await db.update(channelMessages).set({ retractedAt: new Date() }).where(eq(channelMessages.id, messageId));
  // 实时通知：广播全员 / 定向通知目标用户移除该消息
  const payload = { channelId: row.channelId, messageId };
  if (row.audienceType === 'broadcast') {
    broadcast({ type: 'channel:message-retract', payload });
  } else {
    const tg = await db
      .select({ userId: channelMessageTargets.userId })
      .from(channelMessageTargets)
      .where(eq(channelMessageTargets.messageId, messageId));
    scheduleSendToUsers(tg, { type: 'channel:message-retract', payload });
  }
}

// ─── 订阅（运营号） ───────────────────────────────────────────────────────────

export async function subscribeChannel(channelId: number): Promise<boolean> {
  const me = currentUser().userId;
  const ch = await ensurePlatformChannel(channelId, { enabledOnly: true });
  if (ch.type === 'system') throw new HTTPException(400, { message: '系统号默认全员订阅，无需操作' });
  const inserted = await db
    .insert(channelSubscriptions)
    .values({ channelId, userId: me, lastReadAt: null })
    .onConflictDoNothing()
    .returning({ channelId: channelSubscriptions.channelId });
  // 返回是否为首次订阅，由路由层据此触发「关注欢迎语」自动回复
  return inserted.length > 0;
}

export async function unsubscribeChannel(channelId: number): Promise<void> {
  const me = currentUser().userId;
  const ch = await ensurePlatformChannel(channelId);
  if (ch.type === 'system') throw new HTTPException(400, { message: '系统号不可退订' });
  await db
    .delete(channelSubscriptions)
    .where(and(eq(channelSubscriptions.channelId, channelId), eq(channelSubscriptions.userId, me)));
}

/** 可发现（未订阅）的运营号列表 */
export async function listDiscoverableChannels(keyword?: string): Promise<Channel[]> {
  const me = currentUser().userId;
  const subscriptions = await loadSubscriptionMap(me);
  const chs = await db.query.channels.findMany({
    where: and(
      eq(channels.status, 'enabled'),
      eq(channels.type, 'business'),
      exactTenantCondition(channels.tenantId, null),
      keywordCondition(keyword, [channels.name, channels.description], 'ilike'),
    ),
    orderBy: [channels.id],
  });
  const discoverable = chs.filter((ch) => !subscriptions.has(ch.id));
  return buildChannelViews(discoverable, me, subscriptions, () => false);
}

// ─── 订阅者管理 ────────────────────────────────────────────────────────────────

function mapSubscriber(
  u: { id: number; nickname: string | null; username: string; avatar: string | null },
  subscribedAt: Date | null,
  isMuted: boolean,
): ChannelSubscriber {
  return {
    userId: u.id,
    name: u.nickname || u.username,
    avatar: u.avatar,
    subscribedAt: formatNullableDateTime(subscribedAt),
    isMuted,
  };
}

/** 订阅者列表：系统号=全员用户（只读）；运营号=订阅表用户。分页 + 按名称搜索。 */
export async function listChannelSubscribers(
  channelId: number,
  q: QueryOutputOf<typeof channelContract.subscribers>,
): Promise<PaginatedResponse<ChannelSubscriber>> {
  const { page, pageSize } = q;
  const ch = await ensurePlatformChannel(channelId);
  const nameWhere = keywordCondition(q.keyword, [users.nickname, users.username], 'ilike');

  if (ch.type === 'system') {
    return buildListResult({
      page,
      pageSize,
      count: () => db.$count(users, nameWhere),
      rows: () =>
        withPagination(
          db
            .select({ id: users.id, nickname: users.nickname, username: users.username, avatar: users.avatar })
            .from(users)
            .where(nameWhere)
            .orderBy(users.id)
            .$dynamic(),
          page,
          pageSize,
        ),
      map: (u) => mapSubscriber(u, null, false),
    });
  }

  const where = buildWhere(eq(channelSubscriptions.channelId, channelId), nameWhere);
  const subscribed = exists(
    db
      .select({ id: channelSubscriptions.userId })
      .from(channelSubscriptions)
      .where(and(eq(channelSubscriptions.channelId, channelId), eq(channelSubscriptions.userId, users.id))),
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(users, and(nameWhere, subscribed)),
    rows: () =>
      withPagination(
        db
          .select({
            id: users.id,
            nickname: users.nickname,
            username: users.username,
            avatar: users.avatar,
            subscribedAt: channelSubscriptions.subscribedAt,
            isMuted: channelSubscriptions.isMuted,
          })
          .from(channelSubscriptions)
          .innerJoin(users, eq(users.id, channelSubscriptions.userId))
          .where(where)
          .orderBy(desc(channelSubscriptions.subscribedAt))
          .$dynamic(),
        page,
        pageSize,
      ),
    map: (r) => mapSubscriber(r, r.subscribedAt, r.isMuted),
  });
}

/** 运营号批量添加订阅者 */
export async function addChannelSubscribers(channelId: number, userIds: number[]): Promise<void> {
  const ch = await ensurePlatformChannel(channelId);
  if (ch.type === 'system') throw new HTTPException(400, { message: '系统号默认全员订阅，无需添加' });
  const unique = [...new Set(userIds)].filter((x) => x > 0);
  if (unique.length === 0) return;
  await db
    .insert(channelSubscriptions)
    .values(unique.map((userId) => ({ channelId, userId, lastReadAt: null })))
    .onConflictDoNothing();
}

/** 运营号移除订阅者 */
export async function removeChannelSubscriber(channelId: number, userId: number): Promise<void> {
  const ch = await ensurePlatformChannel(channelId);
  if (ch.type === 'system') throw new HTTPException(400, { message: '系统号不可移除订阅者' });
  await db
    .delete(channelSubscriptions)
    .where(and(eq(channelSubscriptions.channelId, channelId), eq(channelSubscriptions.userId, userId)));
}

/** 导出订阅者（全部，不分页） */
export async function exportChannelSubscribers(channelId: number, keyword?: string): Promise<ChannelSubscriber[]> {
  assertPlatformChannelManagement();
  const ch = await ensurePlatformChannel(channelId);
  const nameWhere = keywordCondition(keyword, [users.nickname, users.username], 'ilike');

  if (ch.type === 'system') {
    const rows = await db
      .select({ id: users.id, nickname: users.nickname, username: users.username, avatar: users.avatar })
      .from(users)
      .where(nameWhere)
      .orderBy(users.id);
    return rows.map((u) => mapSubscriber(u, null, false));
  }
  const rows = await db
    .select({
      id: users.id,
      nickname: users.nickname,
      username: users.username,
      avatar: users.avatar,
      subscribedAt: channelSubscriptions.subscribedAt,
      isMuted: channelSubscriptions.isMuted,
    })
    .from(channelSubscriptions)
    .innerJoin(users, eq(users.id, channelSubscriptions.userId))
    .where(and(eq(channelSubscriptions.channelId, channelId), nameWhere))
    .orderBy(desc(channelSubscriptions.subscribedAt));
  return rows.map((r) => mapSubscriber(r, r.subscribedAt, r.isMuted));
}
