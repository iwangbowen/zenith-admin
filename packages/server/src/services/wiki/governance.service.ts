import { HTTPException } from 'hono/http-exception';
import { requireTenantUser } from '../../lib/user-nicknames';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import type { QueryOutputOf } from '@zenith/shared/core';
import type { ImportWikiDocsInput, WikiGovernanceKind } from '@zenith/shared/wiki';
import { wikiGovernanceContract } from '@zenith/shared/wiki';
import { db } from '../../db';
import {
  businessFiles,
  users,
  wikiDocVersions,
  wikiDocs,
  wikiReviewRecords,
  wikiSearchLogs,
  wikiSpaces,
} from '../../db/schema';
import { currentUser, currentUserId } from '../../lib/context';
import { formatDateTime, parseDateRangeEnd, parseDateTimeInput } from '../../lib/datetime';
import { buildListResult } from '../../lib/list-query';
import logger from '../../lib/logger';
import { getSettings } from '../../lib/settings';
import { getCreateTenantId, tenantCondition } from '../../lib/tenant';
import { buildWhere, withPagination } from '../../lib/where-helpers';
import { notify } from '../messaging/notification-outbox.service';
import { filterRecipientsWithSpaceAccess } from './notifications.service';
import { reconcileWikiAiSync, removeWikiDocFromAiKb, syncPublishedWikiDocToAiKb } from './ai-sync.service';
import { wikiSpaceAccessCondition } from './access';
import { ensureSpaceRole } from './spaces.service';
import { nextWikiDocSort } from './doc-order';
import { localDate } from '../../lib/datetime-sql';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const STALE_DAYS = 180;
const DRAFT_BACKLOG_DAYS = 30;
const DEFAULT_REVIEW_BACKLOG_HOURS = 48;

// ─── 治理清单 ─────────────────────────────────────────────────────────────────

function governanceKindCondition(kind: WikiGovernanceKind, pendingRemindHours = DEFAULT_REVIEW_BACKLOG_HOURS) {
  const now = new Date();
  switch (kind) {
    case 'all':
      return eq(wikiDocs.isArchived, false);
    case 'expired':
      return buildWhere(eq(wikiDocs.isArchived, false), isNotNull(wikiDocs.expireAt), lte(wikiDocs.expireAt, now));
    case 'review-due':
      return buildWhere(
        eq(wikiDocs.isArchived, false),
        isNotNull(wikiDocs.nextReviewAt),
        lte(wikiDocs.nextReviewAt, now),
      );
    case 'stale':
      return buildWhere(
        eq(wikiDocs.isArchived, false),
        eq(wikiDocs.status, 'published'),
        lt(wikiDocs.updatedAt, new Date(now.getTime() - STALE_DAYS * DAY_MS)),
      );
    case 'no-owner':
      return buildWhere(eq(wikiDocs.isArchived, false), isNull(wikiDocs.ownerId));
    case 'draft-backlog':
      return buildWhere(
        eq(wikiDocs.isArchived, false),
        eq(wikiDocs.status, 'draft'),
        lt(wikiDocs.updatedAt, new Date(now.getTime() - DRAFT_BACKLOG_DAYS * DAY_MS)),
      );
    case 'review-backlog':
      return buildWhere(
        eq(wikiDocs.isArchived, false),
        eq(wikiDocs.status, 'pending'),
        lt(wikiDocs.updatedAt, new Date(now.getTime() - pendingRemindHours * HOUR_MS)),
      );
    case 'archived':
      return eq(wikiDocs.isArchived, true);
  }
}

function governanceScope() {
  return buildWhere(isNull(wikiDocs.deletedAt), tenantCondition(wikiDocs, currentUser()), wikiSpaceAccessCondition());
}

