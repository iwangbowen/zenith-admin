import { listOrderBy } from '../../lib/list-order';
import { HTTPException } from 'hono/http-exception';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { QueryOutputOf } from '@zenith/shared/core';
import type {
  CreateWikiDocInput,
  MoveWikiDocInput,
  ReviewWikiDocInput,
  UpdateWikiDocInput,
  WikiDocTreeNode,
} from '@zenith/shared/wiki';
import { WIKI_DOC_CONTENT_MAX_CHARS, wikiDocContract, wikiDocSchema } from '@zenith/shared/wiki';
import { pickEntity } from '../../lib/entity-map';
import { db } from '../../db';
import type { DbExecutor } from '../../db/types';
import {
  businessFiles,
  users,
  wikiComments,
  wikiDocFavorites,
  wikiDocReadReceipts,
  wikiDocSubscriptions,
  wikiDocTags,
  wikiDocVersions,
  wikiDocViews,
  wikiDocs,
  wikiReviewRecords,
  wikiSearchLogs,
  wikiSpaceMembers,
  wikiSpaces,
  wikiTags,
  type WikiDocRow,
} from '../../db/schema';
import { currentUser, currentUserId, isSuperAdmin, setAuditBefore } from '../../lib/context';
import { formatDateTime } from '../../lib/datetime';
import { requireRow } from '../../lib/db-assert';
import { buildListResult } from '../../lib/list-query';
import { getSettings } from '../../lib/settings';
import { getCreateTenantId, tenantCondition } from '../../lib/tenant';
import { buildWhere, keywordCondition, nullableEq, withPagination } from '../../lib/where-helpers';
import { listBusinessFiles, saveBusinessFiles } from '../files/business-files.service';
import { wikiDeletedDocVisibilityCondition, wikiDocStatusVisibilityCondition, wikiInheritedTenantCondition, wikiSpaceAccessCondition } from './access';
import { notifyWikiDocPublished, notifyWikiDocReviewed } from './notifications.service';
import { removeWikiDocFromAiKb, syncPublishedWikiDocToAiKb } from './ai-sync.service';
import { ensureSpaceRole, getMySpaceRole, spaceRoleAtLeast } from './spaces.service';
import { nextWikiDocSort } from './doc-order';
import { buildTree } from '@zenith/shared/core';
import { resolveUserNames } from '../../lib/user-nicknames';
import { wikiDocListColumns, type WikiDocListRow } from './wiki-doc-columns';

// ─── 数据映射 ─────────────────────────────────────────────────────────────────

/** 文档行投影：实体去掉关联 / 视角字段（标签、作者名、收藏与阅读状态等由各查询按需拼装） */
const wikiDocRowSchema = wikiDocSchema.omit({
  spaceName: true, content: true, ownerName: true, tags: true, tagIds: true, authorName: true, attachments: true,
  snippet: true, favorited: true, favoriteCount: true, commentCount: true, commentsEnabled: true, subscribed: true,
  readConfirmed: true, readReceiptCount: true,
});

export function mapWikiDoc(row: WikiDocListRow) {
  return pickEntity(wikiDocRowSchema, row);
}

type WikiDocListQuery = QueryOutputOf<typeof wikiDocContract.list> & {
  /** true = 只查回收站；默认只查未删除 */
  deleted?: boolean;
  /** true = 只查已归档；默认排除已归档 */
  archived?: boolean;
};

interface WikiDocWhereInput extends Omit<WikiDocListQuery, 'page' | 'pageSize'> {
  id?: number;
}

function buildWikiDocWhere(q: WikiDocWhereInput) {
  return buildWhere(
    q.id !== undefined ? eq(wikiDocs.id, q.id) : undefined,
    keywordCondition(q.keyword, [wikiDocs.title, wikiDocs.summary, wikiDocs.content]),
    q.spaceId !== undefined ? eq(wikiDocs.spaceId, q.spaceId) : undefined,
    q.status ? eq(wikiDocs.status, q.status) : undefined,
    q.deleted ? isNotNull(wikiDocs.deletedAt) : isNull(wikiDocs.deletedAt),
    q.mine ? eq(wikiDocs.createdBy, currentUserId()) : undefined,
    q.submitted
      ? inArray(
        wikiDocs.id,
        db.select({ id: wikiReviewRecords.docId }).from(wikiReviewRecords).where(buildWhere(
          eq(wikiReviewRecords.actorId, currentUserId()),
          eq(wikiReviewRecords.action, 'submit'),
        )),
      )
      : undefined,
    // 归档文档默认从所有读取口隐藏，仅治理页显式查询
    q.id === undefined ? eq(wikiDocs.isArchived, q.archived ?? false) : undefined,
    tenantCondition(wikiDocs, currentUser()),
    // 统一访问边界：私有空间元数据不得被非成员枚举；未发布内容仅作者 / editor+ 可见
    wikiSpaceAccessCondition(),
    q.deleted ? wikiDeletedDocVisibilityCondition() : wikiDocStatusVisibilityCondition(),
  );
}

