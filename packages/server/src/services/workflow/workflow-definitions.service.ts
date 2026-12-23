import { pinWorkflowNumbering } from './workflow-numbering.service';
import { workflowDefinitionContract } from '@zenith/shared/workflow';
import type { QueryOutputOf } from '@zenith/shared/core';
import { getWorkflowDefinitionBusinessAdapter } from '../../lib/workflow-business';
import {
  workflowDefinitions,
  workflowDefinitionVersions,
  workflowForms,
  workflowCategories,
  workflowInstances,
  users,
  userRoles,
} from '../../db/schema';
import { formatDateTime, formatTimestamps } from '../../lib/datetime';
import type { WorkflowFormSchema, WorkflowCustomFormConfig, WorkflowFormType } from '@zenith/shared/workflow';

// ─── 数据映射 ─────────────────────────────────────────────────────────────────

export function mapDefinition(
  row: typeof workflowDefinitions.$inferSelect & {
    category?: { name: string | null; color: string | null; icon: string | null } | null;
    form?: { name: string | null; schema: unknown; tenantId: number | null } | null;
    printTemplate?: { name: string } | null;
  },
  createdByName?: string | null,
) {
  const design = getWorkflowDefinitionBusinessAdapter({
    formType: row.formType ?? 'designer',
    customForm: row.customForm as WorkflowCustomFormConfig | null,
  })?.definitionDesign;
  const initiatorScopeIds = Array.isArray(row.initiatorScopeIds)
    ? row.initiatorScopeIds.map(Number).filter((v) => Number.isInteger(v) && v > 0)
    : null;
  const form = row.form?.tenantId === row.tenantId ? row.form : null;
  const formSchema = (form?.schema ?? null) as WorkflowFormSchema | null;
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    categoryId: row.categoryId ?? null,
    initiatorScopeType: (row.initiatorScopeType ?? 'all') as 'all' | 'users' | 'departments' | 'roles',
    initiatorScopeIds,
    categoryName: row.category?.name ?? null,
    categoryColor: row.category?.color ?? null,
    categoryIcon: row.category?.icon ?? null,
    flowData: design
      ? design.normalizeFlow(sanitizeFlowDataForRead(row.flowData))
      : sanitizeFlowDataForRead(row.flowData),
    ...(design ? { designPolicy: { description: design.description, lockedSettings: design.lockedSettings } } : {}),
    formId: row.formId ?? null,
    formName: form?.name ?? null,
    formFields: formSchema?.fields ?? null,
    formSettings: formSchema?.settings ?? null,
    formType: (row.formType ?? 'designer') as WorkflowFormType,
    customForm: (row.customForm ?? null) as WorkflowCustomFormConfig | null,
    printTemplateId: row.printTemplateId ?? null,
    printTemplateName: row.printTemplate?.name ?? null,
    status: row.status,
    version: row.version,
    tenantId: row.tenantId,
    createdBy: row.createdBy ?? null,
    updatedBy: row.updatedBy ?? null,
    createdByName: createdByName ?? null,
    ...formatTimestamps(row),
  };
}

export function mapDefinitionVersion(
  row: typeof workflowDefinitionVersions.$inferSelect,
  publishedByName?: string | null,
  form?: { name: string | null; schema: unknown } | null,
) {
  const formSchema = (form?.schema ?? null) as WorkflowFormSchema | null;
  return {
    id: row.id,
    definitionId: row.definitionId,
    version: row.version,
    name: row.name,
    description: row.description,
    flowData: sanitizeFlowDataForRead(row.flowData),
    formId: row.formId ?? null,
    formName: form?.name ?? null,
    formFields: formSchema?.fields ?? null,
    formType: (row.formType ?? 'designer') as WorkflowFormType,
    customForm: (row.customForm ?? null) as WorkflowCustomFormConfig | null,
    publishedAt: formatDateTime(row.publishedAt),
    publishedBy: row.publishedBy ?? null,
    publishedByName: publishedByName ?? null,
    tenantId: row.tenantId,
  };
}

