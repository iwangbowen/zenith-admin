import { HTTPException } from 'hono/http-exception';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { QueryOutputOf } from '@zenith/shared/core';
import { wikiDocContract } from '@zenith/shared/wiki';
import { db } from '../../db';
import {
  users,
  wikiDocReadReceipts,
  wikiDocSubscriptions,
  wikiDocs,
  wikiReviewRecords,
  wikiSpaceMembers,
  wikiDocVersions,
  type WikiDocRow,
} from '../../db/schema';
import { currentUser, currentUserId, isSuperAdmin } from '../../lib/context';
import { formatDateTime } from '../../lib/datetime';
import { requireRow } from '../../lib/db-assert';
import { buildListResult } from '../../lib/list-query';
import { tenantCondition } from '../../lib/tenant';
import { buildWhere, withPagination } from '../../lib/where-helpers';
import { wikiSpaceAccessCondition } from './access';
import { ensureWikiDocExists, getWikiDoc } from './docs.service';
import { getMySpaceRole, spaceRoleAtLeast } from './spaces.service';

/**
 * 文档可读断言（详情口径的轻量版）：空间可达 + 状态可见 + 非归档（超管除外），
 * 只查行与角色不装配详情，供版本/时间线等次级读口复用，避免重复全量详情查询。
 */
async function assertDocReadable(docId: number) {
  const row = await ensureWikiDocExists(docId);
  const role = await getMySpaceRole(row.spaceId);
  if (!role) throw new HTTPException(403, { message: '没有该知识空间的访问权限' });
  const isAuthor = row.createdBy === currentUserId();
  if (row.status !== 'published' && !spaceRoleAtLeast(role, 'editor') && !isAuthor) {
    throw new HTTPException(403, { message: '文档尚未发布' });
  }
  if (row.isArchived && !isSuperAdmin()) {
    throw new HTTPException(403, { message: '文档已归档，仅可在内容治理中查看' });
  }
  return { row, role, seeAll: isAuthor || isSuperAdmin() || spaceRoleAtLeast(role, 'editor') };
}

/**
 * 普通读者可见版本集合：审核通过/直发记录的版本 ∪ 当前已发布版本
 * （存量/种子已发布文档无审核记录时，当前版本必可见；中间草稿迭代仍不可见）。
 */
async function listReaderVisibleWikiVersions(row: WikiDocRow): Promise<Set<number>> {
  const rows = await db
    .select({ version: wikiReviewRecords.version })
    .from(wikiReviewRecords)
    .where(and(eq(wikiReviewRecords.docId, row.id), eq(wikiReviewRecords.action, 'approve')));
  const versions = new Set(rows.map((r) => r.version));
  if (row.status === 'published') versions.add(row.currentVersion);
  return versions;
}

/** 文档的审核时间线（提交/通过/驳回/撤回全记录） */
export async function listWikiDocReviewRecords(docId: number) {
  const { seeAll: privileged } = await assertDocReadable(docId);
  const rows = await db
    .select({
      id: wikiReviewRecords.id,
      docId: wikiReviewRecords.docId,
      version: wikiReviewRecords.version,
      action: wikiReviewRecords.action,
      actorId: wikiReviewRecords.actorId,
      actorName: users.nickname,
      reason: wikiReviewRecords.reason,
      createdAt: wikiReviewRecords.createdAt,
    })
    .from(wikiReviewRecords)
    .leftJoin(users, eq(wikiReviewRecords.actorId, users.id))
    .where(eq(wikiReviewRecords.docId, docId))
    .orderBy(desc(wikiReviewRecords.id));
  return rows.map((r) => ({
    ...r,
    actorId: r.actorId ?? null,
    actorName: r.actorName ?? null,
    // 驳回原因仅作者与 editor+ 可见
    reason: privileged ? (r.reason ?? null) : null,
    createdAt: formatDateTime(r.createdAt),
  }));
}

