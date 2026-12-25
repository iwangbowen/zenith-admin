import { count, desc, eq, and, lte, inArray, isNull, isNotNull, sql, or, getTableColumns, type SQL } from 'drizzle-orm';
import { buildWhere, dateRangeConditions, withPagination, keywordCondition } from '../../lib/where-helpers';
import { db } from '../../db';
import type { DbExecutor } from '../../db/types';
import {
  announcements,
  announcementRecipients,
  announcementReads,
  users,
  userRoles,
  roles,
  departments,
} from '../../db/schema';
import { broadcastScoped, sendToUser } from '../../lib/ws-manager';
import { tenantCondition, getCreateTenantId } from '../../lib/tenant';
import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { buildListResult, emptyListResult } from '../../lib/list-query';
import { HTTPException } from 'hono/http-exception';
import { currentUser } from '../../lib/context';
import type { AnnouncementAttachment, announcementContract } from '@zenith/shared/messaging';
import type { QueryOutputOf } from '@zenith/shared/core';
import { listBusinessFiles, saveBusinessFiles } from '../files/business-files.service';
import { formatNullableDateTime, formatTimestamps, parseDateTimeInput } from '../../lib/datetime';
import { sanitizeCmsHtml } from '../cms/cms-html-sanitizer';
import { deferTransactionEffectIfActive } from '../../lib/transaction-effects';

let announcementWsSeq = 0;
function scheduleAfterCommandOrImmediate(run: () => void): void {
  if (deferTransactionEffectIfActive(`announcement-ws:${++announcementWsSeq}`, async () => run())) return;
  setImmediate(run);
}

// ─── 数据映射 ─────────────────────────────────────────────────────────────────

export function mapAnnouncement(row: typeof announcements.$inferSelect) {
  return {
    ...row,
    targetType: row.targetType as 'all' | 'specific',
    publishTime: formatNullableDateTime(row.publishTime),
    ...formatTimestamps(row),
  };
}

// ─── 访问过滤条件（只能看到自己有权限的公告）────────────────────────────────

export function buildAccessFilter(userId: number) {
  return or(
    eq(announcements.targetType, 'all'),
    sql`EXISTS (
      SELECT 1 FROM announcement_recipients ar
      WHERE ar.announcement_id = ${announcements.id}
      AND (
        (ar.recipient_type = 'user' AND ar.recipient_id = ${userId})
        OR (ar.recipient_type = 'role' AND ar.recipient_id IN (
          SELECT role_id FROM user_roles WHERE user_id = ${userId}
        ))
        OR (ar.recipient_type = 'dept' AND ar.recipient_id = (
          SELECT department_id FROM users WHERE id = ${userId}
        ))
      )
    )`,
  );
}

/** 当前用户可见的公告：已发布 ∧ 在收件范围内 ∧ 租户可见；收件箱、未读数与顶部公告列表共用同一口径 */
function visibleAnnouncementsWhere(user: ReturnType<typeof currentUser>) {
  return buildWhere(
    eq(announcements.publishStatus, 'published'),
    buildAccessFilter(user.userId),
    tenantCondition(announcements, user),
  );
}

// ─── 收件人管理 ───────────────────────────────────────────────────────────────

export async function saveRecipients(
  executor: DbExecutor,
  announcementId: number,
  recipientList: Array<{ recipientType: string; recipientId: number }>,
) {
  await executor.delete(announcementRecipients).where(eq(announcementRecipients.announcementId, announcementId));
  if (recipientList.length > 0) {
    await executor
      .insert(announcementRecipients)
      .values(
        recipientList.map((r) => ({ announcementId, recipientType: r.recipientType, recipientId: r.recipientId })),
      )
      .onConflictDoNothing();
  }
}

// ─── 附件管理 ─────────────────────────────────────────────────────────────────

async function saveAnnouncementAttachments(executor: DbExecutor, announcementId: number, fileIds: string[]) {
  await saveBusinessFiles(executor, 'announcement', announcementId, fileIds);
}

/** 公告附件：复用业务文件通用查询（按 sortOrder, id 排序），只投影契约字段 */
async function listAnnouncementAttachments(announcementId: number): Promise<AnnouncementAttachment[]> {
  const rows = await listBusinessFiles('announcement', announcementId);
  return rows.map(({ id, fileId, file, sortOrder, createdAt }) => ({ id, fileId, file, sortOrder, createdAt }));
}