// ─── 业务逻辑 ─────────────────────────────────────────────────────────────────
import { asc, eq, and, desc, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { db } from '../../db';
import { pageOffset } from '../../lib/pagination';
import { exactTenantCondition, tenantCondition, getCreateTenantId } from '../../lib/tenant';
import { buildListResult } from '../../lib/list-query';
import { requireRow } from '../../lib/db-assert';
import {
  applyFlowAssigneeNames,
  collectFlowAssigneeIds,
  normalizeDefinitionFlowData,
  sanitizeFlowDataForRead,
} from '../../lib/workflow-flow-normalize';
import { analyzeWorkflowHealth } from '../../lib/workflow-health';
import { buildVersionDiff } from '../../lib/workflow-version-diff';
import type { WorkflowFlowData } from '@zenith/shared/workflow';
import { WORKFLOW_SCHEMA_VERSION, collectReferencedFormFieldKeys } from '@zenith/shared/workflow';
import { HTTPException } from 'hono/http-exception';
import { currentUser } from '../../lib/context';
import type { DbExecutor } from '../../db/types';
import { loadDefinitionForm } from './workflow-forms.service';
import { loadEntityPrintTemplate } from '../report/report-print.service';

export type WorkflowDefinitionStatus = 'draft' | 'published' | 'disabled';
type WorkflowInitiatorScopeType = 'all' | 'users' | 'departments' | 'roles';

function hasBusinessFormConfig(formType: WorkflowFormType): formType is 'custom' | 'external' {
  return formType === 'custom' || formType === 'external';
}

function validateBusinessFormConfigForPublish(formType: WorkflowFormType, customForm: unknown): void {
  if (formType === 'custom') {
    const cf = customForm as WorkflowCustomFormConfig | null;
    if (!cf?.createComponent?.trim()) {
      throw new HTTPException(400, { message: '请先在「表单」步骤配置自定义业务表单的创建页组件路径' });
    }
  } else if (formType === 'external') {
    const cf = customForm as WorkflowCustomFormConfig | null;
    if (!cf?.viewComponent?.trim()) {
      throw new HTTPException(400, { message: '请先在「表单」步骤配置业务系统主导流程的审批查看页组件路径' });
    }
  }
}

function normalizeScopeIds(ids: unknown): number[] {
  if (!Array.isArray(ids)) return [];
  return ids.map(Number).filter((v) => Number.isInteger(v) && v > 0);
}

/**
 * 写入 flowData 前的唯一收口：canonical graph 契约校验
 * + 补写指定成员姓名（画布卡片与审批链路只读 assigneeNames，否则会显示「请选择成员」）。
 */
async function normalizeFlowDataForWrite(flowData: unknown): Promise<WorkflowFlowData | null> {
  if (flowData == null) return null;
  const canonical = normalizeDefinitionFlowData(flowData);
  const ids = collectFlowAssigneeIds(canonical);
  const nameById = new Map<number, string>();
  if (ids.length > 0) {
    const rows = await db
      .select({ id: users.id, nickname: users.nickname, username: users.username })
      .from(users)
      .where(inArray(users.id, ids));
    for (const r of rows) nameById.set(r.id, r.nickname || r.username || `用户#${r.id}`);
  }
  return applyFlowAssigneeNames(canonical, nameById) as WorkflowFlowData;
}

function canUserInitiateByScope(
  definition: typeof workflowDefinitions.$inferSelect,
  me: { userId: number; departmentId: number | null; roleIds: number[] },
): boolean {
  const scopeType = (definition.initiatorScopeType ?? 'all') as WorkflowInitiatorScopeType;
  const ids = normalizeScopeIds(definition.initiatorScopeIds);
  if (scopeType === 'all') return true;
  if (ids.length === 0) return false;
  if (scopeType === 'users') return ids.includes(me.userId);
  if (scopeType === 'departments') return me.departmentId != null && ids.includes(me.departmentId);
  if (scopeType === 'roles') return me.roleIds.some((id) => ids.includes(id));
  return false;
}

export async function listDefinitions(query: QueryOutputOf<typeof workflowDefinitionContract.list>) {
  const user = currentUser();
  const { page, pageSize, keyword, status, formType, categoryId } = query;
  const where = buildWhere(
    tenantCondition(workflowDefinitions, user),
    keywordCondition(keyword, [workflowDefinitions.name]),
    status ? eq(workflowDefinitions.status, status) : undefined,
    formType ? eq(workflowDefinitions.formType, formType) : undefined,
    categoryId ? eq(workflowDefinitions.categoryId, categoryId) : undefined,
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(workflowDefinitions, where),
    rows: () =>
      db.query.workflowDefinitions.findMany({
        where,
        with: {
          createdByUser: { columns: { nickname: true } },
          category: { columns: { name: true, color: true, icon: true } },
          form: { columns: { name: true, schema: true, tenantId: true } },
        },
        orderBy: query.sortBy
          ? [
              sql`${query.sortOrder === 'asc' ? asc(workflowDefinitions[query.sortBy]) : desc(workflowDefinitions[query.sortBy])} nulls last`,
              desc(workflowDefinitions.id),
            ]
          : desc(workflowDefinitions.id),
        limit: pageSize,
        offset: pageOffset(page, pageSize),
      }),
    map: (r) => mapDefinition(r, r.createdByUser?.nickname ?? null),
  });
}

