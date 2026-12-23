import { listOrderBy } from '../../lib/list-order';
import { eq, and, or, asc, desc, sql } from 'drizzle-orm';
import { buildListResult } from '../../lib/list-query';
import { requireRow } from '../../lib/db-assert';
import { db } from '../../db';
import { aiPromptTemplates, aiPromptTemplateVersions, users } from '../../db/schema';
import { currentUser } from '../../lib/context';
import { formatDateTime, formatTimestamps } from '../../lib/datetime';
import { buildWhere, keywordCondition, withPagination } from '../../lib/where-helpers';
import { HTTPException } from 'hono/http-exception';
import type { QueryOutputOf } from '@zenith/shared/core';
import { aiPromptTemplateContract } from '@zenith/shared/ai';
import type { AiPromptScope, CreateAiPromptTemplateInput, UpdateAiPromptTemplateInput } from '@zenith/shared/ai';

function mapTemplate(row: typeof aiPromptTemplates.$inferSelect) {
  return {
    id: row.id,
    name: row.name,
    content: row.content,
    description: row.description,
    category: row.category,
    scope: row.scope,
    userId: row.userId,
    isBuiltin: row.isBuiltin,
    sort: row.sort,
    usageCount: row.usageCount,
    isEnabled: row.isEnabled,
    ...formatTimestamps(row),
  };
}

/** 可见性条件：系统级模板 + 当前用户的私有模板 */
function visibilityCond() {
  const user = currentUser();
  return or(
    eq(aiPromptTemplates.scope, 'system'),
    and(eq(aiPromptTemplates.scope, 'user'), eq(aiPromptTemplates.userId, user.userId)),
  )!;
}

/** 管理列表（分页）：可见模板，支持按范围与关键词筛选 */
export async function listPromptTemplates(q: QueryOutputOf<typeof aiPromptTemplateContract.list>) {
  const { page, pageSize, scope, keyword } = q;
  const where = buildWhere(
    visibilityCond(),
    scope ? eq(aiPromptTemplates.scope, scope) : undefined,
    keywordCondition(keyword, [aiPromptTemplates.name, aiPromptTemplates.description], 'ilike'),
  );

  const listQuery = db
    .select()
    .from(aiPromptTemplates)
    .where(where)
    .orderBy(
      ...listOrderBy(q.sortBy ? aiPromptTemplates[q.sortBy] : undefined, q.sortOrder, [
        asc(aiPromptTemplates.sort),
        desc(aiPromptTemplates.createdAt),
      ]),
    );

  return buildListResult({
    page: page,
    pageSize: pageSize,
    count: () => db.$count(aiPromptTemplates, where),
    rows: () => withPagination(listQuery.$dynamic(), page, pageSize),
    map: mapTemplate,
  });
}

/** 聊天选择器用：所有启用的可见模板（不分页） */
export async function listChatPromptTemplates() {
  const rows = await db
    .select()
    .from(aiPromptTemplates)
    .where(and(eq(aiPromptTemplates.isEnabled, true), visibilityCond()))
    .orderBy(asc(aiPromptTemplates.sort), asc(aiPromptTemplates.id));
  return rows.map(mapTemplate);
}

async function ensureManageable(id: number) {
  const user = currentUser();
  const [row] = await db.select().from(aiPromptTemplates).where(eq(aiPromptTemplates.id, id));
  requireRow(row, '提示词模板不存在');
  if (row.scope === 'user' && row.userId !== user.userId) {
    throw new HTTPException(403, { message: '无权操作此模板' });
  }
  return row;
}

export async function getPromptTemplate(id: number) {
  const row = await ensureManageable(id);
  return mapTemplate(row);
}

export async function createPromptTemplate(input: CreateAiPromptTemplateInput) {
  const user = currentUser();
  const scope: AiPromptScope = input.scope ?? 'system';
  const [row] = await db
    .insert(aiPromptTemplates)
    .values({
      name: input.name,
      content: input.content,
      description: input.description ?? null,
      category: input.category ?? null,
      scope,
      userId: scope === 'user' ? user.userId : null,
      sort: input.sort ?? 0,
      isEnabled: input.isEnabled ?? true,
      isBuiltin: false,
    })
    .returning();
  return mapTemplate(row);
}