export async function listGovernanceDocs(q: QueryOutputOf<typeof wikiGovernanceContract.listDocs>) {
  const { page, pageSize, kind } = q;
  const pendingRemindHours =
    kind === 'review-backlog' ? (await getSettings('wiki')).pendingRemindHours : DEFAULT_REVIEW_BACKLOG_HOURS;
  const where = buildWhere(governanceScope(), governanceKindCondition(kind, pendingRemindHours));

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(wikiDocs, where),
    rows: () =>
      withPagination(
        db
          .select({
            doc: wikiDocs,
            spaceName: wikiSpaces.name,
            ownerName: users.nickname,
          })
          .from(wikiDocs)
          .innerJoin(wikiSpaces, eq(wikiDocs.spaceId, wikiSpaces.id))
          .leftJoin(users, eq(wikiDocs.ownerId, users.id))
          .where(where)
          .orderBy(wikiDocs.updatedAt)
          .$dynamic(),
        page,
        pageSize,
      ),
    map: (r) => ({
      id: r.doc.id,
      spaceId: r.doc.spaceId,
      spaceName: r.spaceName,
      title: r.doc.title,
      status: r.doc.status,
      ownerId: r.doc.ownerId ?? null,
      ownerName: r.ownerName ?? null,
      expireAt: r.doc.expireAt ? formatDateTime(r.doc.expireAt) : null,
      reviewCycleDays: r.doc.reviewCycleDays ?? null,
      nextReviewAt: r.doc.nextReviewAt ? formatDateTime(r.doc.nextReviewAt) : null,
      isArchived: r.doc.isArchived,
      updatedAt: formatDateTime(r.doc.updatedAt),
    }),
  });
}

/** 无结果搜索关键词（近 30 天，知识缺口） */
export async function listNoResultKeywords(limit = 20) {
  const since = new Date(Date.now() - 30 * DAY_MS);
  const rows = await db
    .select({
      keyword: wikiSearchLogs.keyword,
      searchCount: sql<number>`count(*)::int`,
      lastSearchedAt: sql<Date>`max(${wikiSearchLogs.createdAt})`.mapWith(wikiSearchLogs.createdAt),
    })
    .from(wikiSearchLogs)
    .where(
      buildWhere(
        eq(wikiSearchLogs.resultCount, 0),
        gte(wikiSearchLogs.createdAt, since),
        tenantCondition(wikiSearchLogs, currentUser()),
      ),
    )
    .groupBy(wikiSearchLogs.keyword)
    .orderBy(desc(sql`count(*)`))
    .limit(limit);
  return rows.map((r) => ({ ...r, lastSearchedAt: formatDateTime(r.lastSearchedAt) }));
}

// ─── 批量操作 ─────────────────────────────────────────────────────────────────

/** 治理批量操作的行级边界：只允许操作当前租户+可访问空间内的未删除文档 */
async function pickGovernedIds(ids: number[]): Promise<number[]> {
  const rows = await db
    .select({ id: wikiDocs.id })
    .from(wikiDocs)
    .where(buildWhere(inArray(wikiDocs.id, ids), governanceScope()));
  return rows.map((r) => r.id);
}

/**
 * 批量提醒（负责人优先，无负责人回退作者）：排除归档文档；收件人须当前可访问空间；
 * 同文档同收件人同日去重（手动与 tick 共用按天语义），返回当次实际通知的唯一收件人数。
 */
export async function remindGovernanceOwners(ids: number[]) {
  const governed = await pickGovernedIds(ids);
  if (governed.length === 0) return 0;
  const rows = await db
    .select({
      id: wikiDocs.id,
      title: wikiDocs.title,
      tenantId: wikiDocs.tenantId,
      spaceId: wikiDocs.spaceId,
      targetId: sql<number | null>`coalesce(${wikiDocs.ownerId}, ${wikiDocs.createdBy})`,
    })
    .from(wikiDocs)
    .where(buildWhere(inArray(wikiDocs.id, governed), eq(wikiDocs.isArchived, false)));

  const today = formatDateTime(new Date()).slice(0, 10);
  // 手动提醒按「文档+收件人+日」去重，tick 按「文档+日」去重：同日手动与 tick 可能各发一条（事件源不同，刻意独立）
  const notified = new Set<number>();
  for (const row of rows) {
    if (row.targetId === null) continue;
    const recipients = await filterRecipientsWithSpaceAccess(
      { id: row.id, title: row.title, tenantId: row.tenantId, createdBy: row.targetId, spaceId: row.spaceId },
      [row.targetId],
    );
    if (recipients.length === 0) continue;
    const outboxId = await notify('wiki.governance.maintenance_due', {
      recipients: [{ type: 'user', id: row.targetId }],
      vars: { docId: row.id, docTitle: row.title },
      tenantId: row.tenantId ?? null,
      dedupeKey: `wiki-governance-manual:${row.id}:${row.targetId}:${today}`,
      link: `/wiki/docs/${row.id}`,
    });
    if (outboxId !== null) notified.add(row.targetId);
  }
  return notified.size;
}

