import { and, eq, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type {
  WorkflowCustomFormConfig,
  WorkflowFlowData,
  WorkflowFormField,
  WorkflowFormType,
  WorkflowInstanceFormSnapshot,
} from '@zenith/shared/workflow';
import {
  getWorkflowNumberingFields,
  resolveWorkflowNumberingMapping,
  resolveWorkflowNumberingParameters,
  validateWorkflowNumberingMapping,
} from '@zenith/shared/workflow';
import {
  compileBusinessNumber,
  getNumberingTemplateBusinessParameters,
  numberingBindingRefSchema,
  validateNumberingParameterMapping,
} from '@zenith/shared/platform';
import { db } from '../../db';
import type { DbTransaction } from '../../db/types';
import {
  departments,
  numberingRules,
  numberingVersions,
  tenants,
  users,
  workflowDefinitionVersions,
  workflowForms,
} from '../../db/schema';
import {
  insertNumberingAllocation,
  normalizedNumberingContext,
  numberingContextHash,
  numberingScopeKey,
  requireEnabledNumberingRule,
  resolveNumberingVersion,
} from '../platform/numbering-runtime';
import { takeWorkflowSequence } from './numbering-ranges';
import { lockNumberingBinding } from '../platform/numbering-binding-lock';
import { buildWhere } from '../../lib/where-helpers';
import { exactTenantCondition, inheritedTenantCondition } from '../../lib/tenant';

const compiledVersions = new Map<string, NonNullable<ReturnType<typeof compileBusinessNumber>['compiled']>>();

/** Validate an already frozen reference and hold its rule's shared lock without rereading mutable form definitions. */
export async function requirePinnedWorkflowNumbering(
  tx: DbTransaction,
  input: {
    id: number;
    tenantId: number | null;
    flowData: WorkflowFlowData;
  },
) {
  const parsed = numberingBindingRefSchema.safeParse(input.flowData.settings?.numbering);
  if (!parsed.success) throw new HTTPException(409, { message: '流程尚未固定编号规则版本，请重新发布' });
  const reference = parsed.data;
  await resolveNumberingVersion(tx, {
    scene: 'workflow.instance',
    tenantId: input.tenantId,
    ownerKey: String(input.id),
    ruleId: reference.ruleId,
    ruleVersionId: reference.versionId,
  });
  return reference;
}

/** Freeze the resolved platform rule into the published workflow, including default bindings. */
export async function pinWorkflowNumbering(
  tx: DbTransaction,
  input: {
    id: number;
    tenantId: number | null;
    flowData: WorkflowFlowData;
    formId: number | null;
    formType?: WorkflowFormType;
    customForm?: WorkflowCustomFormConfig | null;
    version?: number;
  },
  requirePinned = false,
): Promise<WorkflowFlowData> {
  const reference = input.flowData.settings?.numbering;
  if (requirePinned) {
    const fixed = await requirePinnedWorkflowNumbering(tx, input);
    const [published] =
      input.version == null
        ? []
        : await tx
            .select({ flowData: workflowDefinitionVersions.flowData })
            .from(workflowDefinitionVersions)
            .where(
              buildWhere(
                eq(workflowDefinitionVersions.definitionId, input.id),
                eq(workflowDefinitionVersions.version, input.version),
                exactTenantCondition(workflowDefinitionVersions.tenantId, input.tenantId),
              ),
            )
            .limit(1);
    const saved = numberingBindingRefSchema.safeParse(
      (published?.flowData as WorkflowFlowData | undefined)?.settings?.numbering,
    );
    const mappingEntries = (mapping: Record<string, string>) =>
      Object.entries(mapping).sort(([a], [b]) => a.localeCompare(b));
    if (
      !saved.success ||
      saved.data.ruleId !== fixed.ruleId ||
      saved.data.versionId !== fixed.versionId ||
      JSON.stringify(mappingEntries(saved.data.parameterMapping)) !==
        JSON.stringify(mappingEntries(fixed.parameterMapping))
    ) {
      throw new HTTPException(409, { message: '编号引用与已发布流程版本不一致，请重新发布' });
    }
    return input.flowData;
  }
  const owner = { scene: 'workflow.instance', tenantId: input.tenantId, ownerKey: String(input.id) };
  // Every binding writer acquires the stable owner lock before the rule lock.
  await lockNumberingBinding(tx, owner);
  if (!reference) await lockNumberingBinding(tx, { ...owner, ownerKey: '*' });
  const resolved = await resolveNumberingVersion(tx, {
    ...owner,
    ownerKey: reference ? owner.ownerKey : '*',
    ruleId: reference?.ruleId,
    ruleVersionId: reference?.versionId,
  });
  const requestedMapping = reference?.parameterMapping ?? resolved.binding?.parameterMapping ?? {};
  const [form] =
    input.formId == null || input.formType === 'custom' || input.formType === 'external'
      ? []
      : await tx
          .select({ schema: workflowForms.schema })
          .from(workflowForms)
          .where(
            buildWhere(
              eq(workflowForms.id, input.formId),
              inheritedTenantCondition(workflowForms.tenantId, input.tenantId),
            ),
          )
          .limit(1);
  const fields = getWorkflowNumberingFields(
    input.formType ?? 'designer',
    (form?.schema as { fields?: WorkflowFormField[] } | undefined)?.fields ?? [],
    input.customForm,
  );
  const errors = validateNumberingParameterMapping('workflow.instance', requestedMapping);
  if (errors.length) throw new HTTPException(400, { message: errors[0] });
  let parameterMapping: Record<string, string>;
  try {
    parameterMapping = resolveWorkflowNumberingMapping(
      getNumberingTemplateBusinessParameters(resolved.version.config.template),
      requestedMapping,
      fields,
    );
  } catch (error) {
    throw new HTTPException(400, { message: error instanceof Error ? error.message : '编号参数映射无效' });
  }
  return {
    ...input.flowData,
    settings: {
      allowWithdraw: true,
      allowResubmit: true,
      notifyInitiator: true,
      ...input.flowData.settings,
      numbering: { ruleId: resolved.rule.id, versionId: resolved.version.id, parameterMapping },
    },
  };
}

/** Real initiator context, independent from HTTP/currentUser (jobs and subprocesses have no user session). */
export async function prepareWorkflowInstanceNumber(input: {
  definitionId: number;
  tenantId: number | null;
  initiatorId: number;
  flowData: WorkflowFlowData;
  formData: Record<string, unknown>;
  formSnapshot: WorkflowInstanceFormSnapshot | null;
}) {
  const reference = input.flowData.settings?.numbering;
  if (!reference) throw new HTTPException(409, { message: '流程尚未固定编号规则版本，请重新发布' });
  const request = { scene: 'workflow.instance', tenantId: input.tenantId, ownerKey: String(input.definitionId) };
  const [initiator] = await db
    .select({
      username: users.username,
      nickname: users.nickname,
      departmentId: users.departmentId,
      departmentCode: departments.code,
      departmentName: departments.name,
      tenantCode: tenants.code,
      config: numberingVersions.config,
    })
    .from(users)
    .leftJoin(departments, eq(departments.id, users.departmentId))
    .leftJoin(tenants, eq(tenants.id, sql<number>`${input.tenantId}::integer`))
    .leftJoin(
      numberingRules,
      and(
        eq(numberingRules.id, reference.ruleId),
        eq(numberingRules.scene, request.scene),
        eq(numberingRules.status, 'enabled'),
        inheritedTenantCondition(numberingRules.tenantId, request.tenantId),
      ),
    )
    .leftJoin(
      numberingVersions,
      and(eq(numberingVersions.id, reference.versionId), eq(numberingVersions.ruleId, numberingRules.id)),
    )
    .where(and(eq(users.id, input.initiatorId), inheritedTenantCondition(users.tenantId, input.tenantId)))
    .limit(1)
    .prepare('workflow_launch_numbering_context')
    .execute();
  if (!initiator) throw new HTTPException(400, { message: '编号发起人不存在或不属于当前租户' });
  let parameters: Record<string, string | number>;
  const fields = getWorkflowNumberingFields(
    input.formSnapshot?.formType ?? 'designer',
    input.formSnapshot?.fields ?? [],
    input.formSnapshot?.customForm,
  );
  const mappingErrors = validateWorkflowNumberingMapping(reference.parameterMapping, fields);
  if (mappingErrors.length) throw new HTTPException(400, { message: mappingErrors[0] });
  try {
    parameters = resolveWorkflowNumberingParameters(reference.parameterMapping, input.formData);
  } catch (error) {
    throw new HTTPException(400, { message: error instanceof Error ? error.message : '编号参数无效' });
  }
  const config = initiator.config;
  if (!config) throw new HTTPException(409, { message: '编号规则或版本不可用' });
  const versionKey = JSON.stringify([reference.versionId, config]);
  let compiled = compiledVersions.get(versionKey);
  if (!compiled) {
    const result = compileBusinessNumber(config, request.scene);
    if (!result.compiled) throw new HTTPException(409, { message: result.errors[0] });
    compiled = result.compiled;
    if (compiledVersions.size >= 1024) compiledVersions.delete(compiledVersions.keys().next().value!);
    compiledVersions.set(versionKey, compiled);
  }
  const context = normalizedNumberingContext(request, {
    ...parameters,
    username: initiator.username,
    nickname: initiator.nickname ?? '',
    departmentId: initiator.departmentId ?? '',
    departmentCode: initiator.departmentCode ?? '',
    departmentName: initiator.departmentName ?? '',
    tenantCode: initiator.tenantCode ?? '',
  });
  const prepared = compiled(new Date());
  const sequence = await takeWorkflowSequence({
    ruleId: reference.ruleId,
    scopeKey: numberingScopeKey(config, request, context),
    periodKey: prepared.periodKey,
    start: BigInt(config.start),
    step: BigInt(config.step),
  });
  let number: string;
  try {
    number = prepared.render(sequence, context);
  } catch (error) {
    throw new HTTPException(400, { message: error instanceof Error ? error.message : '无法生成业务编号' });
  }
  return {
    ...request,
    ruleId: reference.ruleId,
    versionId: reference.versionId,
    number,
    contextHash: numberingContextHash(context),
  };
}

export async function recordWorkflowInstanceNumber(
  tx: DbTransaction,
  instanceId: number,
  prepared: Awaited<ReturnType<typeof prepareWorkflowInstanceNumber>>,
): Promise<string> {
  await requireEnabledNumberingRule(tx, prepared, prepared.ruleId);
  await insertNumberingAllocation(tx, {
    ...prepared,
    allocationKey: `instance:${instanceId}`,
    businessKey: String(instanceId),
  });
  return prepared.number;
}