async function attachDocExtras(rows: WikiDocListRow[], opts: { spaceName?: boolean } = {}) {
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return [];

  const [tagRows, authorMap, spaceRows] = await Promise.all([
    db.select({ docId: wikiDocTags.docId, id: wikiTags.id, name: wikiTags.name, color: wikiTags.color })
      .from(wikiDocTags)
      .innerJoin(wikiTags, eq(wikiDocTags.tagId, wikiTags.id))
      .where(inArray(wikiDocTags.docId, ids)),
    resolveUserNames(rows.flatMap((r) => [r.createdBy, r.ownerId])),
    opts.spaceName
      ? db.select({ id: wikiSpaces.id, name: wikiSpaces.name })
        .from(wikiSpaces)
        .where(inArray(wikiSpaces.id, [...new Set(rows.map((r) => r.spaceId))]))
      : Promise.resolve([]),
  ]);

  const tagMap = new Map<number, { id: number; name: string; color: string | null }[]>();
  for (const t of tagRows) {
    const list = tagMap.get(t.docId) ?? [];
    list.push({ id: t.id, name: t.name, color: t.color ?? null });
    tagMap.set(t.docId, list);
  }
  const spaceMap = new Map(spaceRows.map((s) => [s.id, s.name]));

  return rows.map((r) => ({
    ...mapWikiDoc(r),
    tags: tagMap.get(r.id) ?? [],
    tagIds: (tagMap.get(r.id) ?? []).map((t) => t.id),
    authorName: (r.createdBy !== null ? authorMap.get(r.createdBy) : null) ?? null,
    ownerName: (r.ownerId !== null ? authorMap.get(r.ownerId) : null) ?? null,
    ...(opts.spaceName ? { spaceName: spaceMap.get(r.spaceId) ?? '' } : {}),
  }));
}

// ─── 列表与详情 ───────────────────────────────────────────────────────────────

export async function listWikiDocs(q: WikiDocListQuery) {
  const { page, pageSize } = q;
  let where = buildWikiDocWhere(q);
  if (q.tagId !== undefined) {
    where = and(
      where,
      inArray(wikiDocs.id, db.select({ id: wikiDocTags.docId }).from(wikiDocTags).where(eq(wikiDocTags.tagId, q.tagId))),
    );
  }

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(wikiDocs, where),
    rows: async () => attachDocExtras(await withPagination(
      db.select(wikiDocListColumns).from(wikiDocs).where(where)
        .orderBy(...listOrderBy(q.sortBy ? wikiDocs[q.sortBy] : undefined, q.sortOrder, [desc(wikiDocs.isPinned), asc(wikiDocs.sort), desc(wikiDocs.updatedAt)])).$dynamic(),
      page,
      pageSize,
    ), { spaceName: true }),
  });
}

export async function ensureWikiDocExists(id: number, opts: { allowDeleted?: boolean } = {}) {
  const [row] = await db.select().from(wikiDocs)
    .where(buildWhere(eq(wikiDocs.id, id), tenantCondition(wikiDocs, currentUser())))
    .limit(1);
  const doc = requireRow(row, '文档不存在');
  if (!opts.allowDeleted && doc.deletedAt !== null) {
    throw new HTTPException(404, { message: '文档不存在' });
  }
  return doc;
}

/** 读取详情：viewer 只能看已发布文档，editor 及以上可见全部状态 */
export async function getWikiDoc(id: number) {
  const row = await ensureWikiDocExists(id);
  const role = await getMySpaceRole(row.spaceId);
  if (!role) throw new HTTPException(403, { message: '没有该知识空间的访问权限' });
  const isAuthor = row.createdBy === currentUserId();
  if (row.status !== 'published' && !spaceRoleAtLeast(role, 'editor') && !isAuthor) {
    throw new HTTPException(403, { message: '文档尚未发布' });
  }
  // 归档文档仅治理页可见（超管除外）：详情直读、评论、收藏、确认阅读等均经本口拦截
  if (row.isArchived && !isSuperAdmin()) {
    throw new HTTPException(403, { message: '文档已归档，仅可在内容治理中查看' });
  }

  const [extras] = await attachDocExtras([row], { spaceName: true });
  const uid = currentUserId();
  const [
    favorited,
    favoriteCount,
    commentCount,
    attachments,
    subscribed,
    readConfirmed,
    readReceiptCount,
    commentsEnabled,
  ] = await Promise.all([
    db.$count(wikiDocFavorites, and(eq(wikiDocFavorites.docId, id), eq(wikiDocFavorites.userId, uid))),
    db.$count(wikiDocFavorites, eq(wikiDocFavorites.docId, id)),
    db.$count(wikiComments, and(eq(wikiComments.docId, id), eq(wikiComments.status, 'visible'))),
    listBusinessFiles('wiki_doc', id),
    db.$count(wikiDocSubscriptions, and(eq(wikiDocSubscriptions.docId, id), eq(wikiDocSubscriptions.userId, uid))),
    db.$count(wikiDocReadReceipts, and(eq(wikiDocReadReceipts.docId, id), eq(wikiDocReadReceipts.userId, uid))),
    db.$count(wikiDocReadReceipts, eq(wikiDocReadReceipts.docId, id)),
    getSettings('wiki').then((s) => s.commentsEnabled),
  ]);

  const privilegedReader = isAuthor || spaceRoleAtLeast(role, 'editor');
  return {
    ...extras,
    // 驳回原因仅作者与 editor+ 可见，普通读者不下发
    ...(privilegedReader ? {} : { rejectReason: null }),
    content: row.content,
    favorited: favorited > 0,
    favoriteCount,
    commentCount,
    commentsEnabled,
    attachments,
    subscribed: subscribed > 0,
    readConfirmed: readConfirmed > 0,
    readReceiptCount,
  };
}

// ─── 目录树 ───────────────────────────────────────────────────────────────────

export async function getWikiDocTree(spaceId: number): Promise<WikiDocTreeNode[]> {
  const role = await getMySpaceRole(spaceId);
  if (!role) throw new HTTPException(403, { message: '没有该知识空间的访问权限' });

  const canSeeAll = spaceRoleAtLeast(role, 'editor');
  const rows = await db.select({
    id: wikiDocs.id,
    parentId: wikiDocs.parentId,
    title: wikiDocs.title,
    status: wikiDocs.status,
    isPinned: wikiDocs.isPinned,
    sort: wikiDocs.sort,
    createdBy: wikiDocs.createdBy,
  }).from(wikiDocs)
    .where(buildWhere(
      eq(wikiDocs.spaceId, spaceId),
      isNull(wikiDocs.deletedAt),
      eq(wikiDocs.isArchived, false),
      canSeeAll ? undefined : sql`(${wikiDocs.status} = 'published' or ${wikiDocs.createdBy} = ${currentUserId()})`,
    ))
    .orderBy(desc(wikiDocs.isPinned), asc(wikiDocs.sort), asc(wikiDocs.id));

  // 父节点被过滤掉（未发布等）时提升为根节点，保证子文档可达
  return buildTree<WikiDocTreeNode>(
    rows.map((r) => ({ id: r.id, parentId: r.parentId ?? null, title: r.title, status: r.status, isPinned: r.isPinned, sort: r.sort, createdBy: r.createdBy ?? null })),
    { keepEmptyChildren: true },
  );
}