export async function archiveGovernanceDocs(ids: number[], archived: boolean) {
  const governed = await pickGovernedIds(ids);
  if (governed.length === 0) return 0;
  const updated = await db
    .update(wikiDocs)
    .set({ isArchived: archived })
    .where(inArray(wikiDocs.id, governed))
    .returning({ id: wikiDocs.id });
  // AI 副本随归档状态收敛：归档下架、取消归档后按准入回同步
  for (const row of updated) {
    if (archived) await removeWikiDocFromAiKb(row.id);
    else await syncPublishedWikiDocToAiKb(row.id);
  }
  return updated.length;
}

export async function setGovernanceOwner(ids: number[], ownerId: number | null) {
  // ownerId=null 清空负责人；非空须启用且同租户
  if (ownerId !== null) await requireTenantUser(ownerId, '指定的负责人不存在', { enabledOnly: true });
  const governed = await pickGovernedIds(ids);
  if (governed.length === 0) return 0;
  const updated = await db
    .update(wikiDocs)
    .set({ ownerId })
    .where(inArray(wikiDocs.id, governed))
    .returning({ id: wikiDocs.id });
  return updated.length;
}

export async function setGovernanceReview(ids: number[], reviewCycleDays: number | null, expireAt?: string | null) {
  const governed = await pickGovernedIds(ids);
  if (governed.length === 0) return 0;
  const nextReviewAt = reviewCycleDays === null ? null : new Date(Date.now() + reviewCycleDays * DAY_MS);
  // 有效期解析：纯日期取当日终点、完整时间走单点解析；非法字符串明确 400（不再静默清空）
  let parsedExpireAt: Date | null | undefined;
  if (expireAt !== undefined) {
    if (expireAt === null) parsedExpireAt = null;
    else {
      const value = expireAt.trim();
      const shape = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(value);
      if (!shape) throw new HTTPException(400, { message: '有效期格式不正确' });
      parsedExpireAt = shape[4] === undefined ? parseDateRangeEnd(value) : parseDateTimeInput(value);
      // 非法日历日期（如 02-31）会被宽容解析顺延，回格式化比对日期部不一致即拒绝
      if (parsedExpireAt === null || formatDateTime(parsedExpireAt).slice(0, 10) !== value.slice(0, 10)) {
        throw new HTTPException(400, { message: '有效期格式不正确' });
      }
    }
  }
  const updated = await db
    .update(wikiDocs)
    .set({
      reviewCycleDays,
      nextReviewAt,
      ...(parsedExpireAt !== undefined ? { expireAt: parsedExpireAt } : {}),
    })
    .where(inArray(wikiDocs.id, governed))
    .returning({ id: wikiDocs.id });
  return updated.length;
}

// ─── Markdown 导入 ────────────────────────────────────────────────────────────

const IMPORT_ALLOWED_EXTENSIONS = /\.(md|markdown|txt|html?)$/i;
const IMPORT_TOTAL_MAX_CHARS = 2_000_000;