export async function listPublishedDefinitions() {
  const user = currentUser();
  const [rows, me, roleRows] = await Promise.all([
    db.query.workflowDefinitions.findMany({
      where: buildWhere(
        eq(workflowDefinitions.status, 'published'),
        ne(workflowDefinitions.formType, 'external'),
        tenantCondition(workflowDefinitions, user),
      ),
      with: {
        category: { columns: { name: true, color: true, icon: true } },
        form: { columns: { name: true, schema: true, tenantId: true } },
      },
      orderBy: desc(workflowDefinitions.updatedAt),
    }),
    db.select({ departmentId: users.departmentId }).from(users).where(eq(users.id, user.userId)).limit(1),
    db.select({ roleId: userRoles.roleId }).from(userRoles).where(eq(userRoles.userId, user.userId)),
  ]);
  const roleIds = roleRows.map((r) => r.roleId);
  const meInfo = {
    userId: user.userId,
    departmentId: me[0]?.departmentId ?? null,
    roleIds,
  };
  const filtered = rows.filter((r) => canUserInitiateByScope(r, meInfo));
  return filtered.map((r) => mapDefinition(r));
}

/** 管理与设计使用的定义选项；不按发起权限、发布状态或表单类型排除。 */
export async function listDefinitionOptions() {
  return db.query.workflowDefinitions.findMany({
    columns: { id: true, name: true, status: true, formType: true },
    where: tenantCondition(workflowDefinitions, currentUser()),
    orderBy: desc(workflowDefinitions.id),
  });
}

function findDefinition(id: number) {
  return buildWhere(eq(workflowDefinitions.id, id), tenantCondition(workflowDefinitions, currentUser()));
}

/** 批量操作候选范围：给定 id 集合 ∩ 状态条件 ∩ 当前租户可见 */
function batchDefinitionsWhere(ids: number[], statusCondition: SQL) {
  return buildWhere(
    inArray(workflowDefinitions.id, ids),
    statusCondition,
    tenantCondition(workflowDefinitions, currentUser()),
  );
}

export async function getDefinition(id: number) {
  const where = findDefinition(id);
  const row = requireRow(
    await db.query.workflowDefinitions.findFirst({
      where,
      with: {
        createdByUser: { columns: { nickname: true } },
        category: { columns: { name: true, color: true, icon: true } },
        form: { columns: { name: true, schema: true, tenantId: true } },
        printTemplate: { columns: { name: true } },
      },
    }),
    '流程定义不存在',
  );
  return mapDefinition(row, row.createdByUser?.nickname ?? null);
}

/** 审批单打印模板必须是本租户可用的 workflow_instance 实体模板（null = 解除绑定，按表单自动生成） */
async function ensurePrintTemplateBindable(
  templateId: number | null | undefined,
  tenantId: number | null,
): Promise<void> {
  if (templateId == null) return;
  await loadEntityPrintTemplate(templateId, { entityKind: 'workflow_instance', tenantId });
}

export async function createDefinition(data: {
  name: string;
  description?: string | null;
  categoryId?: number | null;
  initiatorScopeType?: WorkflowInitiatorScopeType;
  initiatorScopeIds?: number[] | null;
  flowData?: unknown;
  formId?: number | null;
  formType?: WorkflowFormType;
  customForm?: WorkflowCustomFormConfig | null;
  printTemplateId?: number | null;
  status?: WorkflowDefinitionStatus;
}) {
  const user = currentUser();
  const scopeType = data.initiatorScopeType ?? 'all';
  const scopeIds = scopeType === 'all' ? null : normalizeScopeIds(data.initiatorScopeIds);
  const formType = data.formType ?? 'designer';
  const tenantId = getCreateTenantId(user);
  if (formType === 'designer' && data.formId != null) {
    requireRow(await loadDefinitionForm(data.formId, tenantId), '表单不存在');
  }
  await ensurePrintTemplateBindable(data.printTemplateId, tenantId);
  // 禁止经 create 直接发布：发布必须走 publishDefinition（含 validateFlowData 校验与版本快照）
  const initialStatus = (data.status ?? 'draft') === 'published' ? 'draft' : (data.status ?? 'draft');
  const [row] = await db
    .insert(workflowDefinitions)
    .values({
      name: data.name,
      description: data.description ?? null,
      categoryId: data.categoryId ?? null,
      initiatorScopeType: scopeType,
      initiatorScopeIds: scopeIds,
      flowData: await normalizeFlowDataForWrite(data.flowData),
      formId: formType === 'designer' ? (data.formId ?? null) : null,
      formType,
      customForm: hasBusinessFormConfig(formType) ? (data.customForm ?? null) : null,
      printTemplateId: data.printTemplateId ?? null,
      status: initialStatus,
      tenantId,
    })
    .returning();
  return getDefinition(row.id);
}