// ─── 创建与更新 ───────────────────────────────────────────────────────────────

/** 先删后插，原子性替换文档标签（标签须在当前租户继承可见范围内，不存在整单 400 而非 FK 500） */
async function setWikiDocTags(executor: DbExecutor, docId: number, tagIds: number[]) {
  const uniqueIds = [...new Set(tagIds)];
  if (uniqueIds.length > 0) {
    const visible = await executor.select({ id: wikiTags.id }).from(wikiTags)
      .where(buildWhere(inArray(wikiTags.id, uniqueIds), wikiInheritedTenantCondition(wikiTags.tenantId)));
    if (visible.length !== uniqueIds.length) {
      throw new HTTPException(400, { message: '标签不存在或无权使用' });
    }
  }
  await executor.delete(wikiDocTags).where(eq(wikiDocTags.docId, docId));
  if (uniqueIds.length > 0) {
    await executor.insert(wikiDocTags).values(uniqueIds.map((tagId) => ({ docId, tagId })));
  }
}

async function ensureParentValid(spaceId: number, parentId: number | null | undefined, selfId?: number) {
  if (!parentId) return;
  const [parent] = await db.select({ id: wikiDocs.id, spaceId: wikiDocs.spaceId, parentId: wikiDocs.parentId })
    .from(wikiDocs)
    .where(buildWhere(eq(wikiDocs.id, parentId), isNull(wikiDocs.deletedAt), eq(wikiDocs.isArchived, false)))
    .limit(1);
  if (!parent || parent.spaceId !== spaceId) {
    throw new HTTPException(400, { message: '父文档不存在或不在同一空间' });
  }
  if (selfId === undefined) return;
  // 防环：父链上不得出现自身
  let cursor: number | null = parent.id;
  const seen = new Set<number>();
  while (cursor !== null) {
    if (cursor === selfId) throw new HTTPException(400, { message: '不能把文档移动到自己的子层级下' });
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const [row]: { parentId: number | null }[] = await db.select({ parentId: wikiDocs.parentId })
      .from(wikiDocs).where(eq(wikiDocs.id, cursor)).limit(1);
    cursor = row?.parentId ?? null;
  }
}

export async function createWikiDoc(data: CreateWikiDocInput) {
  if (data.content.length > WIKI_DOC_CONTENT_MAX_CHARS) {
    throw new HTTPException(400, { message: `正文不能超过 ${WIKI_DOC_CONTENT_MAX_CHARS} 字符` });
  }
  await ensureSpaceRole(data.spaceId, 'editor');
  await ensureParentValid(data.spaceId, data.parentId);

  const row = await db.transaction(async (tx) => {
    // 新文档追加到目标层级末尾，保持手工排序不被打乱
    const sort = await nextWikiDocSort(tx, data.spaceId, data.parentId);
    const [created] = await tx.insert(wikiDocs).values({
      spaceId: data.spaceId,
      parentId: data.parentId ?? null,
      title: data.title,
      summary: data.summary ?? null,
      content: data.content,
      sort,
      requireReadReceipt: data.requireReadReceipt,
      ownerId: currentUserId(),
      tenantId: getCreateTenantId(currentUser()),
    }).returning();
    await setWikiDocTags(tx, created.id, data.tagIds);
    if (data.fileIds.length > 0) await saveBusinessFiles(tx, 'wiki_doc', created.id, data.fileIds);
    await tx.insert(wikiDocVersions).values({
      docId: created.id,
      version: 1,
      title: created.title,
      content: created.content,
      changeNote: '创建文档',
      authorId: currentUserId(),
    });
    return created;
  });
  return getWikiDoc(row.id);
}

async function ensureDocEditable(row: WikiDocRow) {
  const role = await getMySpaceRole(row.spaceId);
  if (spaceRoleAtLeast(role, 'admin')) return;
  const isAuthor = row.createdBy === currentUserId();
  if (spaceRoleAtLeast(role, 'editor') && isAuthor) return;
  throw new HTTPException(403, { message: '只有文档作者或空间管理员可以操作' });
}

