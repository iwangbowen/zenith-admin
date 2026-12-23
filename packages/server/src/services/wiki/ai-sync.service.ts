import { and, asc, eq, gt, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../../db';
import { wikiDocs, wikiSpaces } from '../../db/schema';
import logger from '../../lib/logger';
import { exactTenantCondition } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import { ingestKbDocument, removeKbDocumentsBySource } from '../ai/ai-knowledge.service';
import { getWikiSettings } from './stats.service';

/** Wiki 文档在 AI 知识库中的来源标识 */
function wikiSourceUrl(docId: number): string {
  return `wiki://docs/${docId}`;
}

type WikiSettings = Awaited<ReturnType<typeof getWikiSettings>>;

/**
 * 同步准入：全局开 + 目标 KB + 空间开 + **公开**启用空间 + 已发布未删未归档未过期。
 * 私有空间文档永不进共享 AI 知识库（空间转私有即下架，与本判定同口径）。
 */
function shouldSync(
  doc: typeof wikiDocs.$inferSelect,
  space: { aiSyncEnabled: boolean; status: string; visibility: string } | undefined,
  settings: WikiSettings,
): boolean {
  return (
    settings.aiSyncEnabled &&
    !!settings.aiSyncKbId &&
    doc.status === 'published' &&
    doc.deletedAt === null &&
    !doc.isArchived &&
    !(doc.expireAt !== null && doc.expireAt <= new Date()) &&
    space?.aiSyncEnabled === true &&
    space.status === 'enabled' &&
    space.visibility === 'public'
  );
}

/** 写 aiKbId 映射时保留 updatedAt/updatedBy，避免副本同步刷新文档「最近更新」口径与沉睡判定（按文档租户精确命中，tick 无请求上下文亦安全） */
async function setDocAiKbId(
  docId: number,
  aiKbId: number | null,
  keep: { updatedAt: Date; updatedBy: number | null },
  tenantId: number | null,
) {
  await db
    .update(wikiDocs)
    .set({
      aiKbId,
      updatedAt: keep.updatedAt,
      updatedBy: keep.updatedBy,
    })
    .where(and(eq(wikiDocs.id, docId), exactTenantCondition(wikiDocs.tenantId, tenantId)));
}

/**
 * 文档发布后同步进 AI 知识库（全局设置 + 空间开关双重门控）。
 * 同步前先按文档 aiKbId 映射清理旧库副本（改目标 KB 后旧副本仍可定位下架），同步后回写映射。
 * 同步失败只记录日志，不阻断发布主流程。
 */
export async function syncPublishedWikiDocToAiKb(docId: number): Promise<void> {
  try {
    const settings = await getWikiSettings();
    if (!settings.aiSyncEnabled || !settings.aiSyncKbId) return;

    const doc = await db.query.wikiDocs.findFirst({
      where: eq(wikiDocs.id, docId),
      with: { space: { columns: { aiSyncEnabled: true, status: true, visibility: true } } },
    });
    if (!doc || !shouldSync(doc, doc.space, settings)) return;

    const sourceUrl = wikiSourceUrl(docId);
    if (doc.aiKbId !== null && doc.aiKbId !== settings.aiSyncKbId) {
      await removeKbDocumentsBySource(doc.aiKbId, sourceUrl);
    }
    // 重新发布时先清理旧副本再入库，保证知识库内始终只有一份最新内容
    await removeKbDocumentsBySource(settings.aiSyncKbId, sourceUrl);
    await ingestKbDocument(settings.aiSyncKbId, { name: doc.title, content: doc.content }, sourceUrl);
    await setDocAiKbId(
      docId,
      settings.aiSyncKbId,
      { updatedAt: doc.updatedAt, updatedBy: doc.updatedBy },
      doc.tenantId ?? null,
    );
  } catch (err) {
    logger.warn('[wiki] 文档同步 AI 知识库失败', { docId, err });
  }
}

/**
 * 文档下线（删除/回滚/退回草稿/归档）时移除 AI 知识库副本：按映射旧库与当前目标库双清理。
 * 返回是否全部成功：有失败时保留 aiKbId 映射供下轮对账重试。失败只记录日志。
 */
export async function removeWikiDocFromAiKb(docId: number): Promise<boolean> {
  try {
    const settings = await getWikiSettings();
    const [doc] = await db
      .select({
        aiKbId: wikiDocs.aiKbId,
        tenantId: wikiDocs.tenantId,
        updatedAt: wikiDocs.updatedAt,
        updatedBy: wikiDocs.updatedBy,
      })
      .from(wikiDocs)
      .where(eq(wikiDocs.id, docId))
      .limit(1);
    const kbIds = [
      ...new Set([doc?.aiKbId ?? null, settings.aiSyncKbId ?? null].filter((id): id is number => id !== null)),
    ];
    for (const kbId of kbIds) {
      await removeKbDocumentsBySource(kbId, wikiSourceUrl(docId));
    }
    if (doc && doc.aiKbId !== null) {
      await setDocAiKbId(docId, null, { updatedAt: doc.updatedAt, updatedBy: doc.updatedBy }, doc.tenantId ?? null);
    }
    return true;
  } catch (err) {
    logger.warn('[wiki] 移除 AI 知识库副本失败', { docId, err });
    return false;
  }
}

/** 空间级下架：关闭同步开关 / 转私有 / 停用空间时批量移除该空间文档副本 */
export async function removeWikiSpaceAiCopies(spaceId: number): Promise<void> {
  const rows = await db
    .select({ id: wikiDocs.id })
    .from(wikiDocs)
    .where(and(eq(wikiDocs.spaceId, spaceId), isNotNull(wikiDocs.aiKbId)));
  for (const row of rows) await removeWikiDocFromAiKb(row.id);
}

/** 空间恢复启用/公开/开启同步后回填已发布文档副本 */
export async function syncWikiSpacePublishedDocs(spaceId: number): Promise<void> {
  const rows = await db
    .select({ id: wikiDocs.id })
    .from(wikiDocs)
    .where(and(eq(wikiDocs.spaceId, spaceId), eq(wikiDocs.status, 'published'), isNull(wikiDocs.deletedAt)));
  for (const row of rows) await syncPublishedWikiDocToAiKb(row.id);
}

/**
 * 每日对账（治理 tick 调用）：开关变更、改 KB、归档、过期等事件之外的兜底收敛——
 * 应下架未下架的按映射清理，应同步未同步的补同步；历史无映射孤儿按当前 KB 的 source 尝试清理。
 * 两趟均按 id 游标分批推进（单次最多 5 批 × 500），失败行不占死窗口、次日重试。
 */
export async function reconcileWikiAiSync(): Promise<string> {
  const settings = await getWikiSettings();
  const now = new Date();
  let removed = 0;
  let synced = 0;

  // 第一趟：仅取「可动作」行（换库，或任一准入失效），避免合格行占满窗口导致 >500 篇滞留旧库
  const actionable = and(
    isNotNull(wikiDocs.aiKbId),
    or(
      settings.aiSyncKbId ? ne(wikiDocs.aiKbId, settings.aiSyncKbId) : sql`true`,
      settings.aiSyncEnabled ? undefined : sql`true`,
      ne(wikiDocs.status, 'published'),
      isNotNull(wikiDocs.deletedAt),
      eq(wikiDocs.isArchived, true),
      sql`(${wikiDocs.expireAt} is not null and ${wikiDocs.expireAt} <= ${now})`,
      ne(wikiSpaces.aiSyncEnabled, true),
      ne(wikiSpaces.status, 'enabled'),
      ne(wikiSpaces.visibility, 'public'),
    ),
  );
  let cursor = 0;
  for (let batch = 0; batch < 5; batch += 1) {
    const rows = await db
      .select({ id: wikiDocs.id })
      .from(wikiDocs)
      .innerJoin(wikiSpaces, eq(wikiDocs.spaceId, wikiSpaces.id))
      .where(buildWhere(actionable, gt(wikiDocs.id, cursor)))
      .orderBy(asc(wikiDocs.id))
      .limit(500);
    if (rows.length === 0) break;
    for (const row of rows) {
      if (await removeWikiDocFromAiKb(row.id)) removed += 1;
      cursor = row.id;
    }
    if (rows.length < 500) break;
  }

  // 历史无映射孤儿：升级前同步过但 aiKbId 为空、当前又不应同步的文档，按当前 KB 的 source 做幂等清理
  if (settings.aiSyncKbId) {
    const orphans = await db
      .select({ id: wikiDocs.id })
      .from(wikiDocs)
      .where(buildWhere(isNull(wikiDocs.aiKbId), or(isNotNull(wikiDocs.deletedAt), eq(wikiDocs.isArchived, true))))
      .orderBy(asc(wikiDocs.id))
      .limit(500);
    // 仅清理删除/归档态文档可能残留的当前库副本（合格文档的回填由第二趟处理）
    for (const row of orphans) {
      await removeKbDocumentsBySource(settings.aiSyncKbId, wikiSourceUrl(row.id));
    }
  }

  // 第二趟：补同步（游标推进，失败行本轮跳过不回头，次日重试）
  if (settings.aiSyncEnabled && settings.aiSyncKbId) {
    cursor = 0;
    for (let batch = 0; batch < 5; batch += 1) {
      const pending = await db
        .select({ id: wikiDocs.id })
        .from(wikiDocs)
        .innerJoin(wikiSpaces, eq(wikiDocs.spaceId, wikiSpaces.id))
        .where(
          buildWhere(
            isNull(wikiDocs.aiKbId),
            eq(wikiDocs.status, 'published'),
            isNull(wikiDocs.deletedAt),
            eq(wikiDocs.isArchived, false),
            sql`(${wikiDocs.expireAt} is null or ${wikiDocs.expireAt} > ${now})`,
            eq(wikiSpaces.aiSyncEnabled, true),
            eq(wikiSpaces.status, 'enabled'),
            eq(wikiSpaces.visibility, 'public'),
            gt(wikiDocs.id, cursor),
          ),
        )
        .orderBy(asc(wikiDocs.id))
        .limit(500);
      if (pending.length === 0) break;
      for (const row of pending) {
        await syncPublishedWikiDocToAiKb(row.id);
        synced += 1;
        cursor = row.id;
      }
      if (pending.length < 500) break;
    }
  }
  return `移除副本 ${removed} 篇，补同步 ${synced} 篇`;
}