export async function updatePromptTemplate(id: number, input: UpdateAiPromptTemplateInput) {
  const user = currentUser();
  const existing = await ensureManageable(id);

  let nextScope = existing.scope;
  let nextUserId = existing.userId;
  if (input.scope !== undefined && input.scope !== existing.scope) {
    nextScope = input.scope;
    nextUserId = input.scope === 'user' ? user.userId : null;
  }

  // 内容变更时自动留档历史版本（快照旧内容）
  if (input.content !== undefined && input.content !== existing.content) {
    await snapshotTemplateVersion(existing, user.userId);
  }

  const [row] = await db
    .update(aiPromptTemplates)
    .set({
      ...(input.name !== undefined && { name: input.name }),
      ...(input.content !== undefined && { content: input.content }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.category !== undefined && { category: input.category }),
      ...(input.sort !== undefined && { sort: input.sort }),
      ...(input.isEnabled !== undefined && { isEnabled: input.isEnabled }),
      scope: nextScope,
      userId: nextUserId,
    })
    .where(eq(aiPromptTemplates.id, id))
    .returning();
  return mapTemplate(row);
}

// ─── 版本管理 ─────────────────────────────────────────────────────────────────

/** 快照当前内容为新的历史版本（版本号自增） */
async function snapshotTemplateVersion(row: typeof aiPromptTemplates.$inferSelect, operatorId: number) {
  const [latest] = await db
    .select({ version: aiPromptTemplateVersions.version })
    .from(aiPromptTemplateVersions)
    .where(eq(aiPromptTemplateVersions.templateId, row.id))
    .orderBy(desc(aiPromptTemplateVersions.version))
    .limit(1);
  await db.insert(aiPromptTemplateVersions).values({
    templateId: row.id,
    version: (latest?.version ?? 0) + 1,
    name: row.name,
    content: row.content,
    createdBy: operatorId,
  });
}

/** 历史版本列表（倒序） */
export async function listPromptTemplateVersions(templateId: number) {
  await ensureManageable(templateId);
  const rows = await db
    .select({
      version: aiPromptTemplateVersions,
      creatorName: sql<string | null>`COALESCE(${users.nickname}, ${users.username})`,
    })
    .from(aiPromptTemplateVersions)
    .leftJoin(users, eq(aiPromptTemplateVersions.createdBy, users.id))
    .where(eq(aiPromptTemplateVersions.templateId, templateId))
    .orderBy(desc(aiPromptTemplateVersions.version));
  return rows.map((r) => ({
    id: r.version.id,
    templateId: r.version.templateId,
    version: r.version.version,
    name: r.version.name,
    content: r.version.content,
    createdBy: r.version.createdBy,
    creatorName: r.creatorName,
    createdAt: formatDateTime(r.version.createdAt),
  }));
}

/** 恢复到指定历史版本（当前内容先快照留档，再回写历史内容） */
export async function restorePromptTemplateVersion(templateId: number, versionId: number) {
  const user = currentUser();
  const existing = await ensureManageable(templateId);
  const [ver] = await db
    .select()
    .from(aiPromptTemplateVersions)
    .where(and(eq(aiPromptTemplateVersions.id, versionId), eq(aiPromptTemplateVersions.templateId, templateId)));
  requireRow(ver, '历史版本不存在');
  await snapshotTemplateVersion(existing, user.userId);
  const [row] = await db
    .update(aiPromptTemplates)
    .set({ content: ver.content })
    .where(eq(aiPromptTemplates.id, templateId))
    .returning();
  return mapTemplate(row);
}

export async function deletePromptTemplate(id: number) {
  const existing = await ensureManageable(id);
  if (existing.isBuiltin) throw new HTTPException(400, { message: '内置预设模板不可删除' });
  await db.delete(aiPromptTemplates).where(eq(aiPromptTemplates.id, id));
}

/**
 * 记录模板被应用为对话角色一次（当前用户可见的启用模板）。
 */
export async function incrementPromptUsage(id: number) {
  const [row] = await db
    .select()
    .from(aiPromptTemplates)
    .where(and(eq(aiPromptTemplates.id, id), eq(aiPromptTemplates.isEnabled, true), visibilityCond()));
  requireRow(row, '提示词模板不存在');
  await db
    .update(aiPromptTemplates)
    .set({ usageCount: sql`${aiPromptTemplates.usageCount} + 1` })
    .where(eq(aiPromptTemplates.id, id));
}