export async function updateDefinition(
  id: number,
  data: Partial<{
    name: string;
    description: string | null;
    categoryId: number | null;
    initiatorScopeType: WorkflowInitiatorScopeType;
    initiatorScopeIds: number[] | null;
    flowData: unknown;
    formId: number | null;
    formType: WorkflowFormType;
    customForm: WorkflowCustomFormConfig | null;
    printTemplateId: number | null;
    status: WorkflowDefinitionStatus;
  }>,
) {
  const where = findDefinition(id);
  const [existing] = await db.select().from(workflowDefinitions).where(where).limit(1);
  requireRow(existing, '流程定义不存在');
  if (data.printTemplateId !== undefined)
    await ensurePrintTemplateBindable(data.printTemplateId, existing.tenantId ?? null);
  // 解析最终的表单类型（本次更新值优先，否则取库中现值），用于条件写入两类表单字段
  const nextFormType = (data.formType ?? existing.formType ?? 'designer') as WorkflowFormType;
  if (nextFormType === 'designer' && data.formId != null) {
    requireRow(await loadDefinitionForm(data.formId, existing.tenantId), '表单不存在');
  }
  const updateData: Record<string, unknown> = { ...data };
  if (data.flowData !== undefined) {
    const design = getWorkflowDefinitionBusinessAdapter({
      formType: nextFormType,
      customForm:
        data.customForm === undefined ? (existing.customForm as WorkflowCustomFormConfig | null) : data.customForm,
    })?.definitionDesign;
    updateData.flowData = await normalizeFlowDataForWrite(
      design ? design.normalizeFlow(data.flowData as WorkflowFlowData | null) : data.flowData,
    );
  }
  if (data.formType !== undefined) updateData.formType = data.formType;
  // 切到业务表单时清空表单库引用；切到设计器表单时清空业务表单配置，避免脏数据
  if (hasBusinessFormConfig(nextFormType)) {
    updateData.formId = null;
    if (data.customForm !== undefined) updateData.customForm = data.customForm;
    else if (data.formType !== undefined) updateData.customForm = existing.customForm ?? null;
  } else {
    updateData.customForm = null;
    if (data.formId !== undefined) updateData.formId = data.formId;
  }
  // 禁止经 update 直接发布：发布必须走 publishDefinition（含校验与版本快照），避免绕过校验上线无效流程
  if (updateData.status === 'published') updateData.status = 'draft';
  if (data.initiatorScopeType !== undefined) {
    const scopeType = data.initiatorScopeType;
    updateData.initiatorScopeType = scopeType;
    updateData.initiatorScopeIds = scopeType === 'all' ? null : normalizeScopeIds(data.initiatorScopeIds);
  } else if (data.initiatorScopeIds !== undefined) {
    const currentType = (existing.initiatorScopeType ?? 'all') as WorkflowInitiatorScopeType;
    updateData.initiatorScopeIds = currentType === 'all' ? null : normalizeScopeIds(data.initiatorScopeIds);
  }
  // 已发布/已禁用的流程被修改后自动回到草稿，需重新发布（禁用态直接改内容再启用会绕过发布门禁）
  if ((existing.status === 'published' || existing.status === 'disabled') && data.status === undefined) {
    updateData.status = 'draft';
  }
  const [updated] = await db
    .update(workflowDefinitions)
    .set(updateData as Partial<typeof workflowDefinitions.$inferInsert>)
    .where(where)
    .returning();
  return getDefinition(requireRow(updated, '流程定义不存在').id);
}