// ─── WebSocket 广播 ───────────────────────────────────────────────────────────

import type { WsMessage } from '@zenith/shared/platform';

async function resolveAnnouncementAudience(
  announcementId: number,
  targetType: string,
  tenantId: number | null,
): Promise<'all' | Set<number>> {
  if (targetType === 'all') return 'all';
  const recipientRows = await db
    .select()
    .from(announcementRecipients)
    .where(eq(announcementRecipients.announcementId, announcementId));
  const userIdSet = new Set<number>();
  recipientRows.filter((r) => r.recipientType === 'user').forEach((r) => userIdSet.add(r.recipientId));
  const roleIds = recipientRows.filter((r) => r.recipientType === 'role').map((r) => r.recipientId);
  if (roleIds.length > 0) {
    const roleUsers = await db
      .select({ userId: userRoles.userId })
      .from(userRoles)
      .where(inArray(userRoles.roleId, roleIds));
    roleUsers.forEach((r) => userIdSet.add(r.userId));
  }
  const deptIds = recipientRows.filter((r) => r.recipientType === 'dept').map((r) => r.recipientId);
  if (deptIds.length > 0) {
    const tenantFilter = tenantId == null ? undefined : eq(users.tenantId, tenantId);
    const deptUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.departmentId, deptIds), tenantFilter));
    deptUsers.forEach((u) => userIdSet.add(u.id));
  }
  return userIdSet;
}

function dispatchToAudience(audience: 'all' | Set<number>, message: WsMessage, tenantId: number | null) {
  scheduleAfterCommandOrImmediate(() => {
    if (audience === 'all') broadcastScoped(tenantId, message);
    else for (const uid of audience) sendToUser(uid, message);
  });
}

export async function broadcastAnnouncement(announcement: ReturnType<typeof mapAnnouncement>, announcementId: number) {
  const audience = await resolveAnnouncementAudience(announcementId, announcement.targetType, announcement.tenantId);
  dispatchToAudience(audience, { type: 'announcement:new', payload: announcement }, announcement.tenantId);
}

// ─── 业务逻辑 ─────────────────────────────────────────────────────────────────

export async function listPublishedForUser() {
  const user = currentUser();
  const rows = await db.query.announcements.findMany({
    where: visibleAnnouncementsWhere(user),
    with: { reads: { where: eq(announcementReads.userId, user.userId), columns: { id: true } } },
    orderBy: [desc(announcements.publishTime)],
    limit: 20,
  });
  return rows.map(({ reads, ...row }) => ({ ...mapAnnouncement(row), isRead: reads.length > 0 }));
}

export async function markAnnouncementRead(announcementId: number) {
  const userId = currentUser().userId;
  await db.insert(announcementReads).values({ announcementId, userId }).onConflictDoNothing();
  scheduleAfterCommandOrImmediate(() =>
    sendToUser(userId, { type: 'announcement:read', payload: { id: announcementId } }),
  );
}

export async function markAllAnnouncementsRead() {
  const userId = currentUser().userId;
  const accessFilter = buildAccessFilter(userId);
  const rows = await db.query.announcements.findMany({
    where: and(eq(announcements.publishStatus, 'published'), accessFilter),
    with: { reads: { where: eq(announcementReads.userId, userId), columns: { id: true } } },
    columns: { id: true },
  });
  const unreadIds = rows.filter((r) => r.reads.length === 0).map((r) => r.id);
  if (unreadIds.length === 0) return;
  await db
    .insert(announcementReads)
    .values(unreadIds.map((announcementId) => ({ announcementId, userId })))
    .onConflictDoNothing();
  scheduleAfterCommandOrImmediate(() => sendToUser(userId, { type: 'announcement:read-all', payload: {} }));
}

export async function getUnreadAnnouncementCount(): Promise<number> {
  const user = currentUser();
  const baseWhere = visibleAnnouncementsWhere(user);
  const joinCond = and(
    eq(announcementReads.announcementId, announcements.id),
    eq(announcementReads.userId, user.userId),
  );
  const [row] = await db
    .select({ count: count() })
    .from(announcements)
    .leftJoin(announcementReads, joinCond)
    .where(and(baseWhere, isNull(announcementReads.id)));
  return Number(row?.count ?? 0);
}

