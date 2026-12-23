import { HTTPException } from 'hono/http-exception';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { QueryOutputOf } from '@zenith/shared/core';
import type { CreateWikiCommentInput, WikiCommentStatus } from '@zenith/shared/wiki';
import { wikiCommentContract, wikiCommentFieldsSchema } from '@zenith/shared/wiki';
import { pickEntity } from '../../lib/entity-map';
import { db } from '../../db';
import {
  roles,
  userRoles,
  users,
  wikiComments,
  wikiDocs,
  wikiSpaceMembers,
  wikiSpaces,
  type WikiCommentRow,
} from '../../db/schema';
import { currentUser, currentUserId } from '../../lib/context';
import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { buildListResult } from '../../lib/list-query';
import { getSettings } from '../../lib/settings';
import { tenantCondition } from '../../lib/tenant';
import { buildWhere, dateRangeConditions, keywordCondition, withPagination } from '../../lib/where-helpers';
import { wikiDocStatusVisibilityCondition, wikiSpaceAccessCondition } from './access';
import { getWikiDoc } from './docs.service';
import { notifyWikiDocCommented, notifyWikiMentioned } from './notifications.service';
import { getMySpaceRole, spaceRoleAtLeast } from './spaces.service';

interface CommentExtras {
  authorName?: string | null;
  docTitle?: string;
}

export function mapWikiComment(row: WikiCommentRow, extras: CommentExtras = {}) {
  return pickEntity(wikiCommentFieldsSchema, row, {
    mentionedUserIds: row.mentionedUserIds ?? [],
    authorName: extras.authorName ?? null,
    docTitle: extras.docTitle,
  });
}

// ─── 文档下的评论（用户端）────────────────────────────────────────────────────

/** 文档评论树：顶层评论 + 二级回复，只展示 visible */
export async function listWikiDocComments(docId: number) {
  await getWikiDoc(docId); // 复用文档访问控制
  const rows = await db
    .select({
      comment: wikiComments,
      authorName: users.nickname,
    })
    .from(wikiComments)
    .leftJoin(users, eq(wikiComments.authorId, users.id))
    .where(and(eq(wikiComments.docId, docId), eq(wikiComments.status, 'visible')))
    .orderBy(desc(wikiComments.id));

  const mapped = rows.map((r) => ({
    ...mapWikiComment(r.comment, { authorName: r.authorName }),
    replies: [] as ReturnType<typeof mapWikiComment>[],
  }));
  const byId = new Map(mapped.map((c) => [c.id, c]));
  const roots: typeof mapped = [];
  for (const c of mapped) {
    const parent = c.parentId !== null ? byId.get(c.parentId) : undefined;
    if (parent) parent.replies.push(c);
    else roots.push(c);
  }
  // 回复按时间正序更符合阅读习惯
  for (const r of roots) r.replies.reverse();
  return roots;
}