/** 发布前校验：结构体检硬门禁 + 表单绑定/业务表单配置完整性（publish / enable 共用） */
async function assertPublishable(def: typeof workflowDefinitions.$inferSelect, executor: DbExecutor = db) {
  const flowData = def.flowData as WorkflowFlowData | null;
  if (!flowData?.nodes) throw new HTTPException(400, { message: '请先在设计器中设计流程' });
  // designer 表单门禁：流程引用了表单字段却未绑定表单（分支条件/审批人字段等运行时必然解析失败）→ 阻断；
  // 绑定的表单已被停用/删除 → 阻断，避免发布后发起页无表单可渲染
  const formType = (def.formType ?? 'designer') as WorkflowFormType;
  const form = formType === 'designer' ? await loadDefinitionForm(def.formId, def.tenantId, executor) : null;
  if (formType === 'designer') {
    if (def.formId == null) {
      const referenced = [...collectReferencedFormFieldKeys(flowData)];
      if (referenced.length > 0) {
        const head = referenced.slice(0, 5).join('、');
        const suffix = referenced.length > 5 ? ` 等 ${referenced.length} 个字段` : '';
        throw new HTTPException(400, {
          message: `流程的分支条件/审批人配置引用了表单字段（${head}${suffix}），但未绑定表单，请先在「表单」步骤选择表单`,
        });
      }
    } else {
      const boundForm = requireRow(form, '绑定的表单不存在，请在「表单」步骤重新选择', 400);
      if (boundForm.status === 'disabled') {
        throw new HTTPException(400, { message: `绑定的表单「${boundForm.name}」已停用，请启用该表单或更换后再发布` });
      }
    }
  }
  // 发布前健康硬门禁：结构非法或存在 critical 体检问题（审批人无法解析 / 表达式非法 / 网关无出口等）一律拦截
  const schema = form?.schema as WorkflowFormSchema | null | undefined;
  const knownFields = new Set(schema?.fields.map((f) => f.key).filter((k): k is string => !!k));
  const report = analyzeWorkflowHealth(flowData, knownFields.size > 0 ? knownFields : null);
  const criticals = report.checks.flatMap((c) => c.issues).filter((i) => i.severity === 'critical');
  if (criticals.length > 0) {
    const head = criticals
      .slice(0, 3)
      .map((i) => i.message)
      .join('；');
    const suffix = criticals.length > 3 ? ` 等 ${criticals.length} 项问题` : '';
    throw new HTTPException(400, { message: `发布前体检未通过：${head}${suffix}` });
  }
  validateBusinessFormConfigForPublish(formType, def.customForm);
  return form ? { name: form.name, schema: form.schema } : null;
}

export async function publishDefinition(id: number) {
  const where = findDefinition(id);
  const user = currentUser();
  const updated = await db.transaction(async (tx) => {
    // 行级锁内校验 + 重算版本号：消除锁外校验与锁内快照间的竞争窗口（并发修改导致
    // 校验对象与实际发布内容不一致），同时避免并发发布争用 (definitionId, version) 唯一约束
    const [locked] = await tx.select().from(workflowDefinitions).where(where).for('update').limit(1);
    if (locked) {
      const design = getWorkflowDefinitionBusinessAdapter({
        formType: locked.formType,
        customForm: locked.customForm as WorkflowCustomFormConfig | null,
      })?.definitionDesign;
      if (design) locked.flowData = design.normalizeFlow(locked.flowData as WorkflowFlowData | null);
    }
    requireRow(locked, '流程定义不存在');
    const formSchema = await assertPublishable(locked, tx);
    const flowData = await pinWorkflowNumbering(tx, {
      ...locked,
      customForm: locked.customForm as WorkflowCustomFormConfig | null,
      flowData: locked.flowData as WorkflowFlowData,
    });
    const newVersion = locked.version + 1;
    await tx.insert(workflowDefinitionVersions).values({
      definitionId: locked.id,
      version: newVersion,
      name: locked.name,
      description: locked.description,
      // 发布即冻结当前 canonical graph 快照
      flowData: await normalizeFlowDataForWrite(flowData),
      formId: locked.formId,
      formType: locked.formType,
      customForm: locked.customForm,
      // 冻结表单 schema：表单库后续编辑不影响该版本的历史查看/对比
      formSchema,
      publishedBy: user?.userId ?? null,
      tenantId: locked.tenantId,
    });
    const [u] = await tx
      .update(workflowDefinitions)
      .set({ status: 'published', version: newVersion, flowData })
      .where(where)
      .returning();
    return u;
  });
  return getDefinition(updated.id);
}