export async function getInbox(q: QueryOutputOf<typeof announcementContract.inbox>) {
  const user = currentUser();
  const { page, pageSize, isRead } = q;
  const baseWhere = visibleAnnouncementsWhere(user);
  const joinCond = and(
    eq(announcementReads.announcementId, announcements.id),
    eq(announcementReads.userId, user.userId),
  );
  let readFilter: ReturnType<typeof isNotNull | typeof isNull> | undefined;
  const readValue: unknown = isRead;
  if (readValue === true || readValue === 'true') readFilter = isNotNull(announcementReads.id);
  else if (readValue === false || readValue === 'false') readFilter = isNull(announcementReads.id);
  const where = readFilter ? and(baseWhere, readFilter) : baseWhere;
  return buildListResult({
    page,
    pageSize,
    count: () =>
      db
        .select({ total: count() })
        .from(announcements)
        .leftJoin(announcementReads, joinCond)
        .where(where)
        .then((r) => r[0].total),
    rows: () =>
      withPagination(
        db
          .select({ ...getTableColumns(announcements), isRead: isNotNull(announcementReads.id).mapWith(Boolean) })
          .from(announcements)
          .leftJoin(announcementReads, joinCond)
          .where(where)
          .orderBy(desc(announcements.publishTime))
          .$dynamic(),
        page,
        pageSize,
      ),
    map: ({ isRead, ...announcementRow }) => ({ ...mapAnnouncement(announcementRow), isRead }),
  });
}

export type AnnouncementListFilter = Omit<QueryOutputOf<typeof announcementContract.list>, 'page' | 'pageSize'>;
export function buildAnnouncementsWhere(q: AnnouncementListFilter) {
  return buildWhere(
    keywordCondition(q.title, [announcements.title]),
    q.type ? eq(announcements.type, q.type) : undefined,
    q.publishStatus ? eq(announcements.publishStatus, q.publishStatus) : undefined,
    ...dateRangeConditions(announcements.createdAt, q.startTime, q.endTime),
    tenantCondition(announcements, currentUser()),
  );
}

export async function listAnnouncements(q: QueryOutputOf<typeof announcementContract.list>) {
  const { page, pageSize } = q;
  const finalWhere = buildAnnouncementsWhere(q);
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(announcements, finalWhere),
    rows: async () => {
      const rows = await withPagination(
        db.select().from(announcements).where(finalWhere).orderBy(desc(announcements.createdAt)).$dynamic(),
        page,
        pageSize,
      );
      const announcementIds = rows.map((r) => r.id);
      const readCountRows =
        announcementIds.length > 0
          ? await db
              .select({ announcementId: announcementReads.announcementId, cnt: count() })
              .from(announcementReads)
              .where(inArray(announcementReads.announcementId, announcementIds))
              .groupBy(announcementReads.announcementId)
          : [];
      const readCountMap = new Map(readCountRows.map((r) => [r.announcementId, r.cnt]));
      return rows.map((r) => ({ row: r, readCount: readCountMap.get(r.id) ?? 0 }));
    },
    map: ({ row, readCount }) => ({ ...mapAnnouncement(row), readCount }),
  });
}

export async function batchDeleteAnnouncements(ids: number[]) {
  const user = currentUser();
  if (!Array.isArray(ids) || ids.length === 0) throw new HTTPException(400, { message: '请选择要删除的公告' });
  const validIds = ids.filter((id): id is number => typeof id === 'number' && Number.isInteger(id));
  if (validIds.length === 0) throw new HTTPException(400, { message: '公告ID格式无效' });
  const toDelete = await db
    .select({ id: announcements.id, targetType: announcements.targetType, tenantId: announcements.tenantId })
    .from(announcements)
    .where(and(inArray(announcements.id, validIds), tenantCondition(announcements, user)));
  const audiences = await Promise.all(
    toDelete.map((row) => resolveAnnouncementAudience(row.id, row.targetType, row.tenantId)),
  );
  await db.delete(announcements).where(and(inArray(announcements.id, validIds), tenantCondition(announcements, user)));
  toDelete.forEach((row, i) =>
    dispatchToAudience(audiences[i], { type: 'announcement:deleted', payload: { id: row.id } }, row.tenantId),
  );
  return validIds.length;
}