/** 我处理过的审核记录（通过/驳回），供审核中心「已处理」视图 */
export async function listMyProcessedReviews(q: QueryOutputOf<typeof wikiDocContract.processedReviews>) {
  const { page, pageSize } = q;
  // 与文档列表同口径：租户 + 空间访问 + 未删 + 未归档（被移出空间后标题不可再见）
  const where = buildWhere(
    eq(wikiReviewRecords.actorId, currentUserId()),
    inArray(wikiReviewRecords.action, ['approve', 'reject']),
    tenantCondition(wikiDocs, currentUser()),
    wikiSpaceAccessCondition(),
    isNull(wikiDocs.deletedAt),
    eq(wikiDocs.isArchived, false),
  );

  return buildListResult({
    page,
    pageSize,
    count: async () => {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(wikiReviewRecords)
        .innerJoin(wikiDocs, eq(wikiReviewRecords.docId, wikiDocs.id))
        .where(where);
      return row?.count ?? 0;
    },
    rows: () =>
      withPagination(
        db
          .select({
            id: wikiReviewRecords.id,
            docId: wikiReviewRecords.docId,
            docTitle: wikiDocs.title,
            version: wikiReviewRecords.version,
            action: wikiReviewRecords.action,
            reason: wikiReviewRecords.reason,
            createdAt: wikiReviewRecords.createdAt,
          })
          .from(wikiReviewRecords)
          .innerJoin(wikiDocs, eq(wikiReviewRecords.docId, wikiDocs.id))
          .where(where)
          .orderBy(desc(wikiReviewRecords.id))
          .$dynamic(),
        page,
        pageSize,
      ),
    map: (r) => ({ ...r, reason: r.reason ?? null, createdAt: formatDateTime(r.createdAt) }),
  });
}

// ─── 订阅与阅读确认 ───────────────────────────────────────────────────────────

export async function subscribeWikiDoc(docId: number, subscribe: boolean) {
  await getWikiDoc(docId); // 复用访问控制
  if (subscribe) {
    await db.insert(wikiDocSubscriptions).values({ docId, userId: currentUserId() }).onConflictDoNothing();
  } else {
    await db
      .delete(wikiDocSubscriptions)
      .where(and(eq(wikiDocSubscriptions.docId, docId), eq(wikiDocSubscriptions.userId, currentUserId())));
  }
}

/** 确认已读（仅 requireReadReceipt 且已发布的文档） */
export async function confirmWikiDocRead(docId: number) {
  const doc = await getWikiDoc(docId);
  if (!doc.requireReadReceipt || doc.status !== 'published') {
    throw new HTTPException(400, { message: '该文档不需要阅读确认' });
  }
  await db.insert(wikiDocReadReceipts).values({ docId, userId: currentUserId() }).onConflictDoNothing();
}