export async function listVersions(
  definitionId: number,
  query: QueryOutputOf<typeof workflowDefinitionContract.versions>,
) {
  const { page, pageSize } = query;
  // 校验定义存在 + 租户可见
  const [def] = await db.select().from(workflowDefinitions).where(findDefinition(definitionId)).limit(1);
  requireRow(def, '流程定义不存在');
  const where = and(
    eq(workflowDefinitionVersions.definitionId, definitionId),
    exactTenantCondition(workflowDefinitionVersions.tenantId, def.tenantId),
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(workflowDefinitionVersions, where),
    rows: async () => {
      const rows = await db.query.workflowDefinitionVersions.findMany({
        where,
        with: { publishedByUser: { columns: { nickname: true } } },
        orderBy: desc(workflowDefinitionVersions.version),
        limit: pageSize,
        offset: pageOffset(page, pageSize),
      });
      const formIds = [...new Set(rows.map((r) => r.formId).filter((v): v is number => v != null))];
      const formMap = new Map<number, { name: string | null; schema: unknown }>();
      if (formIds.length > 0) {
        const forms = await db
          .select({ id: workflowForms.id, name: workflowForms.name, schema: workflowForms.schema })
          .from(workflowForms)
          .where(and(inArray(workflowForms.id, formIds), exactTenantCondition(workflowForms.tenantId, def.tenantId)));
        for (const f of forms) formMap.set(f.id, { name: f.name, schema: f.schema });
      }
      return rows.map((r) =>
        mapDefinitionVersion(
          r,
          r.publishedByUser?.nickname ?? null,
          // 优先读发布时冻结的表单快照；历史版本（无快照）回退实时表单库行
          r.formSchema ?? (r.formId != null ? (formMap.get(r.formId) ?? null) : null),
        ),
      );
    },
  });
}

/** 恢复的版本必须与流程定义同租户，并继续引用同租户表单。 */
export async function restoreVersion(definitionId: number, versionId: number) {
  const where = findDefinition(definitionId);
  const [def] = await db.select().from(workflowDefinitions).where(where).limit(1);
  requireRow(def, '流程定义不存在');
  const [ver] = await db
    .select()
    .from(workflowDefinitionVersions)
    .where(
      and(
        eq(workflowDefinitionVersions.id, versionId),
        eq(workflowDefinitionVersions.definitionId, definitionId),
        exactTenantCondition(workflowDefinitionVersions.tenantId, def.tenantId),
      ),
    )
    .limit(1);
  requireRow(ver, '历史版本不存在');
  if (ver.formType === 'designer' && ver.formId !== null) {
    requireRow(await loadDefinitionForm(ver.formId, def.tenantId), '表单不存在');
  }
  const [updated] = await db
    .update(workflowDefinitions)
    .set({
      name: ver.name,
      description: ver.description,
      // 回滚版本也使用当前 canonical graph 契约
      flowData: await normalizeFlowDataForWrite(ver.flowData),
      formId: ver.formId,
      formType: ver.formType,
      customForm: ver.customForm,
      status: 'draft',
    })
    .where(where)
    .returning();
  return getDefinition(updated.id);
}

// ─── G4 复制流程 / G5 导出导入 / G6 版本对比 ──────────────────────────────────

/** G4 复制流程：克隆定义（及其表单）为新草稿 */
export async function duplicateDefinition(id: number) {
  const where = findDefinition(id);
  const src = requireRow(
    await db.query.workflowDefinitions.findFirst({
      where,
      with: { form: { columns: { name: true, description: true, schema: true, tenantId: true } } },
    }),
    '流程定义不存在',
  );
  const user = currentUser();
  const tenantId = getCreateTenantId(user);
  const newId = await db.transaction(async (tx) => {
    let newFormId: number | null = null;
    if (src.formId != null && src.form && src.form.tenantId === src.tenantId) {
      const [newForm] = await tx
        .insert(workflowForms)
        .values({
          name: `${src.form.name ?? '表单'} 副本`,
          code: null,
          description: src.form.description ?? null,
          schema: src.form.schema ?? null,
          status: 'enabled',
          tenantId,
        })
        .returning();
      newFormId = newForm.id;
    }
    const [row] = await tx
      .insert(workflowDefinitions)
      .values({
        name: `${src.name} 副本`,
        description: src.description ?? null,
        categoryId: src.categoryId ?? null,
        initiatorScopeType: src.initiatorScopeType ?? 'all',
        initiatorScopeIds: src.initiatorScopeIds ?? null,
        flowData: await normalizeFlowDataForWrite(src.flowData),
        formId: newFormId,
        formType: src.formType,
        customForm: src.customForm,
        status: 'draft',
        tenantId,
      })
      .returning();
    return row.id;
  });
  return getDefinition(newId);
}

/** G5 导出流程定义为自包含 JSON（含表单 schema） */
export async function exportDefinition(id: number) {
  const row = requireRow(
    await db.query.workflowDefinitions.findFirst({
      where: findDefinition(id),
      with: {
        category: { columns: { name: true } },
        form: { columns: { name: true, description: true, schema: true, tenantId: true } },
      },
    }),
    '流程定义不存在',
  );
  return {
    name: row.name,
    description: row.description ?? null,
    categoryName: row.category?.name ?? null,
    flowData: sanitizeFlowDataForRead(row.flowData),
    formType: (row.formType ?? 'designer') as WorkflowFormType,
    customForm: (row.customForm ?? null) as WorkflowCustomFormConfig | null,
    form:
      row.form && row.form.tenantId === row.tenantId
        ? {
            name: row.form.name ?? '表单',
            description: row.form.description ?? null,
            schema: (row.form.schema ?? null) as WorkflowFormSchema | null,
          }
        : null,
    exportedAt: formatDateTime(new Date()),
    schemaVersion: WORKFLOW_SCHEMA_VERSION,
  };
}