export async function getAnnouncementsBeforeAudit(ids: number[]) {
  const user = currentUser();
  const validIds = ids.filter((id): id is number => typeof id === 'number' && Number.isInteger(id));
  if (validIds.length === 0) return [];
  const rows = await db
    .select()
    .from(announcements)
    .where(and(inArray(announcements.id, validIds), tenantCondition(announcements, user)))
    .orderBy(desc(announcements.id));
  return rows.map(mapAnnouncement);
}

export async function getAnnouncementReadStats(id: number, q: QueryOutputOf<typeof announcementContract.readStats>) {
  const user = currentUser();
  const { page, pageSize, tab: rawTab } = q;
  const tab = rawTab === 'unread' ? 'unread' : 'read';
  const announcement = await requireFirstRow(
    db
      .select()
      .from(announcements)
      .where(and(eq(announcements.id, id), tenantCondition(announcements, user))),
    '公告不存在',
  );

  const joinCond = and(eq(announcementReads.announcementId, id), eq(announcementReads.userId, users.id));
  const tabFilter = tab === 'read' ? isNotNull(announcementReads.id) : isNull(announcementReads.id);

  let baseWhere: SQL | undefined;
  if (announcement.targetType === 'all') {
    const tc = tenantCondition(users, user);
    baseWhere = buildWhere(eq(users.status, 'enabled'), ...(tc ? [tc] : []));
  } else {
    const recipients = await db
      .select()
      .from(announcementRecipients)
      .where(eq(announcementRecipients.announcementId, id));
    const userIdSet = new Set<number>();
    recipients.filter((r) => r.recipientType === 'user').forEach((r) => userIdSet.add(r.recipientId));
    const roleIds = recipients.filter((r) => r.recipientType === 'role').map((r) => r.recipientId);
    const deptIds = recipients.filter((r) => r.recipientType === 'dept').map((r) => r.recipientId);
    const [roleUsers, deptUsers] = await Promise.all([
      roleIds.length > 0
        ? db.select({ userId: userRoles.userId }).from(userRoles).where(inArray(userRoles.roleId, roleIds))
        : Promise.resolve([]),
      deptIds.length > 0
        ? db.select({ id: users.id }).from(users).where(inArray(users.departmentId, deptIds))
        : Promise.resolve([]),
    ]);
    roleUsers.forEach((r) => userIdSet.add(r.userId));
    deptUsers.forEach((u) => userIdSet.add(u.id));
    if (userIdSet.size === 0) return { readCount: 0, totalCount: 0, ...emptyListResult(page, pageSize) };
    baseWhere = inArray(users.id, [...userIdSet]);
  }

  const [readCountRow, totalCount, totalRow, list] = await Promise.all([
    db
      .select({ cnt: count() })
      .from(users)
      .leftJoin(announcementReads, joinCond)
      .where(and(baseWhere, isNotNull(announcementReads.id))),
    db.$count(users, baseWhere),
    db.select({ cnt: count() }).from(users).leftJoin(announcementReads, joinCond).where(and(baseWhere, tabFilter)),
    withPagination(
      db
        .select({
          id: users.id,
          username: users.username,
          nickname: users.nickname,
          avatar: users.avatar,
          readAt: announcementReads.readAt,
        })
        .from(users)
        .leftJoin(announcementReads, joinCond)
        .where(and(baseWhere, tabFilter))
        .orderBy(users.id)
        .$dynamic(),
      page,
      pageSize,
    ),
  ]);

  return {
    readCount: readCountRow[0].cnt,
    totalCount,
    total: totalRow[0].cnt,
    list: list.map((u) => ({
      id: u.id,
      username: u.username,
      nickname: u.nickname,
      avatar: u.avatar,
      ...(tab === 'read' ? { readAt: formatNullableDateTime(u.readAt) ?? undefined } : {}),
    })),
    page,
    pageSize,
  };
}