export async function updateWikiDoc(id: number, data: UpdateWikiDocInput) {
  const before = await ensureWikiDocExists(id);
  await ensureDocEditable(before);
  // 审核中锁定：审批必须绑定提交时的版本，撤回后才能继续编辑；已归档不可编辑（先取消归档）
  if (before.status === 'pending') {
    throw new HTTPException(400, { message: '文档正在审核中，请先撤回再编辑' });
  }
  if (before.isArchived) {
    throw new HTTPException(400, { message: '已归档文档不可编辑，请先取消归档' });
  }
  // 正文上限仅在内容变更时校验：存量超限文档标题/标签等其他编辑不被误拦
  if (data.content !== undefined && data.content.length > WIKI_DOC_CONTENT_MAX_CHARS && data.content !== before.content) {
    throw new HTTPException(400, { message: `正文不能超过 ${WIKI_DOC_CONTENT_MAX_CHARS} 字符` });
  }
  // 乐观锁：前端携带其加载时的 revision，不一致说明已被他人修改
  if (data.revision !== undefined && data.revision !== before.revision) {
    throw new HTTPException(409, { message: '文档已被他人修改，请刷新后重试' });
  }

  const contentChanged = data.content !== undefined && data.content !== before.content;
  const titleChanged = data.title !== undefined && data.title !== before.title;
  const summaryChanged = data.summary !== undefined && data.summary !== before.summary;

  await db.transaction(async (tx) => {
    // 行锁内复核快照：并发状态流转/编辑使 revision 漂移时整单 409，不做静默覆盖
    const [locked] = await tx.select().from(wikiDocs).where(eq(wikiDocs.id, id)).for('update');
    const current = requireRow(locked, '文档不存在');
    if (current.deletedAt !== null) throw new HTTPException(404, { message: '文档不存在' });
    if (current.revision !== before.revision || (data.revision !== undefined && current.revision !== data.revision)) {
      throw new HTTPException(409, { message: '文档已被他人修改，请刷新后重试' });
    }
    if (current.status === 'pending') {
      throw new HTTPException(400, { message: '文档正在审核中，请先撤回再编辑' });
    }
    if (current.isArchived) {
      throw new HTTPException(400, { message: '已归档文档不可编辑，请先取消归档' });
    }
    const lockedContentChanged = data.content !== undefined && data.content !== current.content;
    const lockedTitleChanged = data.title !== undefined && data.title !== current.title;
    const lockedSummaryChanged = data.summary !== undefined && data.summary !== current.summary;
    const versionChanged = lockedContentChanged || lockedTitleChanged;
    const nextVersion = versionChanged ? current.currentVersion + 1 : current.currentVersion;
    // 标题/摘要/正文任一变更，已发布文档都回草稿需重新审核（标签等元数据变更不降级）
    const downgrade = (lockedContentChanged || lockedTitleChanged || lockedSummaryChanged) && current.status === 'published';

    await tx.update(wikiDocs).set({
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.summary !== undefined ? { summary: data.summary } : {}),
      ...(data.content !== undefined ? { content: data.content } : {}),
      ...(data.sort !== undefined ? { sort: data.sort } : {}),
      ...(data.isPinned !== undefined ? { isPinned: data.isPinned } : {}),
      ...(data.requireReadReceipt !== undefined ? { requireReadReceipt: data.requireReadReceipt } : {}),
      currentVersion: nextVersion,
      revision: sql`${wikiDocs.revision} + 1`,
      ...(downgrade ? { status: 'draft' as const } : {}),
    }).where(eq(wikiDocs.id, id));

    if (data.tagIds !== undefined) await setWikiDocTags(tx, id, data.tagIds);
    if (data.fileIds !== undefined) await saveBusinessFiles(tx, 'wiki_doc', id, data.fileIds);
    if (versionChanged) {
      await tx.insert(wikiDocVersions).values({
        docId: id,
        version: nextVersion,
        title: data.title ?? current.title,
        content: data.content ?? current.content,
        changeNote: data.changeNote ?? null,
        authorId: currentUserId(),
      });
    }
  });
  // 已发布文档被打回草稿后，移除 AI 知识库中的旧副本
  if ((contentChanged || titleChanged || summaryChanged) && before.status === 'published') await removeWikiDocFromAiKb(id);
  return getWikiDoc(id);
}

export async function moveWikiDoc(id: number, data: MoveWikiDocInput) {
  const row = await ensureWikiDocExists(id);
  // 移动是空间结构整理：editor+ 可整理他人文档（产品定性）；审核中与已归档文档冻结不可移
  await ensureSpaceRole(row.spaceId, 'editor');
  if (row.status === 'pending') throw new HTTPException(400, { message: '文档正在审核中，请先撤回再移动' });
  if (row.isArchived) throw new HTTPException(400, { message: '已归档文档不可移动' });
  await ensureParentValid(row.spaceId, data.parentId, id);

  await db.transaction(async (tx) => {
    // 按 id 序锁住文档与目标父节点（防死锁），事务内复验父链杜绝并发成环
    const lockIds = [...new Set([id, ...(data.parentId ? [data.parentId] : [])])].sort((a, b) => a - b);
    await tx.select({ id: wikiDocs.id }).from(wikiDocs)
      .where(inArray(wikiDocs.id, lockIds)).orderBy(asc(wikiDocs.id)).for('update');
    if (data.parentId) {
      const chainSeen = new Set<number>();
      let cursor: number | null = data.parentId;
      while (cursor !== null) {
        if (cursor === id) throw new HTTPException(400, { message: '不能把文档移动到自己的子层级下' });
        if (chainSeen.has(cursor)) throw new HTTPException(400, { message: '父文档层级异常（存在循环引用）' });
        chainSeen.add(cursor);
        const [ancestor] = await tx.select({ parentId: wikiDocs.parentId }).from(wikiDocs)
          .where(eq(wikiDocs.id, cursor)).limit(1);
        cursor = ancestor?.parentId ?? null;
      }
    }
    // 目标层级兄弟（不含自身；排除回收站与归档，与拖拽方看到的树一致），按展示序取出
    const siblings = await tx.select({
      id: wikiDocs.id,
      sort: wikiDocs.sort,
      updatedAt: wikiDocs.updatedAt,
      updatedBy: wikiDocs.updatedBy,
    }).from(wikiDocs)
      .where(buildWhere(
        eq(wikiDocs.spaceId, row.spaceId),
        nullableEq(wikiDocs.parentId, data.parentId),
        isNull(wikiDocs.deletedAt),
        eq(wikiDocs.isArchived, false),
        ne(wikiDocs.id, id),
      ))
      .orderBy(desc(wikiDocs.isPinned), asc(wikiDocs.sort), asc(wikiDocs.id));

    const ordered = siblings.map((s) => s.id);
    const insertAt = data.index === undefined ? ordered.length : Math.min(data.index, ordered.length);
    ordered.splice(insertAt, 0, id);

    for (const [position, docId] of ordered.entries()) {
      if (docId === id) {
        await tx.update(wikiDocs).set({ parentId: data.parentId, sort: position, revision: sql`${wikiDocs.revision} + 1` }).where(eq(wikiDocs.id, id));
        continue;
      }
      const sibling = siblings.find((s) => s.id === docId)!;
      if (sibling.sort === position) continue;
      // 兄弟文档只是让位重排，不算内容变更：显式回填原 updatedAt/updatedBy，
      // 覆盖 $onUpdate 与审计代理的自动注入，避免「更新于」被批量刷新
      await tx.update(wikiDocs)
        .set({ sort: position, updatedAt: sibling.updatedAt, updatedBy: sibling.updatedBy })
        .where(eq(wikiDocs.id, docId));
    }
  });
  return getWikiDoc(id);
}

