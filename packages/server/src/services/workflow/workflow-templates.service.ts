import { normalizeDefinitionFlowData } from '../../lib/workflow-flow-normalize';
import { asc, desc, eq } from 'drizzle-orm';
import { db } from '../../db';
import { workflowTemplates, workflowDefinitions, workflowForms } from '../../db/schema';
import { HTTPException } from 'hono/http-exception';
import { currentUser } from '../../lib/context';
import { tenantCondition, getCreateTenantId } from '../../lib/tenant';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import {
  workflowTemplateSchema,
  type WorkflowTemplate,
  type WorkflowFlowData,
  type WorkflowFormSchema,
  type CreateWorkflowTemplateInput,
  type UpdateWorkflowTemplateInput,
  type SaveAsTemplateInput,
} from '@zenith/shared/workflow';
import { createDefinition } from './workflow-definitions.service';
import { createWorkflowForm } from './workflow-forms.service';
import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { buildWhere } from '../../lib/where-helpers';
import { pickEntity } from '../../lib/entity-map';

type TemplateRow = typeof workflowTemplates.$inferSelect;

export function mapTemplate(row: TemplateRow): WorkflowTemplate {
  return pickEntity(workflowTemplateSchema, row, {
    flowData: (row.flowData ?? null) as WorkflowFlowData | null,
    formSchema: (row.formSchema ?? null) as WorkflowFormSchema | null,
  });
}

async function ensureTemplate(id: number): Promise<TemplateRow> {
  return requireFirstRow(
    db
      .select()
      .from(workflowTemplates)
      .where(buildWhere(eq(workflowTemplates.id, id), tenantCondition(workflowTemplates, currentUser())))
      .limit(1),
    '模板不存在',
  );
}

export async function listWorkflowTemplates(): Promise<WorkflowTemplate[]> {
  const tc = tenantCondition(workflowTemplates, currentUser());
  const rows = await db
    .select()
    .from(workflowTemplates)
    .where(tc)
    .orderBy(desc(workflowTemplates.builtin), asc(workflowTemplates.sort), desc(workflowTemplates.id));
  return rows.map(mapTemplate);
}

/** 当前租户可见的模板；不存在 404 */
export async function getWorkflowTemplate(id: number): Promise<WorkflowTemplate> {
  return mapTemplate(await ensureTemplate(id));
}

export async function createWorkflowTemplate(input: CreateWorkflowTemplateInput): Promise<WorkflowTemplate> {
  try {
    const [row] = await db
      .insert(workflowTemplates)
      .values({
        name: input.name,
        code: input.code ?? null,
        description: input.description ?? null,
        categoryName: input.categoryName ?? null,
        icon: input.icon ?? null,
        color: input.color ?? null,
        flowData: normalizeDefinitionFlowData(input.flowData),
        formSchema: input.formSchema ?? null,
        sort: input.sort ?? 0,
        builtin: false,
        tenantId: getCreateTenantId(currentUser()),
      })
      .returning();
    return mapTemplate(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '模板编码已存在');
  }
}

export async function updateWorkflowTemplate(
  id: number,
  input: UpdateWorkflowTemplateInput,
): Promise<WorkflowTemplate> {
  await ensureTemplate(id);
  const patch: Partial<typeof workflowTemplates.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.code !== undefined) patch.code = input.code ?? null;
  if (input.description !== undefined) patch.description = input.description ?? null;
  if (input.categoryName !== undefined) patch.categoryName = input.categoryName ?? null;
  if (input.icon !== undefined) patch.icon = input.icon ?? null;
  if (input.color !== undefined) patch.color = input.color ?? null;
  if (input.flowData !== undefined) patch.flowData = normalizeDefinitionFlowData(input.flowData);
  if (input.formSchema !== undefined) patch.formSchema = input.formSchema ?? null;
  if (input.sort !== undefined) patch.sort = input.sort;
  try {
    const [row] = await db.update(workflowTemplates).set(patch).where(eq(workflowTemplates.id, id)).returning();
    return mapTemplate(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '模板编码已存在');
  }
}

export async function deleteWorkflowTemplate(id: number): Promise<void> {
  const row = await ensureTemplate(id);
  if (row.builtin) throw new HTTPException(400, { message: '系统内置模板不可删除' });
  await db.delete(workflowTemplates).where(eq(workflowTemplates.id, id));
}

/** 从模板克隆出一个新的流程定义（草稿）；若模板含表单则同时创建表单并绑定 */
export async function cloneTemplateToDefinition(
  templateId: number,
  input: { name?: string; description?: string | null; categoryId?: number | null } = {},
) {
  const tpl = await ensureTemplate(templateId);
  let formId: number | null = null;
  const formSchema = tpl.formSchema as WorkflowFormSchema | null;
  if (formSchema && Array.isArray(formSchema.fields) && formSchema.fields.length > 0) {
    const form = await createWorkflowForm({ name: `${tpl.name}表单`, schema: formSchema });
    formId = form.id;
  }
  return createDefinition({
    name: input.name?.trim() || tpl.name,
    description: input.description !== undefined ? input.description?.trim() || null : (tpl.description ?? null),
    categoryId: input.categoryId ?? null,
    flowData: tpl.flowData ?? null,
    formId,
    status: 'draft',
  });
}

/** 将现有流程定义另存为模板 */
export async function saveAsTemplate(input: SaveAsTemplateInput): Promise<WorkflowTemplate> {
  const user = currentUser();
  const [def] = await db
    .select()
    .from(workflowDefinitions)
    .where(buildWhere(eq(workflowDefinitions.id, input.definitionId), tenantCondition(workflowDefinitions, user)))
    .limit(1);
  requireRow(def, '流程定义不存在');
  if (def.formType !== 'designer') {
    throw new HTTPException(400, {
      message: '模板库暂仅支持表单库设计器流程；自定义业务表单或业务系统主导流程请使用复制流程或导出导入复用',
    });
  }
  let formSchema: unknown = null;
  if (def.formId) {
    const [form] = await db
      .select({ schema: workflowForms.schema })
      .from(workflowForms)
      .where(eq(workflowForms.id, def.formId))
      .limit(1);
    formSchema = form?.schema ?? null;
  }
  try {
    const [row] = await db
      .insert(workflowTemplates)
      .values({
        name: input.name,
        code: input.code ?? null,
        description: input.description ?? def.description ?? null,
        categoryName: null,
        icon: input.icon ?? null,
        color: input.color ?? null,
        flowData: normalizeDefinitionFlowData(def.flowData),
        formSchema,
        sort: 0,
        builtin: false,
        tenantId: getCreateTenantId(user),
      })
      .returning();
    return mapTemplate(row);
  } catch (err) {
    rethrowPgUniqueViolation(err, '模板编码已存在');
  }
}
