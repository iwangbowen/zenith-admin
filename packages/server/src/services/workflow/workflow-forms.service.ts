import { workflowFormContract } from '@zenith/shared/workflow';
import type { QueryOutputOf } from '@zenith/shared/core';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../db';
import { workflowForms, workflowDefinitions } from '../../db/schema';
import { HTTPException } from 'hono/http-exception';
import { currentUser } from '../../lib/context';
import { exactTenantCondition, tenantCondition, getCreateTenantId } from '../../lib/tenant';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import { pageOffset } from '../../lib/pagination';
import { formatTimestamps } from '../../lib/datetime';
import { buildListResult } from '../../lib/list-query';
import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { renameWorkflowFormFieldKeys } from '@zenith/shared/workflow';
import type {
  CreateWorkflowFormInput,
  UpdateWorkflowFormInput,
  WorkflowFlowData,
  WorkflowFormField,
  WorkflowFormSchema,
  WorkflowFormSettings,
  WorkflowFormStatus,
} from '@zenith/shared/workflow';
import type { DbExecutor, DbTransaction } from '../../db/types';

// ─── 数据映射 ─────────────────────────────────────────────────────────────────

type FormRow = typeof workflowForms.$inferSelect & {
  category?: { name: string | null } | null;
  createdByUser?: { nickname: string | null } | null;
};

export function mapForm(row: FormRow, usageCount?: number) {
  return {
    id: row.id,
    name: row.name,
    code: row.code ?? null,
    description: row.description ?? null,
    categoryId: row.categoryId ?? null,
    categoryName: row.category?.name ?? null,
    schema: (row.schema ?? null) as WorkflowFormSchema | null,
    status: row.status as WorkflowFormStatus,
    revision: row.revision,
    usageCount,
    tenantId: row.tenantId,
    createdBy: row.createdBy ?? null,
    updatedBy: row.updatedBy ?? null,
    createdByName: row.createdByUser?.nickname ?? null,
    ...formatTimestamps(row),
  };
}

function findForm(id: number) {
  return buildWhere(eq(workflowForms.id, id), tenantCondition(workflowForms, currentUser()));
}

export async function ensureFormExists(id: number) {
  return requireFirstRow(db.select().from(workflowForms).where(findForm(id)).limit(1), '表单不存在');
}

/** 读取流程定义所属租户的表单，供预览、发布和实例快照使用。 */
export async function loadDefinitionForm(
  formId: number | null | undefined,
  tenantId: number | null,
  executor: DbExecutor = db,
) {
  if (!formId) return null;
  const [row] = await executor
    .select({ schema: workflowForms.schema, name: workflowForms.name, status: workflowForms.status })
    .from(workflowForms)
    .where(and(eq(workflowForms.id, formId), exactTenantCondition(workflowForms.tenantId, tenantId)))
    .limit(1);
  return row ?? null;
}

/** 解析同租户表单字段及设置。 */
export async function resolveFormSnapshot(
  formId: number | null | undefined,
  tenantId: number | null,
  executor: DbExecutor = db,
): Promise<{ fields: WorkflowFormField[]; settings?: WorkflowFormSettings; name: string } | null> {
  const row = await loadDefinitionForm(formId, tenantId, executor);
  return definitionFormSnapshot(row);
}

export function definitionFormSnapshot(row: Pick<typeof workflowForms.$inferSelect, 'name' | 'schema'> | null) {
  if (!row) return null;
  const schema = (row.schema ?? null) as WorkflowFormSchema | null;
  return { fields: schema?.fields ?? [], settings: schema?.settings, name: row.name };
}

// ─── 业务逻辑 ─────────────────────────────────────────────────────────────────

async function countUsage(formIds: number[]): Promise<Map<number, number>> {
  const map = new Map<number, number>();
  if (formIds.length === 0) return map;
  const rows = await db
    .select({ formId: workflowDefinitions.formId, count: sql<number>`count(*)::int` })
    .from(workflowDefinitions)
    .where(inArray(workflowDefinitions.formId, formIds))
    .groupBy(workflowDefinitions.formId);
  for (const r of rows) {
    if (r.formId != null) map.set(r.formId, Number(r.count));
  }
  return map;
}

export async function listWorkflowForms(query: QueryOutputOf<typeof workflowFormContract.list>) {
  const { page, pageSize, keyword, status, categoryId } = query;
  const where = buildWhere(
    tenantCondition(workflowForms, currentUser()),
    keywordCondition(keyword, [workflowForms.name]),
    status ? eq(workflowForms.status, status) : undefined,
    categoryId ? eq(workflowForms.categoryId, categoryId) : undefined,
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(workflowForms, where),
    rows: async () => {
      const rows = await db.query.workflowForms.findMany({
        where,
        with: {
          category: { columns: { name: true } },
          createdByUser: { columns: { nickname: true } },
        },
        orderBy: query.sortBy
          ? [
              sql`${query.sortOrder === 'asc' ? asc(workflowForms[query.sortBy]) : desc(workflowForms[query.sortBy])} nulls last`,
              desc(workflowForms.id),
            ]
          : desc(workflowForms.id),
        limit: pageSize,
        offset: pageOffset(page, pageSize),
      });
      const usage = await countUsage(rows.map((r) => r.id));
      return rows.map((r) => mapForm(r, usage.get(r.id) ?? 0));
    },
  });
}