// ─── 发布状态机 ───────────────────────────────────────────────────────────────

/** 提交发布：draft/rejected → pending；审批关闭时直接 published */
export async function submitWikiDoc(id: number) {
  const row = await ensureWikiDocExists(id);
  await ensureDocEditable(row);
  if (row.isArchived) throw new HTTPException(400, { message: '已归档文档不可提交发布' });
  if (row.status !== 'draft' && row.status !== 'rejected') {
    throw new HTTPException(400, { message: '只有草稿或已驳回的文档可以提交发布' });
  }

  const { requireApproval } = await getSettings('wiki');
  const next = requireApproval
    ? { status: 'pending' as const, rejectReason: null }
    : { status: 'published' as const, rejectReason: null, publishedAt: new Date() };
  await db.transaction(async (tx) => {
    // 条件更新：期望状态 + revision 双守卫，0 行即并发已流转
    const [updated] = await tx.update(wikiDocs)
      .set({ ...next, revision: sql`${wikiDocs.revision} + 1` })
      .where(and(eq(wikiDocs.id, id), inArray(wikiDocs.status, ['draft', 'rejected']), eq(wikiDocs.revision, row.revision), isNull(wikiDocs.deletedAt), eq(wikiDocs.isArchived, false)))
      .returning({ id: wikiDocs.id });
    if (!updated) throw new HTTPException(409, { message: '文档状态已变更，请刷新后重试' });
    await tx.insert(wikiReviewRecords).values({
      docId: id, version: row.currentVersion, action: 'submit', actorId: currentUserId(),
    });
    if (next.status === 'published') {
      // 审批关闭：提交即发布，补一条自动通过记录使时间线完整
      await tx.insert(wikiReviewRecords).values({
        docId: id, version: row.currentVersion, action: 'approve', actorId: currentUserId(), reason: '审批未开启，提交即发布',
      });
    }
  });
  if (next.status === 'published') {
    await syncPublishedWikiDocToAiKb(id);
    await notifyWikiDocPublished(id);
  }
  return getWikiDoc(id);
}

/** 撤回审核：pending → draft，仅最近一次提交人可撤回（管理员代提交以提交记录 actor 为准） */
export async function withdrawWikiDoc(id: number) {
  const row = await ensureWikiDocExists(id);
  if (row.isArchived) throw new HTTPException(400, { message: '已归档文档不可撤回' });
  if (row.status !== 'pending') throw new HTTPException(400, { message: '只有待审核的文档可以撤回' });
  // 停用空间冻结写口的例外：提交人撤回自有待审在停用期仍放行（仅退出审核、不产生新发布）
  const [lastSubmit] = await db.select({ actorId: wikiReviewRecords.actorId }).from(wikiReviewRecords)
    .where(and(eq(wikiReviewRecords.docId, id), eq(wikiReviewRecords.action, 'submit')))
    .orderBy(desc(wikiReviewRecords.id)).limit(1);
  const submitterId = lastSubmit?.actorId ?? row.createdBy;
  if (submitterId !== currentUserId() && !isSuperAdmin()) {
    throw new HTTPException(403, { message: '只有提交人可以撤回审核' });
  }
  await db.transaction(async (tx) => {
    const [updated] = await tx.update(wikiDocs)
      .set({ status: 'draft', revision: sql`${wikiDocs.revision} + 1` })
      .where(and(eq(wikiDocs.id, id), eq(wikiDocs.status, 'pending'), eq(wikiDocs.revision, row.revision), eq(wikiDocs.isArchived, false), isNull(wikiDocs.deletedAt)))
      .returning({ id: wikiDocs.id });
    if (!updated) throw new HTTPException(409, { message: '文档状态已变更，请刷新后重试' });
    await tx.insert(wikiReviewRecords).values({
      docId: id, version: row.currentVersion, action: 'withdraw', actorId: currentUserId(),
    });
  });
  return getWikiDoc(id);
}

/** 审核写前门槛：空间 editor+ 且非自审（作者/提交人/最后编辑人不可审自己，超管豁免但留痕） */
async function assertCanReview(row: WikiDocRow) {
  await ensureSpaceRole(row.spaceId, 'editor');
  if (row.isArchived) throw new HTTPException(400, { message: '已归档文档不可审核' });
  if (isSuperAdmin()) return;
  const me = currentUserId();
  const [lastSubmit] = await db.select({ actorId: wikiReviewRecords.actorId }).from(wikiReviewRecords)
    .where(and(eq(wikiReviewRecords.docId, row.id), eq(wikiReviewRecords.action, 'submit')))
    .orderBy(desc(wikiReviewRecords.id)).limit(1);
  if (row.createdBy === me || row.updatedBy === me || lastSubmit?.actorId === me) {
    throw new HTTPException(403, { message: '不能审核自己提交的文档' });
  }
}