/**
 * 导入时按分类名解析归类：同名分类直接复用，目标环境不存在同名分类则创建一个。
 * 导出 JSON 里的 categoryName 是唯一可携带的分类信息，静默置空会让导入结果丢失
 * 分类归属（表现为「导入后流程落到未分类」），因此缺失时补建。
 */
async function resolveImportedCategoryId(
  tx: DbExecutor,
  categoryName: string,
  user: ReturnType<typeof currentUser>,
): Promise<number | null> {
  const name = categoryName.trim();
  if (!name) return null;
  const [existing] = await tx
    .select({ id: workflowCategories.id })
    .from(workflowCategories)
    .where(buildWhere(eq(workflowCategories.name, name), tenantCondition(workflowCategories, user)))
    .limit(1);
  if (existing) return existing.id;
  const [created] = await tx
    .insert(workflowCategories)
    .values({
      name,
      code: null,
      icon: null,
      color: null,
      sort: 0,
      description: '由流程定义导入自动创建',
      tenantId: getCreateTenantId(user),
    })
    .returning({ id: workflowCategories.id });
  return created.id;
}

/** G5 从导出 JSON 导入为新草稿（分类名同名复用，缺失时自动创建） */
export async function importDefinition(data: {
  name: string;
  description?: string | null;
  categoryName?: string | null;
  flowData?: unknown;
  formType?: WorkflowFormType;
  customForm?: WorkflowCustomFormConfig | null;
  form?: { name: string; description?: string | null; schema?: unknown } | null;
  schemaVersion?: number;
}) {
  const user = currentUser();
  const tenantId = getCreateTenantId(user);
  const formType = data.formType ?? 'designer';
  // 导入使用当前 canonical graph 契约
  const importedFlow = data.flowData ? await normalizeFlowDataForWrite(data.flowData) : null;
  const newId = await db.transaction(async (tx) => {
    const categoryId = data.categoryName ? await resolveImportedCategoryId(tx, data.categoryName, user) : null;
    let newFormId: number | null = null;
    if (formType === 'designer' && data.form) {
      const [newForm] = await tx
        .insert(workflowForms)
        .values({
          name: data.form.name || '导入表单',
          code: null,
          description: data.form.description ?? null,
          schema: (data.form.schema ?? null) as Record<string, unknown> | null,
          status: 'enabled',
          tenantId,
        })
        .returning();
      newFormId = newForm.id;
    }
    const [row] = await tx
      .insert(workflowDefinitions)
      .values({
        name: data.name,
        description: data.description ?? null,
        categoryId,
        flowData: importedFlow,
        formId: newFormId,
        formType,
        customForm: hasBusinessFormConfig(formType) ? (data.customForm ?? null) : null,
        status: 'draft',
        tenantId,
      })
      .returning();
    return row.id;
  });
  return getDefinition(newId);
}

/** G6 版本对比：返回两个版本的快照供前端 diff（leftId/rightId 任一为 0 表示当前草稿） */
export async function diffVersions(definitionId: number, leftId: number, rightId: number) {
  const where = findDefinition(definitionId);
  const [def] = await db.select().from(workflowDefinitions).where(where).limit(1);
  requireRow(def, '流程定义不存在');

  const loadSide = async (versionId: number) => {
    if (versionId === 0) {
      return {
        version: def.version,
        name: def.name,
        label: `当前（v${def.version}）`,
        flowData: def.flowData ?? null,
        publishedAt: null as string | null,
      };
    }
    const [ver] = await db
      .select()
      .from(workflowDefinitionVersions)
      .where(
        and(eq(workflowDefinitionVersions.id, versionId), eq(workflowDefinitionVersions.definitionId, definitionId)),
      )
      .limit(1);
    requireRow(ver, '历史版本不存在');
    return {
      version: ver.version,
      name: ver.name,
      label: `v${ver.version}`,
      flowData: ver.flowData ?? null,
      publishedAt: formatDateTime(ver.publishedAt),
    };
  };

  const [left, right] = await Promise.all([loadSide(leftId), loadSide(rightId)]);
  const { summary, nodeChanges, edgeChanges } = buildVersionDiff(
    left.flowData as WorkflowFlowData | null,
    right.flowData as WorkflowFlowData | null,
  );
  return { left, right, summary, nodeChanges, edgeChanges };
}