/** 批量导入 Markdown 文件为草稿（标题取首个 # 标题，否则取文件名） */
export async function importWikiDocs(data: ImportWikiDocsInput) {
  // 服务端扩展名白名单 + 总量上限（前端预检之外仍须服务端兜底，防直调接口导入任意文件）
  for (const file of data.files) {
    if (!IMPORT_ALLOWED_EXTENSIONS.test(file.name)) {
      throw new HTTPException(400, { message: `不支持的文件类型：${file.name}（仅支持 .md/.markdown/.txt/.html）` });
    }
    if (file.content.includes('\u0000')) {
      throw new HTTPException(400, { message: `文件内容不是文本：${file.name}` });
    }
  }
  const totalChars = data.files.reduce((sum, f) => sum + f.content.length, 0);
  if (totalChars > IMPORT_TOTAL_MAX_CHARS) {
    throw new HTTPException(400, { message: '导入内容总大小超过上限，请分批导入' });
  }
  await ensureSpaceRole(data.spaceId, 'editor');
  if (data.parentId) {
    const [parent] = await db
      .select({ id: wikiDocs.id, spaceId: wikiDocs.spaceId })
      .from(wikiDocs)
      .where(buildWhere(eq(wikiDocs.id, data.parentId), isNull(wikiDocs.deletedAt)));
    if (!parent || parent.spaceId !== data.spaceId) {
      throw new HTTPException(400, { message: '父文档不存在或不在同一空间' });
    }
  }

  const created: number[] = [];
  await db.transaction(async (tx) => {
    // 导入的草稿依次追加到目标层级末尾
    const baseSort = await nextWikiDocSort(tx, data.spaceId, data.parentId);
    for (const [fileIndex, file] of data.files.entries()) {
      const headingMatch = /^#\s+(.+)$/m.exec(file.content);
      const title = (headingMatch?.[1] ?? file.name.replace(/\.(md|markdown|txt|html?)$/i, '')).trim().slice(0, 200);
      const [doc] = await tx
        .insert(wikiDocs)
        .values({
          spaceId: data.spaceId,
          parentId: data.parentId ?? null,
          title: title || file.name.slice(0, 200),
          content: file.content,
          sort: baseSort + fileIndex,
          ownerId: currentUserId(),
          tenantId: getCreateTenantId(currentUser()),
        })
        .returning({ id: wikiDocs.id, title: wikiDocs.title, content: wikiDocs.content });
      await tx.insert(wikiDocVersions).values({
        docId: doc.id,
        version: 1,
        title: doc.title,
        content: doc.content,
        changeNote: '批量导入',
        authorId: currentUserId(),
      });
      created.push(doc.id);
    }
  });
  return { importedCount: created.length, docIds: created };
}

// ─── 运营统计（知识统计页扩展）────────────────────────────────────────────────

export async function getWikiOpsStats() {
  const since30d = new Date(Date.now() - 30 * DAY_MS);
  const scope = governanceScope();
  // 趋势/分布/审核计数与目录一致排除归档；归档计数单独走含归档口径
  const scopeNotArchived = buildWhere(scope, eq(wikiDocs.isArchived, false));
  const tenantLogs = tenantCondition(wikiSearchLogs, currentUser());
  const { pendingRemindHours } = await getSettings('wiki');

  const [
    trendRows,
    spaceRows,
    searchCount30d,
    noResultCount30d,
    reviewCounts,
    pendingBacklog,
    expiredCount,
    reviewDueCount,
    noOwnerCount,
    archivedCount,
  ] = await Promise.all([
    db
      .select({
        date: localDate(wikiDocs.createdAt),
        count: sql<number>`count(*)::int`,
      })
      .from(wikiDocs)
      .where(buildWhere(gte(wikiDocs.createdAt, since30d), scopeNotArchived))
      .groupBy(localDate(wikiDocs.createdAt))
      .orderBy(localDate(wikiDocs.createdAt)),
    db
      .select({
        spaceName: wikiSpaces.name,
        count: sql<number>`count(*)::int`,
      })
      .from(wikiDocs)
      .innerJoin(wikiSpaces, eq(wikiDocs.spaceId, wikiSpaces.id))
      .where(scopeNotArchived)
      .groupBy(wikiDocs.spaceId, wikiSpaces.name)
      .orderBy(desc(sql`count(*)`)),
    db.$count(wikiSearchLogs, buildWhere(gte(wikiSearchLogs.createdAt, since30d), tenantLogs)),
    db.$count(
      wikiSearchLogs,
      buildWhere(gte(wikiSearchLogs.createdAt, since30d), eq(wikiSearchLogs.resultCount, 0), tenantLogs),
    ),
    db
      .select({
        approved: sql<number>`count(*) filter (where ${wikiReviewRecords.action} = 'approve')::int`,
        rejected: sql<number>`count(*) filter (where ${wikiReviewRecords.action} = 'reject')::int`,
      })
      .from(wikiReviewRecords)
      .innerJoin(wikiDocs, eq(wikiReviewRecords.docId, wikiDocs.id))
      .where(buildWhere(gte(wikiReviewRecords.createdAt, since30d), scopeNotArchived))
      .then((rows) => rows[0] ?? { approved: 0, rejected: 0 }),
    db.$count(wikiDocs, buildWhere(scope, governanceKindCondition('review-backlog', pendingRemindHours))),
    db.$count(wikiDocs, buildWhere(scope, governanceKindCondition('expired'))),
    db.$count(wikiDocs, buildWhere(scope, governanceKindCondition('review-due'))),
    db.$count(wikiDocs, buildWhere(scope, governanceKindCondition('no-owner'))),
    db.$count(wikiDocs, buildWhere(scope, governanceKindCondition('archived'))),
  ]);

  return {
    createdTrend: trendRows,
    spaceDistribution: spaceRows,
    searchCount30d,
    noResultCount30d,
    approvedCount30d: reviewCounts.approved,
    rejectedCount30d: reviewCounts.rejected,
    pendingBacklog,
    expiredCount,
    reviewDueCount,
    noOwnerCount,
    archivedCount,
  };
}