/** 审核：pending → published / rejected */
export async function reviewWikiDoc(id: number, data: ReviewWikiDocInput) {
  const row = await ensureWikiDocExists(id);
  await assertCanReview(row);
  if (row.status !== 'pending') throw new HTTPException(400, { message: '只有待审核的文档可以审核' });
  setAuditBefore(mapWikiDoc(row));

  const next = data.action === 'approve'
    ? { status: 'published' as const, rejectReason: null, publishedAt: new Date() }
    : { status: 'rejected' as const, rejectReason: data.reason ?? null };
  await db.transaction(async (tx) => {
    // 条件更新：状态在校验后被并发撤回/流转时不覆盖，0 行即冲突
    const [updated] = await tx.update(wikiDocs).set({ ...next, revision: sql`${wikiDocs.revision} + 1` })
      .where(and(eq(wikiDocs.id, id), eq(wikiDocs.status, 'pending'), eq(wikiDocs.revision, row.revision), eq(wikiDocs.isArchived, false), isNull(wikiDocs.deletedAt))).returning({ id: wikiDocs.id });
    if (!updated) throw new HTTPException(409, { message: '文档状态已变更，请刷新后重试' });
    await tx.insert(wikiReviewRecords).values({
      docId: id,
      version: row.currentVersion,
      action: data.action === 'approve' ? 'approve' : 'reject',
      actorId: currentUserId(),
      reason: data.reason ?? null,
    });
  });
  if (next.status === 'published') {
    await syncPublishedWikiDocToAiKb(id);
    await notifyWikiDocPublished(id);
  }
  await notifyWikiDocReviewed(id, data.action === 'approve', data.reason);
  return getWikiDoc(id);
}

// ─── 审核时间线 ───────────────────────────────────────────────────────────────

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
  const rows = await db.select({ version: wikiReviewRecords.version }).from(wikiReviewRecords)
    .where(and(eq(wikiReviewRecords.docId, row.id), eq(wikiReviewRecords.action, 'approve')));
  const versions = new Set(rows.map((r) => r.version));
  if (row.status === 'published') versions.add(row.currentVersion);
  return versions;
}

/** 文档的审核时间线（提交/通过/驳回/撤回全记录） */
export async function listWikiDocReviewRecords(docId: number) {
  const { seeAll: privileged } = await assertDocReadable(docId);
  const rows = await db.select({
    id: wikiReviewRecords.id,
    docId: wikiReviewRecords.docId,
    version: wikiReviewRecords.version,
    action: wikiReviewRecords.action,
    actorId: wikiReviewRecords.actorId,
    actorName: users.nickname,
    reason: wikiReviewRecords.reason,
    createdAt: wikiReviewRecords.createdAt,
  }).from(wikiReviewRecords)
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
      const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(wikiReviewRecords)
        .innerJoin(wikiDocs, eq(wikiReviewRecords.docId, wikiDocs.id)).where(where);
      return row?.count ?? 0;
    },
    rows: () => withPagination(
      db.select({
        id: wikiReviewRecords.id,
        docId: wikiReviewRecords.docId,
        docTitle: wikiDocs.title,
        version: wikiReviewRecords.version,
        action: wikiReviewRecords.action,
        reason: wikiReviewRecords.reason,
        createdAt: wikiReviewRecords.createdAt,
      }).from(wikiReviewRecords)
        .innerJoin(wikiDocs, eq(wikiReviewRecords.docId, wikiDocs.id))
        .where(where)
        .orderBy(desc(wikiReviewRecords.id)).$dynamic(),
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
    await db.delete(wikiDocSubscriptions)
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
    db.select({
      userId: wikiDocReadReceipts.userId,
      nickname: users.nickname,
      confirmedAt: wikiDocReadReceipts.createdAt,
    }).from(wikiDocReadReceipts)
      .innerJoin(users, eq(wikiDocReadReceipts.userId, users.id))
      .where(eq(wikiDocReadReceipts.docId, docId))
      .orderBy(desc(wikiDocReadReceipts.createdAt)),
    db.select({ userId: wikiSpaceMembers.userId, nickname: users.nickname })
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
    rows: () => withPagination(
      db.select({
        id: wikiDocVersions.id,
        docId: wikiDocVersions.docId,
        version: wikiDocVersions.version,
        title: wikiDocVersions.title,
        changeNote: wikiDocVersions.changeNote,
        authorId: wikiDocVersions.authorId,
        authorName: users.nickname,
        createdAt: wikiDocVersions.createdAt,
      }).from(wikiDocVersions)
        .leftJoin(users, eq(wikiDocVersions.authorId, users.id))
        .where(where)
        .orderBy(desc(wikiDocVersions.version)).$dynamic(),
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

export async function rollbackWikiDoc(docId: number, version: number) {
  const row = await ensureWikiDocExists(docId);
  await ensureDocEditable(row);
  // 审核中不可回滚绕过 withdraw（时间线须留撤回记录）；已归档不可回滚
  if (row.status === 'pending') throw new HTTPException(400, { message: '文档正在审核中，请先撤回再回滚' });
  if (row.isArchived) throw new HTTPException(400, { message: '已归档文档不可回滚' });
  const target = await db.query.wikiDocVersions.findFirst({
    where: and(eq(wikiDocVersions.docId, docId), eq(wikiDocVersions.version, version)),
  });
  const targetVersion = requireRow(target, '版本不存在');

  await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(wikiDocs).where(eq(wikiDocs.id, docId)).for('update');
    const current = requireRow(locked, '文档不存在');
    if (current.status === 'pending') throw new HTTPException(400, { message: '文档正在审核中，请先撤回再回滚' });
    const nextVersion = current.currentVersion + 1;
    await tx.update(wikiDocs).set({
      title: targetVersion.title,
      content: targetVersion.content,
      currentVersion: nextVersion,
      revision: sql`${wikiDocs.revision} + 1`,
      // 回滚后回到草稿，需重新发布
      status: 'draft',
    }).where(eq(wikiDocs.id, docId));
    await tx.insert(wikiDocVersions).values({
      docId,
      version: nextVersion,
      title: targetVersion.title,
      content: targetVersion.content,
      changeNote: `回滚自 v${version}`,
      authorId: currentUserId(),
    });
  });
  // 回滚后退回草稿，移除 AI 知识库中的旧副本
  await removeWikiDocFromAiKb(docId);
  return getWikiDoc(docId);
}