export async function createWikiComment(data: CreateWikiCommentInput) {
  const { commentsEnabled } = await getSettings('wiki');
  if (!commentsEnabled) throw new HTTPException(400, { message: '评论功能已关闭' });
  const doc = await getWikiDoc(data.docId);
  if (doc.status !== 'published') throw new HTTPException(400, { message: '只能评论已发布的文档' });
  if (data.parentId) {
    const [parent] = await db
      .select({ id: wikiComments.id, docId: wikiComments.docId })
      .from(wikiComments)
      .where(eq(wikiComments.id, data.parentId))
      .limit(1);
    if (!parent || parent.docId !== data.docId) {
      throw new HTTPException(400, { message: '回复的评论不存在' });
    }
  }
  // @提及校验：去重后逐人校验存在/启用/同租户/空间可达，无权者整单拒绝（防借通知外泄私有文档标题）
  const mentionedUserIds = [...new Set(data.mentionedUserIds)];
  if (mentionedUserIds.length > 0) {
    const [docRow] = await db
      .select({ tenantId: wikiDocs.tenantId, spaceId: wikiDocs.spaceId })
      .from(wikiDocs)
      .where(eq(wikiDocs.id, data.docId))
      .limit(1);
    const [space] = await db
      .select({ visibility: wikiSpaces.visibility, status: wikiSpaces.status })
      .from(wikiSpaces)
      .where(eq(wikiSpaces.id, docRow?.spaceId ?? -1))
      .limit(1);
    const [userRows, memberRows] = await Promise.all([
      db
        .select({ id: users.id, status: users.status, tenantId: users.tenantId })
        .from(users)
        .where(inArray(users.id, mentionedUserIds)),
      db
        .select({ userId: wikiSpaceMembers.userId })
        .from(wikiSpaceMembers)
        .where(
          buildWhere(
            eq(wikiSpaceMembers.spaceId, docRow?.spaceId ?? -1),
            inArray(wikiSpaceMembers.userId, mentionedUserIds),
          ),
        ),
    ]);
    const memberIds = new Set(memberRows.map((m) => m.userId));
    const userMap = new Map(userRows.map((u) => [u.id, u]));
    // 平台超管可被任意租户文档 @（其可见范围不受租户/空间限制）
    const superRows = await db
      .select({ userId: userRoles.userId })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .where(buildWhere(inArray(userRoles.userId, mentionedUserIds), eq(roles.code, 'super_admin')));
    const superIds = new Set(superRows.map((r) => r.userId));
    const spaceAccessible = space?.visibility === 'public' && space.status === 'enabled';
    for (const uid of mentionedUserIds) {
      if (superIds.has(uid)) continue;
      const target = userMap.get(uid);
      if (
        !target ||
        target.status !== 'enabled' ||
        (target.tenantId ?? null) !== (docRow?.tenantId ?? null) ||
        (!spaceAccessible && !memberIds.has(uid))
      ) {
        throw new HTTPException(400, { message: '被 @ 的用户不存在、已停用或无权访问该空间' });
      }
    }
  }
  const [row] = await db
    .insert(wikiComments)
    .values({
      docId: data.docId,
      parentId: data.parentId ?? null,
      content: data.content,
      mentionedUserIds,
      isQuestion: data.isQuestion,
      authorId: currentUserId(),
    })
    .returning();
  // 通知：作者与订阅者收到新评论；被 @ 的人单独通知
  await notifyWikiDocCommented(data.docId, data.content);
  await notifyWikiMentioned(data.docId, mentionedUserIds);
  return mapWikiComment(row, { authorName: null });
}

/** 标记问题评论为已解决：评论作者、文档作者或空间管理员可操作 */
export async function resolveWikiComment(id: number) {
  const row = await ensureWikiCommentExists(id);
  if (!row.isQuestion) throw new HTTPException(400, { message: '只有标记为问题的评论可以解决' });
  if (row.resolvedAt) throw new HTTPException(400, { message: '该问题已解决' });
  const doc = await db.query.wikiDocs.findFirst({
    where: eq(wikiDocs.id, row.docId),
    columns: { spaceId: true, createdBy: true },
  });
  const me = currentUserId();
  const allowed =
    row.authorId === me ||
    doc?.createdBy === me ||
    spaceRoleAtLeast(doc ? await getMySpaceRole(doc.spaceId) : null, 'admin');
  if (!allowed) throw new HTTPException(403, { message: '只有提问人、文档作者或空间管理员可以标记解决' });
  const [updated] = await db
    .update(wikiComments)
    .set({ resolvedAt: new Date() })
    .where(eq(wikiComments.id, id))
    .returning();
  return mapWikiComment(updated);
}