// ─── 定时任务（system-tasks.registry 注册）───────────────────────────────────

/**
 * 每日治理扫描：
 * 1) 过期 / 到期复审文档提醒负责人（dedupeKey 按天去重）
 * 2) 回收站超期彻底清理（wiki.recycleRetentionDays，0 = 不清理）
 */
export async function runWikiGovernanceTick(): Promise<string> {
  const now = new Date();
  const today = formatDateTime(now).slice(0, 10);

  // 1) 到期提醒（全租户扫描，通知按文档租户投递）
  const dueDocs = await db
    .select({
      id: wikiDocs.id,
      title: wikiDocs.title,
      tenantId: wikiDocs.tenantId,
      targetId: sql<number | null>`coalesce(${wikiDocs.ownerId}, ${wikiDocs.createdBy})`,
      expired: sql<boolean>`(${wikiDocs.expireAt} is not null and ${wikiDocs.expireAt} <= now())`,
    })
    .from(wikiDocs)
    .where(
      buildWhere(
        isNull(wikiDocs.deletedAt),
        eq(wikiDocs.isArchived, false),
        sql`((${wikiDocs.expireAt} is not null and ${wikiDocs.expireAt} <= now())
        or (${wikiDocs.nextReviewAt} is not null and ${wikiDocs.nextReviewAt} <= now()))`,
      ),
    );

  const remindedRecipients = new Set<number>();
  for (const doc of dueDocs) {
    if (doc.targetId === null) continue;
    // 幂等键命中时返回 null，不计入提醒数——同一天重复跑 cron 不应该把计数刷高
    const outboxId = await notify('wiki.governance.review_due', {
      recipients: [{ type: 'user', id: doc.targetId }],
      vars: {
        docId: doc.id,
        docTitle: doc.title,
        stateText: doc.expired ? '已过有效期' : '复审时间已到',
      },
      tenantId: doc.tenantId ?? null,
      dedupeKey: `wiki-governance:${doc.id}:${today}`,
      link: `/wiki/docs/${doc.id}`,
    });
    if (outboxId !== null) remindedRecipients.add(doc.targetId);
  }
  const reminded = remindedRecipients.size;

  // 2) 回收站超期清理（平台级设置）
  let purged = 0;
  try {
    const { recycleRetentionDays: retentionDays } = await getSettings('wiki');
    if (retentionDays > 0) {
      const threshold = new Date(Date.now() - retentionDays * DAY_MS);
      const expired = await db
        .select({ id: wikiDocs.id })
        .from(wikiDocs)
        .where(and(isNotNull(wikiDocs.deletedAt), lt(wikiDocs.deletedAt, threshold)));
      if (expired.length > 0) {
        const ids = expired.map((r) => r.id);
        // 彻底清理前先下架 AI 副本（与手动 purge 同口径）
        for (const id of ids) await removeWikiDocFromAiKb(id);
        await db.transaction(async (tx) => {
          await tx
            .delete(businessFiles)
            .where(and(eq(businessFiles.businessType, 'wiki_doc'), inArray(businessFiles.businessId, ids)));
          await tx.delete(wikiDocs).where(inArray(wikiDocs.id, ids));
        });
        purged = ids.length;
      }
    }
  } catch (err) {
    logger.warn('[wiki] 回收站超期清理失败', err);
  }

  // 3) AI 同步对账（开关/KB 变更、归档、过期等事件外兜底收敛）
  let aiSummary = 'AI同步跳过';
  try {
    aiSummary = await reconcileWikiAiSync();
  } catch (err) {
    logger.warn('[wiki] AI 同步对账失败', err);
  }

  return `提醒 ${reminded} 人，清理回收站 ${purged} 篇，AI同步：${aiSummary}`;
}