// ─── 回收站 ───────────────────────────────────────────────────────────────────

export async function deleteWikiDoc(id: number) {
  const row = await ensureWikiDocExists(id);
  await ensureDocEditable(row);
  // 归档文档不可直接软删（会进入回收站无入口的死档）：先在内容治理取消归档
  if (row.isArchived) throw new HTTPException(400, { message: '已归档文档不可删除，请先取消归档' });
  const childCount = await db.$count(wikiDocs, and(eq(wikiDocs.parentId, id), isNull(wikiDocs.deletedAt)));
  if (childCount > 0) throw new HTTPException(400, { message: '该文档下还有子文档，请先移动或删除子文档' });
  await db.update(wikiDocs).set({ deletedAt: new Date(), revision: sql`${wikiDocs.revision} + 1` }).where(eq(wikiDocs.id, id));
  await removeWikiDocFromAiKb(id);
}

export async function restoreWikiDoc(id: number) {
  const row = await ensureWikiDocExists(id, { allowDeleted: true });
  if (row.deletedAt === null) throw new HTTPException(400, { message: '文档不在回收站中' });
  // 还原门槛：文档作者或空间管理员（写前校验，避免已还原但响应 403）
  const restoreRole = await getMySpaceRole(row.spaceId);
  if (row.createdBy !== currentUserId() && !spaceRoleAtLeast(restoreRole, 'admin')) {
    throw new HTTPException(403, { message: '只有文档作者或空间管理员可以还原' });
  }
  // 父节点已被删除时还原到空间根级
  let parentId = row.parentId;
  if (parentId !== null) {
    const [parent] = await db.select({ id: wikiDocs.id }).from(wikiDocs)
      .where(and(eq(wikiDocs.id, parentId), isNull(wikiDocs.deletedAt))).limit(1);
    if (!parent) parentId = null;
  }
  await db.update(wikiDocs).set({ deletedAt: null, parentId }).where(eq(wikiDocs.id, id));
  // 已发布文档还原后恢复 AI 知识库同步
  if (row.status === 'published') await syncPublishedWikiDocToAiKb(id);
  // 作者可能已不是空间成员：拼装行数据返回（不走详情访问复查），避免「还原已落库、详情装配 403」
  const [restored] = await attachDocExtras([{ ...row, deletedAt: null, parentId }], { spaceName: true });
  return { ...restored, content: row.content };
}

export async function purgeWikiDoc(id: number) {
  const row = await ensureWikiDocExists(id, { allowDeleted: true });
  if (row.deletedAt === null) throw new HTTPException(400, { message: '只能彻底删除回收站中的文档' });
  // 彻底删除不可逆：仅空间管理员及以上（写前校验，避免已删除但响应报错的假象）
  await ensureSpaceRole(row.spaceId, 'admin');
  setAuditBefore(mapWikiDoc(row));
  // 先按映射下架 AI 副本再删行（删后无从定位旧 KB 副本，与治理 tick 同口径）
  await removeWikiDocFromAiKb(id);
  await db.transaction(async (tx) => {
    // business_files 是多态关联，无 FK 级联，需随文档一并清理
    await tx.delete(businessFiles).where(and(eq(businessFiles.businessType, 'wiki_doc'), eq(businessFiles.businessId, id)));
    await tx.delete(wikiDocs).where(eq(wikiDocs.id, id));
  });
}

// ─── 收藏与浏览 ───────────────────────────────────────────────────────────────

export async function favoriteWikiDoc(docId: number, favorite: boolean) {
  await getWikiDoc(docId); // 复用访问控制
  if (favorite) {
    await db.insert(wikiDocFavorites).values({ docId, userId: currentUserId() }).onConflictDoNothing();
  } else {
    await db.delete(wikiDocFavorites)
      .where(and(eq(wikiDocFavorites.docId, docId), eq(wikiDocFavorites.userId, currentUserId())));
  }
}

export async function listMyFavoriteWikiDocs(q: QueryOutputOf<typeof wikiDocContract.favorites>) {
  const { page, pageSize } = q;
  const favoriteIds = db.select({ id: wikiDocFavorites.docId }).from(wikiDocFavorites)
    .where(eq(wikiDocFavorites.userId, currentUserId()));
  const where = buildWhere(
    inArray(wikiDocs.id, favoriteIds),
    isNull(wikiDocs.deletedAt),
    eq(wikiDocs.isArchived, false),
    keywordCondition(q.keyword, [wikiDocs.title, wikiDocs.summary]),
    tenantCondition(wikiDocs, currentUser()),
    // 被移出私有空间成员后，收藏列表同样不可再泄露元数据
    wikiSpaceAccessCondition(),
    wikiDocStatusVisibilityCondition(),
  );

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(wikiDocs, where),
    rows: async () => attachDocExtras(await withPagination(
      db.select(wikiDocListColumns).from(wikiDocs).where(where).orderBy(desc(wikiDocs.updatedAt)).$dynamic(),
      page,
      pageSize,
    ), { spaceName: true }),
  });
}

/** 浏览上报：须有空间访问权；同用户同文档 1 小时内重复上报不重复计数（防刷量） */
export async function recordWikiDocView(docId: number) {
  const row = await ensureWikiDocExists(docId);
  const role = await getMySpaceRole(row.spaceId);
  if (!role) throw new HTTPException(403, { message: '没有该知识空间的访问权限' });
  if (row.status !== 'published' || row.isArchived) return;
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const [recent] = await db.select({ id: wikiDocViews.id }).from(wikiDocViews)
    .where(and(eq(wikiDocViews.docId, docId), eq(wikiDocViews.userId, currentUserId()), gte(wikiDocViews.createdAt, hourAgo)))
    .limit(1);
  if (recent) return;
  await db.transaction(async (tx) => {
    await tx.insert(wikiDocViews).values({ docId, userId: currentUserId() });
    await tx.update(wikiDocs).set({ viewCount: sql`${wikiDocs.viewCount} + 1` }).where(eq(wikiDocs.id, docId));
  });
}