/** 删除自己的评论；空间管理员可删任意评论（管理端走 removeWikiComment） */
export async function deleteMyWikiComment(id: number) {
  const row = await ensureWikiCommentExists(id);
  if (row.authorId !== currentUserId()) {
    const doc = await db.query.wikiDocs.findFirst({ where: eq(wikiDocs.id, row.docId), columns: { spaceId: true } });
    const role = doc ? await getMySpaceRole(doc.spaceId) : null;
    if (!spaceRoleAtLeast(role, 'admin')) {
      throw new HTTPException(403, { message: '只能删除自己的评论' });
    }
  }
  await db.delete(wikiComments).where(eq(wikiComments.id, id));
}

// ─── 管理端 ───────────────────────────────────────────────────────────────────

export async function listWikiComments(q: QueryOutputOf<typeof wikiCommentContract.list>) {
  const { page, pageSize } = q;
  const where = buildWhere(
    keywordCondition(q.keyword, [wikiComments.content]),
    q.status ? eq(wikiComments.status, q.status) : undefined,
    q.docId !== undefined ? eq(wikiComments.docId, q.docId) : undefined,
    ...dateRangeConditions(wikiComments.createdAt, q.startTime, q.endTime),
    // 评论跟随文档的租户边界与空间访问边界：非成员不可枚举私有空间评论（含标题）；归档文档评论不进管理列表
    isNull(wikiDocs.deletedAt),
    eq(wikiDocs.isArchived, false),
    tenantCondition(wikiDocs, currentUser()),
    wikiSpaceAccessCondition(),
    wikiDocStatusVisibilityCondition(),
  );

  const listQuery = db
    .select({
      comment: wikiComments,
      authorName: users.nickname,
      docTitle: wikiDocs.title,
    })
    .from(wikiComments)
    .innerJoin(wikiDocs, eq(wikiComments.docId, wikiDocs.id))
    .leftJoin(users, eq(wikiComments.authorId, users.id))
    .where(where)
    .orderBy(desc(wikiComments.id));

  const countQuery = db
    .select({ count: sql<number>`count(*)::int` })
    .from(wikiComments)
    .innerJoin(wikiDocs, eq(wikiComments.docId, wikiDocs.id))
    .where(where);

  return buildListResult({
    page,
    pageSize,
    count: () => countQuery.then((r) => r[0]?.count ?? 0),
    rows: () => withPagination(listQuery.$dynamic(), page, pageSize),
    map: (r) => mapWikiComment(r.comment, { authorName: r.authorName, docTitle: r.docTitle }),
  });
}

export async function ensureWikiCommentExists(id: number) {
  return requireFirstRow(db.select().from(wikiComments).where(eq(wikiComments.id, id)).limit(1), '评论不存在');
}

/**
 * 评论管理写前门槛（空间级审核）：先按文档租户定位评论与所属空间，
 * 当前用户须为空间管理员及以上（超管经 getMySpaceRole 为 owner），跨租户/跨空间一律拒绝。
 */
async function assertCanManageComment(id: number) {
  const [found] = await db
    .select({ comment: wikiComments, spaceId: wikiDocs.spaceId })
    .from(wikiComments)
    .innerJoin(wikiDocs, eq(wikiComments.docId, wikiDocs.id))
    // 与管理列表同口径：已删文档的评论不可再按 id 审核/删除
    .where(buildWhere(eq(wikiComments.id, id), tenantCondition(wikiDocs, currentUser()), isNull(wikiDocs.deletedAt)))
    .limit(1);
  const row = requireRow(found, '评论不存在');
  if (!spaceRoleAtLeast(await getMySpaceRole(row.spaceId), 'admin')) {
    throw new HTTPException(403, { message: '只有空间管理员可以审核评论' });
  }
  return row.comment;
}

export async function updateWikiCommentStatus(id: number, status: WikiCommentStatus) {
  const row = await assertCanManageComment(id);
  await db.update(wikiComments).set({ status }).where(eq(wikiComments.id, id));
  return mapWikiComment({ ...row, status });
}

export async function removeWikiComment(id: number) {
  await assertCanManageComment(id);
  await db.delete(wikiComments).where(eq(wikiComments.id, id));
}