export async function getAnnouncementDetail(id: number) {
  const user = currentUser();
  const row = await requireFirstRow(
    db
      .select()
      .from(announcements)
      .where(and(eq(announcements.id, id), tenantCondition(announcements, user))),
    '公告不存在',
  );

  // 并行查询收件人和附件
  const [recipientRows, attachments] = await Promise.all([
    db.select().from(announcementRecipients).where(eq(announcementRecipients.announcementId, id)),
    listAnnouncementAttachments(id),
  ]);

  const userIds = recipientRows.filter((r) => r.recipientType === 'user').map((r) => r.recipientId);
  const roleIds = recipientRows.filter((r) => r.recipientType === 'role').map((r) => r.recipientId);
  const deptIds = recipientRows.filter((r) => r.recipientType === 'dept').map((r) => r.recipientId);
  const [userRows, roleRows, deptRows] = await Promise.all([
    userIds.length
      ? db.select({ id: users.id, label: users.nickname }).from(users).where(inArray(users.id, userIds))
      : Promise.resolve([]),
    roleIds.length
      ? db.select({ id: roles.id, label: roles.name }).from(roles).where(inArray(roles.id, roleIds))
      : Promise.resolve([]),
    deptIds.length
      ? db
          .select({ id: departments.id, label: departments.name })
          .from(departments)
          .where(inArray(departments.id, deptIds))
      : Promise.resolve([]),
  ]);
  const labelMap = new Map([
    ...userRows.map((r) => [`user:${r.id}`, r.label ?? ''] as [string, string]),
    ...roleRows.map((r) => [`role:${r.id}`, r.label] as [string, string]),
    ...deptRows.map((r) => [`dept:${r.id}`, r.label] as [string, string]),
  ]);
  const recipients = recipientRows.map((r) => ({
    recipientType: r.recipientType as 'user' | 'role' | 'dept',
    recipientId: r.recipientId,
    recipientLabel: labelMap.get(`${r.recipientType}:${r.recipientId}`) ?? '',
  }));

  return { ...mapAnnouncement(row), recipients, attachments };
}

export interface CreateAnnouncementInput {
  title: string;
  content: string;
  type: string;
  publishStatus: 'draft' | 'published' | 'recalled' | 'scheduled';
  priority: string;
  targetType: 'all' | 'specific';
  recipients?: Array<{ recipientType: 'user' | 'role' | 'dept'; recipientId: number }>;
  publishTime?: string | null;
  fileIds?: string[];
}

export async function createAnnouncement(data: CreateAnnouncementInput) {
  const user = currentUser();
  const now = new Date();
  let publishTime: Date | null = null;
  if (data.publishTime) publishTime = parseDateTimeInput(data.publishTime);
  else if (data.publishStatus === 'published') publishTime = now;

  if (data.publishStatus === 'scheduled') {
    if (!publishTime) throw new HTTPException(400, { message: '定时发布时间不能为空' });
    if (publishTime <= now) throw new HTTPException(400, { message: '定时发布时间必须是未来时间' });
  }

  const row = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(announcements)
      .values({
        title: data.title,
        // 富文本在持久化边界统一白名单净化（与 CMS 正文同一规则），渲染端 DOMPurify 只是兜底
        content: sanitizeCmsHtml(data.content),
        type: data.type,
        publishStatus: data.publishStatus,
        priority: data.priority,
        targetType: data.targetType ?? 'all',
        publishTime,
        createById: user?.userId ?? null,
        createByName: user?.username ?? null,
        tenantId: getCreateTenantId(user),
      })
      .returning();
    const recipientList = data.targetType === 'specific' ? (data.recipients ?? []) : [];
    await saveRecipients(tx, inserted.id, recipientList);
    if (data.fileIds && data.fileIds.length > 0) {
      await saveAnnouncementAttachments(tx, inserted.id, data.fileIds);
    }
    return inserted;
  });

  const announcement = mapAnnouncement(row);
  if (row.publishStatus === 'published') await broadcastAnnouncement(announcement, row.id);
  return announcement;
}