/** 流程设计器下拉选用：仅启用的表单，最小字段 */
export async function listEnabledWorkflowForms() {
  const rows = await db.query.workflowForms.findMany({
    where: buildWhere(eq(workflowForms.status, 'enabled'), tenantCondition(workflowForms, currentUser())),
    with: { category: { columns: { name: true } } },
    orderBy: [asc(workflowForms.name), desc(workflowForms.id)],
  });
  return rows.map((r) => mapForm(r));
}

export async function getWorkflowForm(id: number) {
  const row = requireRow(
    await db.query.workflowForms.findFirst({
      where: findForm(id),
      with: {
        category: { columns: { name: true } },
        createdByUser: { columns: { nickname: true } },
      },
    }),
    '表单不存在',
  );
  const usage = await db.$count(workflowDefinitions, eq(workflowDefinitions.formId, id));
  return mapForm(row, usage);
}

export async function createWorkflowForm(input: CreateWorkflowFormInput) {
  try {
    const [row] = await db
      .insert(workflowForms)
      .values({
        name: input.name,
        code: input.code ?? null,
        description: input.description ?? null,
        categoryId: input.categoryId ?? null,
        schema: input.schema ?? null,
        status: input.status ?? 'enabled',
        tenantId: getCreateTenantId(currentUser()),
      })
      .returning();
    return mapForm(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '表单编码已存在');
  }
}

/** 复制表单：以源表单为模板创建新表单，名称追加「副本」，标识置空避免唯一冲突。 */
export async function duplicateWorkflowForm(id: number) {
  const src = await ensureFormExists(id);
  const [row] = await db
    .insert(workflowForms)
    .values({
      name: `${src.name} 副本`,
      code: null,
      description: src.description ?? null,
      categoryId: src.categoryId ?? null,
      schema: src.schema ?? null,
      status: src.status,
      tenantId: getCreateTenantId(currentUser()),
    })
    .returning();
  return getWorkflowForm(row.id);
}

/** 表单字段 key 重命名的级联：重写引用该表单的所有流程定义 flowData（分支条件/字段权限/触发器模板等） */
async function cascadeRenamedKeys(tx: DbTransaction, formId: number, renames: Record<string, string>): Promise<void> {
  const defs = await tx
    .select({ id: workflowDefinitions.id, flowData: workflowDefinitions.flowData })
    .from(workflowDefinitions)
    .where(eq(workflowDefinitions.formId, formId));
  for (const def of defs) {
    const flowData = def.flowData as WorkflowFlowData | null;
    if (!flowData) continue;
    const next = renameWorkflowFormFieldKeys(flowData, renames);
    if (next !== flowData) {
      await tx.update(workflowDefinitions).set({ flowData: next }).where(eq(workflowDefinitions.id, def.id));
    }
  }
}

export async function updateWorkflowForm(id: number, input: UpdateWorkflowFormInput) {
  const existing = await ensureFormExists(id);
  if (input.expectedRevision != null && existing.revision !== input.expectedRevision) {
    throw new HTTPException(409, { message: '表单已被其他人更新，请刷新后重试' });
  }
  // 乐观锁：携带 expectedRevision 时按版本条件更新，冲突返回 409
  const where = buildWhere(
    eq(workflowForms.id, id),
    tenantCondition(workflowForms, currentUser()),
    input.expectedRevision != null ? eq(workflowForms.revision, input.expectedRevision) : undefined,
  );
  try {
    const patch: Partial<typeof workflowForms.$inferInsert> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.code !== undefined) patch.code = input.code;
    if (input.description !== undefined) patch.description = input.description;
    if (input.categoryId !== undefined) patch.categoryId = input.categoryId;
    if (input.schema !== undefined) patch.schema = input.schema;
    if (input.status !== undefined) patch.status = input.status;
    const renames = Object.fromEntries(Object.entries(input.renamedKeys ?? {}).filter(([o, n]) => o && n && o !== n));
    const row = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(workflowForms)
        .set({ ...patch, revision: sql`${workflowForms.revision} + 1` })
        .where(where)
        .returning();
      if (!updated) {
        throw new HTTPException(409, { message: '表单已被其他人更新，请刷新后重试' });
      }
      if (Object.keys(renames).length > 0) await cascadeRenamedKeys(tx, id, renames);
      return updated;
    });
    return mapForm(row);
  } catch (err) {
    if (err instanceof HTTPException) throw err;
    rethrowPgUniqueViolation(err, '表单编码已存在');
  }
}

export async function deleteWorkflowForm(id: number): Promise<void> {
  await ensureFormExists(id);
  const used = await db.$count(workflowDefinitions, eq(workflowDefinitions.formId, id));
  if (used > 0) throw new HTTPException(400, { message: '该表单已被流程引用，无法删除' });
  await db.delete(workflowForms).where(findForm(id));
}