/** 阅读确认名单：已确认用户 + 未确认的空间成员（作者或空间管理员可见） */
export async function getWikiDocReadReceipts(docId: number) {
  const row = await ensureWikiDocExists(docId);
  if (row.isArchived && !isSuperAdmin()) throw new HTTPException(403, { message: '文档已归档，仅可在内容治理中查看' });
  const role = await getMySpaceRole(row.spaceId);
  const isAuthor = row.createdBy === currentUserId();
  if (!isAuthor && !spaceRoleAtLeast(role, 'admin')) {
    throw new HTTPException(403, { message: '只有文档作者或空间管理员可以查看已读名单' });
  }

  const [confirmedRows, memberRows] = await Promise.all([
    db
      .select({
        userId: wikiDocReadReceipts.userId,
        nickname: users.nickname,
        confirmedAt: wikiDocReadReceipts.createdAt,
      })
      .from(wikiDocReadReceipts)
      .innerJoin(users, eq(wikiDocReadReceipts.userId, users.id))
      .where(eq(wikiDocReadReceipts.docId, docId))
      .orderBy(desc(wikiDocReadReceipts.createdAt)),
    db
      .select({ userId: wikiSpaceMembers.userId, nickname: users.nickname })
      .from(wikiSpaceMembers)
      .innerJoin(users, eq(wikiSpaceMembers.userId, users.id))
      // 未确认名单只计启用成员，停用账号不计入应确认分母
      .where(buildWhere(eq(wikiSpaceMembers.spaceId, row.spaceId), eq(users.status, 'enabled'))),
  ]);

  const confirmedIds = new Set(confirmedRows.map((r) => r.userId));
  const memberIds = new Set(memberRows.map((m) => m.userId));
  // 口径统一：应确认范围为空间成员；成员之外的确认（公开空间中非成员也可确认）单独列出，
  // 不计入未确认分母，已确认覆盖率 = 成员确认 / 空间成员
  const memberConfirmed = confirmedRows.filter((r) => memberIds.has(r.userId));
  const outsideConfirmed = confirmedRows.filter((r) => !memberIds.has(r.userId));
  return {
    confirmed: memberConfirmed.map((r) => ({ ...r, confirmedAt: formatDateTime(r.confirmedAt) })),
    unconfirmed: memberRows.filter((m) => !confirmedIds.has(m.userId)),
    outsideConfirmed: outsideConfirmed.map((r) => ({ ...r, confirmedAt: formatDateTime(r.confirmedAt) })),
  };
}

// ─── 版本 ─────────────────────────────────────────────────────────────────────

export async function listWikiDocVersions(docId: number, q: QueryOutputOf<typeof wikiDocContract.versions>) {
  const { row, seeAll } = await assertDocReadable(docId);
  const { page, pageSize } = q;
  const approved = seeAll ? null : await listReaderVisibleWikiVersions(row);
  const where = buildWhere(
    eq(wikiDocVersions.docId, docId),
    approved ? inArray(wikiDocVersions.version, [...approved].length ? [...approved] : [-1]) : undefined,
  );

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(wikiDocVersions, where),
    rows: () =>
      withPagination(
        db
          .select({
            id: wikiDocVersions.id,
            docId: wikiDocVersions.docId,
            version: wikiDocVersions.version,
            title: wikiDocVersions.title,
            changeNote: wikiDocVersions.changeNote,
            authorId: wikiDocVersions.authorId,
            authorName: users.nickname,
            createdAt: wikiDocVersions.createdAt,
          })
          .from(wikiDocVersions)
          .leftJoin(users, eq(wikiDocVersions.authorId, users.id))
          .where(where)
          .orderBy(desc(wikiDocVersions.version))
          .$dynamic(),
        page,
        pageSize,
      ),
    map: (r) => ({
      id: r.id,
      docId: r.docId,
      version: r.version,
      title: r.title,
      changeNote: r.changeNote ?? null,
      authorId: r.authorId ?? null,
      authorName: r.authorName ?? null,
      createdAt: formatDateTime(r.createdAt),
    }),
  });
}

export async function getWikiDocVersion(docId: number, version: number) {
  const { row: docRow, seeAll } = await assertDocReadable(docId);
  if (!seeAll) {
    const approved = await listReaderVisibleWikiVersions(docRow);
    if (!approved.has(version)) throw new HTTPException(403, { message: '该版本尚未发布' });
  }
  const row = await db.query.wikiDocVersions.findFirst({
    where: and(eq(wikiDocVersions.docId, docId), eq(wikiDocVersions.version, version)),
    with: { author: { columns: { nickname: true } } },
  });
  const versionRow = requireRow(row, '版本不存在');
  return {
    id: versionRow.id,
    docId: versionRow.docId,
    version: versionRow.version,
    title: versionRow.title,
    content: versionRow.content,
    changeNote: versionRow.changeNote ?? null,
    authorId: versionRow.authorId ?? null,
    authorName: versionRow.author?.nickname ?? null,
    createdAt: formatDateTime(versionRow.createdAt),
  };
}