export async function publishScheduledAnnouncements(): Promise<number> {
  const now = new Date();
  const pendingList = await db
    .select()
    .from(announcements)
    .where(and(eq(announcements.publishStatus, 'scheduled'), lte(announcements.publishTime, now)));
  if (pendingList.length === 0) return 0;
  for (const row of pendingList) {
    await db.update(announcements).set({ publishStatus: 'published' }).where(eq(announcements.id, row.id));
    const updated = mapAnnouncement({ ...row, publishStatus: 'published' });
    await broadcastAnnouncement(updated, row.id);
  }
  return pendingList.length;
}

export async function updateAnnouncement(id: number, data: Partial<CreateAnnouncementInput>) {
  const user = currentUser();
  const now = new Date();
  let publishTime: Date | null | undefined;
  if (data.publishTime !== undefined) {
    publishTime = data.publishTime ? parseDateTimeInput(data.publishTime) : null;
  } else if (data.publishStatus === 'published') {
    const existing = await db.select().from(announcements).where(eq(announcements.id, id));
    if (existing[0] && !existing[0].publishTime) publishTime = now;
  }

  if (data.publishStatus === 'scheduled') {
    const timeProvided = data.publishTime !== undefined;
    if (timeProvided) {
      if (!publishTime) throw new HTTPException(400, { message: '定时发布时间不能为空' });
      if (publishTime <= now) throw new HTTPException(400, { message: '定时发布时间必须是未来时间' });
    } else {
      // publishTime not provided in this update — check existing record
      const [existing] = await db
        .select({ publishTime: announcements.publishTime })
        .from(announcements)
        .where(eq(announcements.id, id))
        .limit(1);
      if (!existing?.publishTime) throw new HTTPException(400, { message: '定时发布时间不能为空' });
      if (existing.publishTime <= now) throw new HTTPException(400, { message: '定时发布时间必须是未来时间' });
    }
  }
  const updateData: Record<string, unknown> = { ...data };
  delete updateData.recipients;
  delete updateData.fileIds;
  if (typeof data.content === 'string') updateData.content = sanitizeCmsHtml(data.content);
  if (publishTime !== undefined) updateData.publishTime = publishTime;

  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(announcements)
      .set(updateData)
      .where(and(eq(announcements.id, id), tenantCondition(announcements, user)))
      .returning();
    if (!updated) return null;
    if (data.targetType !== undefined || data.recipients !== undefined) {
      const newTargetType = data.targetType ?? updated.targetType;
      const recipientList = newTargetType === 'specific' ? (data.recipients ?? []) : [];
      await saveRecipients(tx, id, recipientList);
    }
    if (data.fileIds !== undefined) {
      await saveAnnouncementAttachments(tx, id, data.fileIds);
    }
    return updated;
  });
  const updatedRow = requireRow(row, '公告不存在');
  const announcement = mapAnnouncement(updatedRow);
  if (data.publishStatus === 'published') {
    await broadcastAnnouncement(announcement, updatedRow.id);
  } else if (data.publishStatus !== 'scheduled') {
    const audience = await resolveAnnouncementAudience(updatedRow.id, announcement.targetType, announcement.tenantId);
    dispatchToAudience(audience, { type: 'announcement:updated', payload: announcement }, updatedRow.tenantId);
  }
  return announcement;
}

export async function deleteAnnouncement(id: number) {
  const user = currentUser();
  const existing = await requireFirstRow(
    db
      .select({ id: announcements.id, targetType: announcements.targetType, tenantId: announcements.tenantId })
      .from(announcements)
      .where(and(eq(announcements.id, id), tenantCondition(announcements, user)))
      .limit(1),
    '公告不存在',
  );
  const audience = await resolveAnnouncementAudience(existing.id, existing.targetType, existing.tenantId);
  const [row] = await db
    .delete(announcements)
    .where(and(eq(announcements.id, id), tenantCondition(announcements, user)))
    .returning();
  requireRow(row, '公告不存在');
  dispatchToAudience(audience, { type: 'announcement:deleted', payload: { id } }, existing.tenantId);
}

export async function getAnnouncementBeforeAudit(id: number) {
  const user = currentUser();
  const [row] = await db
    .select()
    .from(announcements)
    .where(and(eq(announcements.id, id), tenantCondition(announcements, user)))
    .limit(1);
  if (!row) return null;
  return mapAnnouncement(row);
}