// ─── 全文检索与最近访问 ───────────────────────────────────────────────────────

/** 从正文提取关键词命中片段（前后各 60 字符）：先归一链接语法再去行内标记，只按空白切分以保留 - : 等标点 */
export function extractSnippet(content: string, keyword: string): string {
  const plain = content
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|`{1,3}|~~)/g, '')
    .replace(/^(#{1,6}\s+|>\s*|-\s+|\*\s+|\d+\.\s+)/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  const idx = plain.toLowerCase().indexOf(keyword.toLowerCase());
  if (idx === -1) return plain.slice(0, 120);
  const start = Math.max(0, idx - 60);
  const end = Math.min(plain.length, idx + keyword.length + 60);
  return `${start > 0 ? '…' : ''}${plain.slice(start, end)}${end < plain.length ? '…' : ''}`;
}

/** 全文检索：标题 > 摘要 > 正文加权排序，返回命中片段；首页时写入搜索日志 */
export interface WikiSearchOptions {
  /** 顶部统一搜索等联想查询不应污染用户搜索统计。 */
  readonly recordSearchLog?: boolean;
  /** 正文只用于召回时关闭命中片段，避免摘要通道泄露正文。 */
  readonly includeSnippet?: boolean;
}

export async function searchWikiDocs(q: QueryOutputOf<typeof wikiDocContract.search>, options: WikiSearchOptions = {}) {
  const { page, pageSize } = q;
  const kw = q.keyword.trim();
  let where = buildWikiDocWhere({ keyword: kw, spaceId: q.spaceId, status: q.status });
  if (q.tagId !== undefined) {
    where = and(
      where,
      inArray(wikiDocs.id, db.select({ id: wikiDocTags.docId }).from(wikiDocTags).where(eq(wikiDocTags.tagId, q.tagId))),
    );
  }

  const titleHit = keywordCondition(kw, [wikiDocs.title], 'ilike') ?? sql`false`;
  const summaryHit = keywordCondition(kw, [sql`coalesce(${wikiDocs.summary}, '')`], 'ilike') ?? sql`false`;
  const contentHit = keywordCondition(kw, [wikiDocs.content], 'ilike') ?? sql`false`;
  const rank = sql<number>`(
    (case when ${titleHit} then 4 else 0 end) +
    (case when ${summaryHit} then 2 else 0 end) +
    (case when ${contentHit} then 1 else 0 end)
  )`;

  const result = await buildListResult({
    page,
    pageSize,
    count: () => db.$count(wikiDocs, where),
    rows: async () => {
      let rows: WikiDocListRow[];
      let snippets: string[] | undefined;
      if (options.includeSnippet === false) {
        rows = await withPagination(db.select(wikiDocListColumns).from(wikiDocs).where(where)
          .orderBy(desc(rank), desc(wikiDocs.updatedAt)).$dynamic(), page, pageSize);
      } else {
        const fullRows = await withPagination(db.select({ ...wikiDocListColumns, content: wikiDocs.content }).from(wikiDocs).where(where)
          .orderBy(desc(rank), desc(wikiDocs.updatedAt)).$dynamic(), page, pageSize);
        rows = fullRows;
        snippets = fullRows.map((row) => extractSnippet(row.content, kw));
      }
      const docs = await attachDocExtras(rows, { spaceName: true });
      return docs.map((doc, i) => ({ ...doc, snippet: snippets?.[i] }));
    },
  });

  // 仅首页记录搜索日志，翻页不重复计数
  if (page === 1 && options.recordSearchLog !== false) {
    await db.insert(wikiSearchLogs).values({
      keyword: kw.slice(0, 200),
      resultCount: result.total,
      userId: currentUserId(),
      tenantId: getCreateTenantId(currentUser()),
    });
  }

  return result;
}

/** 搜索点击回报：把当前用户最近一条同关键词日志标记为已点击（目标文档须当前可访问，防伪造污染统计） */
export async function reportWikiSearchClick(keyword: string, docId: number) {
  await getWikiDoc(docId);
  const [latest] = await db.select({ id: wikiSearchLogs.id }).from(wikiSearchLogs)
    .where(and(eq(wikiSearchLogs.userId, currentUserId()), eq(wikiSearchLogs.keyword, keyword.trim().slice(0, 200))))
    .orderBy(desc(wikiSearchLogs.id))
    .limit(1);
  if (latest) {
    await db.update(wikiSearchLogs).set({ clickedDocId: docId }).where(eq(wikiSearchLogs.id, latest.id));
  }
}

/** 最近访问：按当前用户浏览记录去重取最近 N 篇（经访问边界过滤；limit/offset 供「加载更多」分页） */
export async function listRecentWikiDocs(limit = 20, offset = 0) {
  const recent = await db.select({
    docId: wikiDocViews.docId,
    lastViewedAt: sql<string>`max(${wikiDocViews.createdAt})`,
  }).from(wikiDocViews)
    .where(eq(wikiDocViews.userId, currentUserId()))
    .groupBy(wikiDocViews.docId)
    .orderBy(desc(sql`max(${wikiDocViews.createdAt})`))
    .limit(limit)
    .offset(offset);
  if (recent.length === 0) return [];

  const ids = recent.map((r) => r.docId);
  const rows = await db.select(wikiDocListColumns).from(wikiDocs)
    .where(buildWhere(inArray(wikiDocs.id, ids), buildWikiDocWhere({})));
  const orderMap = new Map(ids.map((id, i) => [id, i]));
  const sorted = [...rows].sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));
  return attachDocExtras(sorted, { spaceName: true });
}