export async function disableDefinition(id: number) {
  const where = findDefinition(id);
  const [updated] = await db.update(workflowDefinitions).set({ status: 'disabled' }).where(where).returning();
  return mapDefinition(requireRow(updated, '流程定义不存在'));
}

export async function enableDefinition(id: number) {
  const where = buildWhere(findDefinition(id), eq(workflowDefinitions.status, 'disabled'));
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(workflowDefinitions).where(where).for('update').limit(1);
    requireRow(existing, '流程定义不存在或不处于禁用状态', 400);
    await assertPublishable(existing);
    await pinWorkflowNumbering(
      tx,
      {
        ...existing,
        customForm: existing.customForm as WorkflowCustomFormConfig | null,
        flowData: existing.flowData as WorkflowFlowData,
      },
      true,
    );
    const [updated] = await tx.update(workflowDefinitions).set({ status: 'published' }).where(where).returning();
    return mapDefinition(requireRow(updated, '流程定义不存在或不处于禁用状态', 400));
  });
}

export async function deleteDefinition(id: number) {
  const where = findDefinition(id);
  const [existing] = await db.select().from(workflowDefinitions).where(where).limit(1);
  requireRow(existing, '流程定义不存在');
  if (existing.status === 'published') throw new HTTPException(400, { message: '已发布的流程不能删除，请先禁用' });
  const instanceCount = await db.$count(workflowInstances, eq(workflowInstances.definitionId, id));
  if (instanceCount > 0) {
    throw new HTTPException(400, {
      message: `该流程已存在 ${instanceCount} 条发起实例，无法删除（如需停止发起请使用「禁用」）`,
    });
  }
  await db.delete(workflowDefinitions).where(where);
}

export async function batchDisableDefinitions(ids: number[]) {
  if (!ids.length) return { updated: 0, skipped: 0 };
  const rows = await db
    .update(workflowDefinitions)
    .set({ status: 'disabled' })
    .where(batchDefinitionsWhere(ids, eq(workflowDefinitions.status, 'published')))
    .returning({ id: workflowDefinitions.id });
  return { updated: rows.length, skipped: ids.length - rows.length };
}

export async function batchEnableDefinitions(ids: number[]) {
  let updated = 0;
  for (const id of [...new Set(ids)]) {
    try {
      await enableDefinition(id);
      updated += 1;
    } catch (error) {
      if (!(error instanceof HTTPException)) throw error;
    }
  }
  return { updated, skipped: ids.length - updated };
}

export async function batchDeleteDefinitions(ids: number[]) {
  if (!ids.length) return { deleted: 0, skipped: 0 };
  const candidates = await db
    .select({ id: workflowDefinitions.id })
    .from(workflowDefinitions)
    .where(batchDefinitionsWhere(ids, ne(workflowDefinitions.status, 'published')));
  const candidateIds = candidates.map((row) => row.id);
  if (!candidateIds.length) return { deleted: 0, skipped: ids.length };
  const used = await db
    .selectDistinct({ definitionId: workflowInstances.definitionId })
    .from(workflowInstances)
    .where(inArray(workflowInstances.definitionId, candidateIds));
  const blocked = new Set(used.map((row) => row.definitionId));
  const deletableIds = candidateIds.filter((id) => !blocked.has(id));
  if (deletableIds.length) {
    await db.delete(workflowDefinitions).where(inArray(workflowDefinitions.id, deletableIds));
  }
  return { deleted: deletableIds.length, skipped: ids.length - deletableIds.length };
}

export async function getWorkflowDefinitionBeforeAudit(id: number) {
  const row = await db.query.workflowDefinitions.findFirst({
    where: findDefinition(id),
    with: {
      createdByUser: { columns: { nickname: true } },
      category: { columns: { name: true, color: true, icon: true } },
      form: { columns: { name: true, schema: true, tenantId: true } },
    },
  });
  if (!row) return null;
  return mapDefinition(row, row.createdByUser?.nickname ?? null);
}

export async function getWorkflowDefinitionsBeforeAudit(ids: number[]) {
  if (!ids.length) return [];
  const rows = await db.query.workflowDefinitions.findMany({
    where: buildWhere(inArray(workflowDefinitions.id, ids), tenantCondition(workflowDefinitions, currentUser())),
    with: {
      createdByUser: { columns: { nickname: true } },
      category: { columns: { name: true, color: true, icon: true } },
      form: { columns: { name: true, schema: true, tenantId: true } },
    },
    orderBy: desc(workflowDefinitions.id),
  });
  return rows.map((row) => mapDefinition(row, row.createdByUser?.nickname ?? null));
}
