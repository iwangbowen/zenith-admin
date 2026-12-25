import * as z from 'zod';
import {
  auditFieldsSchema,
  batchIdsBody,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
  idQuery,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  WORKFLOW_DEFINITION_STATUSES,
  WORKFLOW_DESIGN_LOCKABLE_SETTINGS,
  WORKFLOW_FORM_TYPES,
  WORKFLOW_FORM_TYPE_OPTIONS,
  WORKFLOW_SIMULATION_HEALTH_LEVELS,
  WORKFLOW_SIMULATION_NODE_STATE_STATUSES,
  WORKFLOW_SIMULATION_RESULT_STATUSES,
  WORKFLOW_SIMULATION_TIMELINE_STATUSES,
  WORKFLOW_DEFINITION_STATUS_OPTIONS,
  WORKFLOW_PATH_STATUSES,
} from '../constants';
import {
  createWorkflowDefinitionSchema,
  importWorkflowDefinitionSchema,
  previewWorkflowSchema,
  simulateWorkflowSchema,
  updateWorkflowDefinitionSchema,
  workflowFormFieldSchema,
  workflowFormSettingsSchema,
  workflowHealthCheckSchema,
} from '../validation';
import { workflowCustomFormSchema, workflowFlowDataSchema, workflowFormSchemaShape } from './flow-data';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 服务端派生的业务托管设计约束：存在即表示流程图及节点配置只读，不代表整份定义只读。 */
export const workflowDesignPolicySchema = z
  .strictObject({
    description: z.string().trim().min(1).meta({ description: '业务托管原因及配置入口说明' }),
    lockedSettings: z
      .array(z.enum(WORKFLOW_DESIGN_LOCKABLE_SETTINGS))
      .meta({ description: '更多设置中由业务固定的配置项；空数组不解除流程图只读' }),
  })
  .meta({
    id: 'WorkflowDesignPolicy',
    description: '业务托管设计约束；存在即表示流程图及节点配置只读，其余设置按 lockedSettings 控制',
  });

export type WorkflowDesignPolicy = z.infer<typeof workflowDesignPolicySchema>;

export const workflowDefinitionSchema = z
  .object({
    id: z.int(),
    name: z.string().meta({ example: '请假审批' }),
    description: z.string().nullable(),
    categoryId: z.int().nullable(),
    initiatorScopeType: z
      .enum(['all', 'users', 'departments', 'roles'])
      .meta({ description: '发起人范围：all=全员, users=指定用户, departments=指定部门, roles=指定角色' }),
    initiatorScopeIds: z
      .array(z.int())
      .nullable()
      .meta({ description: '发起人范围 ID 列表（initiatorScopeType !== all 时生效）' }),
    categoryName: z.string().nullable().optional(),
    categoryColor: z.string().nullable().optional(),
    categoryIcon: z.string().nullable().optional(),
    flowData: workflowFlowDataSchema.nullable(),
    formId: z.int().nullable().meta({ description: '绑定的表单 ID（实时引用最新表单）' }),
    formName: z.string().nullable().optional(),
    formFields: z
      .array(workflowFormFieldSchema)
      .nullable()
      .meta({ description: '由 formId 解析得到的表单字段（派生字段）' }),
    formSettings: workflowFormSettingsSchema.nullable().optional(),
    formType: z
      .enum(WORKFLOW_FORM_TYPES)
      .meta({ description: 'designer=表单库，custom=自定义业务页面，external=业务系统主导' }),
    customForm: workflowCustomFormSchema.nullable(),
    designPolicy: workflowDesignPolicySchema
      .optional()
      .meta({ description: '服务端派生，只用于响应；省略表示没有业务托管设计约束，与当前用户权限及整页查看模式独立' }),
    printTemplateId: z
      .int()
      .nullable()
      .optional()
      .meta({ description: '审批单打印模板 ID（报表打印设计器实体模板）；为空按表单快照自动生成版式' }),
    printTemplateName: z.string().nullable().optional(),
    status: z.enum(WORKFLOW_DEFINITION_STATUSES),
    version: z.int(),
    tenantId: z.int().nullable(),
    ...auditFieldsSchema,
    createdByName: z.string().nullable().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'WorkflowDefinition' });

export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>;

/** 筛选 / 关联 / 业务绑定使用的最小读模型，不承载可发起性判断。 */
export const workflowDefinitionOptionSchema = workflowDefinitionSchema
  .pick({
    id: true,
    name: true,
    status: true,
    formType: true,
  })
  .meta({ id: 'WorkflowDefinitionOption' });

export type WorkflowDefinitionOption = z.infer<typeof workflowDefinitionOptionSchema>;

export const workflowDefinitionVersionSchema = z
  .object({
    id: z.int(),
    definitionId: z.int(),
    version: z.int(),
    name: z.string(),
    description: z.string().nullable(),
    flowData: workflowFlowDataSchema.nullable(),
    formId: z.int().nullable(),
    formName: z.string().nullable().optional(),
    formFields: z.array(workflowFormFieldSchema).nullable(),
    formType: z.enum(WORKFLOW_FORM_TYPES),
    customForm: workflowCustomFormSchema.nullable(),
    publishedAt: z.string(),
    publishedBy: z.int().nullable(),
    publishedByName: z.string().nullable().optional(),
    tenantId: z.int().nullable(),
  })
  .meta({ id: 'WorkflowDefinitionVersion' });

export type WorkflowDefinitionVersion = z.infer<typeof workflowDefinitionVersionSchema>;

/** 流程定义导出 JSON（自包含：流程图 + 表单结构） */
export const workflowDefinitionExportSchema = z
  .object({
    name: z.string(),
    description: z.string().nullable(),
    categoryName: z.string().nullable(),
    flowData: workflowFlowDataSchema.nullable(),
    formType: z.enum(WORKFLOW_FORM_TYPES),
    customForm: workflowCustomFormSchema.nullable(),
    form: z
      .object({
        name: z.string(),
        description: z.string().nullable(),
        schema: workflowFormSchemaShape.nullable(),
      })
      .nullable(),
    exportedAt: z.string(),
    schemaVersion: z.int().meta({ description: '流程 flowData 的引擎 schema 版本' }),
  })
  .meta({ id: 'WorkflowDefinitionExport' });

export type WorkflowDefinitionExport = z.infer<typeof workflowDefinitionExportSchema>;

// ─── 版本对比 ────────────────────────────────────────────────────────────────

export const workflowVersionDiffSideSchema = z
  .object({
    version: z.int(),
    name: z.string(),
    label: z.string(),
    flowData: workflowFlowDataSchema.nullable(),
    publishedAt: z.string().nullable(),
  })
  .meta({ id: 'WorkflowVersionDiffSide' });

export type WorkflowVersionDiffSide = z.infer<typeof workflowVersionDiffSideSchema>;

export const workflowVersionFieldChangeSchema = z
  .object({
    field: z.string(),
    before: z.string(),
    after: z.string(),
  })
  .meta({ id: 'WorkflowVersionFieldChange' });

export type WorkflowVersionFieldChange = z.infer<typeof workflowVersionFieldChangeSchema>;

export const workflowVersionNodeChangeSchema = z
  .object({
    kind: z.enum(['added', 'removed', 'modified']),
    nodeKey: z.string(),
    nodeName: z.string(),
    nodeType: z.string(),
    fields: z.array(workflowVersionFieldChangeSchema).meta({ description: 'modified 时的字段级变更' }),
  })
  .meta({ id: 'WorkflowVersionNodeChange' });

export type WorkflowVersionNodeChange = z.infer<typeof workflowVersionNodeChangeSchema>;

export const workflowVersionEdgeChangeSchema = z
  .object({
    kind: z.enum(['added', 'removed', 'modified']),
    from: z.string(),
    to: z.string(),
    before: z.string().nullable().meta({ description: '条件摘要变化（modified 时 before/after 均有值）' }),
    after: z.string().nullable(),
  })
  .meta({ id: 'WorkflowVersionEdgeChange' });

export type WorkflowVersionEdgeChange = z.infer<typeof workflowVersionEdgeChangeSchema>;

export const workflowVersionDiffSummarySchema = z
  .object({
    nodesAdded: z.int(),
    nodesRemoved: z.int(),
    nodesModified: z.int(),
    edgesAdded: z.int(),
    edgesRemoved: z.int(),
    edgesModified: z.int(),
  })
  .meta({ id: 'WorkflowVersionDiffSummary' });

export type WorkflowVersionDiffSummary = z.infer<typeof workflowVersionDiffSummarySchema>;

export const workflowVersionDiffSchema = z
  .object({
    left: workflowVersionDiffSideSchema,
    right: workflowVersionDiffSideSchema,
    summary: workflowVersionDiffSummarySchema,
    nodeChanges: z.array(workflowVersionNodeChangeSchema),
    edgeChanges: z.array(workflowVersionEdgeChangeSchema),
  })
  .meta({ id: 'WorkflowVersionDiff' });

export type WorkflowVersionDiff = z.infer<typeof workflowVersionDiffSchema>;

// ─── 审批链路预览 ────────────────────────────────────────────────────────────

const approverRefSchema = z.object({ id: z.int(), name: z.string() });

/** 预览节点所属的条件分支（同一节点可能位于多层嵌套分支内，按外层→内层排列） */
export const workflowPreviewBranchRefSchema = z
  .object({
    gatewayKey: z.string().meta({ description: '条件网关节点 key' }),
    gatewayLabel: z.string().meta({ description: '条件网关节点名称' }),
    gatewayType: z.enum(['exclusiveGateway', 'routeGateway', 'inclusiveGateway']),
    branchKey: z.string().meta({ description: '分支唯一标识（网关 key + 分支序号）' }),
    branchLabel: z.string().meta({ description: '分支名称（条件 / 默认）' }),
    status: z.enum(WORKFLOW_PATH_STATUSES).meta({ description: '该分支当前的命中状态' }),
  })
  .meta({ id: 'WorkflowPreviewBranchRef' });

export type WorkflowPreviewBranchRef = z.infer<typeof workflowPreviewBranchRefSchema>;

/** 提交前审批链路预览节点 */
export const workflowApproverPreviewNodeSchema = z
  .object({
    nodeKey: z.string(),
    nodeName: z.string(),
    nodeType: z.string(),
    approvers: z.array(approverRefSchema).meta({ description: '解析出的处理人（已转换为真实姓名）' }),
    status: z.enum(WORKFLOW_PATH_STATUSES).optional().meta({ description: '预计经过、不经过或待条件确认' }),
    reason: z.string().optional().meta({ description: '路径预测依据或尚不能确定的原因' }),
    approverReason: z.string().nullable().optional().meta({ description: '处理人预测依据或运行时才能确定的原因' }),
    selectableApprovers: z
      .array(approverRefSchema)
      .optional()
      .meta({ description: '发起人 / 审批人自选节点的可选候选人' }),
    selectionRequired: z.boolean().optional(),
    approveMethod: z.string().nullable().optional().meta({ description: '多人审批方式（and/or/sequential/ratio）' }),
    automaticAction: z.enum(['approve', 'reject']).nullable().optional(),
    /** 该步骤需要等待（门控触发器 / 延时 / 等待型子流程） */
    blocking: z.boolean().optional().meta({ description: '是否会在该步骤等待异步条件' }),
    waitReason: z.enum(['external', 'delay', 'subprocess', 'trigger']).optional().meta({ description: '等待原因' }),
    /** 需要上一节点审批人为其选人（仅人工且 assigneeType=approverSelect） */
    requiresApproverSelection: z.boolean().optional().meta({ description: '是否需要上一节点审批人选人' }),
    branchLabel: z.string().nullable().optional().meta({ description: '所在分支标签（条件 / 并行分支时）' }),
    branchPath: z
      .array(workflowPreviewBranchRefSchema)
      .optional()
      .meta({ description: '所在条件分支及其状态，用于把未确定的多条分支聚合展示' }),
    approverState: z
      .enum(['known', 'empty', 'unknown'])
      .optional()
      .meta({ description: 'known=已确定；empty=已确定无人；unknown=节点到达时才能确定' }),
  })
  .meta({ id: 'WorkflowApproverPreviewNode' });

export type WorkflowApproverPreviewNode = z.infer<typeof workflowApproverPreviewNodeSchema>;

// ─── 流程仿真 ────────────────────────────────────────────────────────────────

export const workflowSimulationTimelineItemSchema = z
  .object({
    step: z.int(),
    nodeKey: z.string(),
    nodeName: z.string(),
    nodeType: z.string(),
    status: z.enum(WORKFLOW_SIMULATION_TIMELINE_STATUSES),
    assignees: z.array(approverRefSchema).optional(),
    decision: z.enum(['approve', 'reject', 'skip', 'wait', 'auto']).optional(),
    reason: z.string().optional(),
    detail: z.string().optional(),
    nextNodeKeys: z.array(z.string()).optional(),
    estimatedMinutes: z.int().optional().meta({ description: '该步骤预估耗时（分钟），自动 / 瞬时节点为 0' }),
    executionPath: z.string().optional(),
    taskId: z.int().optional(),
    virtualTime: z.number().optional(),
  })
  .meta({ id: 'WorkflowSimulationTimelineItem' });

export type WorkflowSimulationTimelineItem = z.infer<typeof workflowSimulationTimelineItemSchema>;

export const workflowSimulationEdgeResultSchema = z
  .object({
    edgeId: z.string(),
    source: z.string(),
    target: z.string(),
    sourceKey: z.string().optional(),
    targetKey: z.string().optional(),
    label: z.string().nullable().optional(),
    taken: z.boolean(),
    reason: z.string().optional(),
    conditionMatched: z.boolean().nullable().optional(),
    conditionSummary: z.string().nullable().optional(),
    actualValue: z.string().nullable().optional(),
  })
  .meta({ id: 'WorkflowSimulationEdgeResult' });

export type WorkflowSimulationEdgeResult = z.infer<typeof workflowSimulationEdgeResultSchema>;

export const workflowSimulationNodeStateSchema = z
  .object({
    status: z.enum(WORKFLOW_SIMULATION_NODE_STATE_STATUSES),
    message: z.string().optional(),
  })
  .meta({ id: 'WorkflowSimulationNodeState' });

export type WorkflowSimulationNodeState = z.infer<typeof workflowSimulationNodeStateSchema>;

export const workflowSimulationHealthIssueSchema = z
  .object({
    level: z.enum(WORKFLOW_SIMULATION_HEALTH_LEVELS),
    scope: z.enum(['flow', 'node', 'edge']),
    nodeKey: z.string().optional(),
    edgeId: z.string().optional(),
    message: z.string(),
    suggestion: z.string().optional(),
  })
  .meta({ id: 'WorkflowSimulationHealthIssue' });

export type WorkflowSimulationHealthIssue = z.infer<typeof workflowSimulationHealthIssueSchema>;

/** 仿真阻塞点（人工审批 / 延时 / 外部回调 / 子流程 / 死锁） */
export const workflowSimulationBlockingPointSchema = z
  .object({
    nodeKey: z.string(),
    nodeName: z.string(),
    kind: z.enum(['humanTask', 'delay', 'external', 'subProcess', 'blocked']),
    reason: z.string(),
    estimatedMinutes: z.int(),
  })
  .meta({ id: 'WorkflowSimulationBlockingPoint' });

export type WorkflowSimulationBlockingPoint = z.infer<typeof workflowSimulationBlockingPointSchema>;

export const workflowSimulationResultSchema = z
  .object({
    valid: z.boolean(),
    warnings: z.array(z.string()),
    result: z.enum(WORKFLOW_SIMULATION_RESULT_STATUSES),
    timeline: z.array(workflowSimulationTimelineItemSchema),
    edgeResults: z.array(workflowSimulationEdgeResultSchema),
    nodeStates: z.record(z.string(), workflowSimulationNodeStateSchema),
    healthIssues: z.array(workflowSimulationHealthIssueSchema),
    pathSignature: z.array(z.string()),
    estimatedDurationMinutes: z.int().meta({ description: '路径预估总耗时（分钟，各步骤累加）' }),
    blockingPoints: z.array(workflowSimulationBlockingPointSchema),
    runtime: z
      .object({
        now: z.number(),
        commandCount: z.int(),
        tasks: z.array(
          z.object({
            id: z.int(),
            executionPath: z.string(),
            nodeKey: z.string(),
            nodeName: z.string(),
            nodeType: z.string(),
            assigneeId: z.int().nullable(),
            status: z.string(),
            waitReason: z.string().nullable(),
            requirements: z.array(z.string()),
            slotId: z.int().nullable(),
            groupId: z.int().nullable(),
            actions: z.array(z.string()),
            formData: z.record(z.string(), z.unknown()),
            editableFields: z.array(workflowFormFieldSchema),
            selectableNext: z.array(
              z.object({ nodeKey: z.string(), label: z.string(), users: z.array(approverRefSchema) }),
            ),
          }),
        ),
        executions: z.array(
          z.object({ path: z.string(), status: z.string(), formData: z.record(z.string(), z.unknown()) }),
        ),
      })
      .optional(),
  })
  .meta({ id: 'WorkflowSimulationResult' });

export type WorkflowSimulationResult = z.infer<typeof workflowSimulationResultSchema>;

// ─── 发布前健康体检 ──────────────────────────────────────────────────────────

export const workflowDefinitionHealthIssueSchema = z
  .object({
    severity: z.enum(['info', 'warning', 'critical']),
    message: z.string(),
    suggestion: z.string().nullable(),
    nodeKey: z.string().nullable(),
    nodeName: z.string().nullable(),
  })
  .meta({ id: 'WorkflowDefinitionHealthIssue' });

export type WorkflowDefinitionHealthIssue = z.infer<typeof workflowDefinitionHealthIssueSchema>;

export const workflowDefinitionHealthCheckItemSchema = z
  .object({
    key: z.enum(['structure', 'approver', 'branch', 'timeout', 'expression']),
    title: z.string(),
    status: z.enum(['pass', 'warn', 'fail']),
    score: z.int().meta({ description: '该维度得分 0-100' }),
    weight: z.number().meta({ description: '该维度在总分中的权重 0-1' }),
    summary: z.string(),
    issues: z.array(workflowDefinitionHealthIssueSchema),
  })
  .meta({ id: 'WorkflowDefinitionHealthCheckItem' });

export type WorkflowDefinitionHealthCheckItem = z.infer<typeof workflowDefinitionHealthCheckItemSchema>;

/** 单个网关的分支覆盖分析 */
export const workflowDefinitionBranchCoverageItemSchema = z
  .object({
    nodeKey: z.string(),
    nodeName: z.string(),
    nodeType: z.string(),
    branchCount: z.int(),
    hasDefault: z.boolean(),
    issues: z.array(workflowDefinitionHealthIssueSchema),
  })
  .meta({ id: 'WorkflowDefinitionBranchCoverageItem' });

export type WorkflowDefinitionBranchCoverageItem = z.infer<typeof workflowDefinitionBranchCoverageItemSchema>;

export const workflowDefinitionHealthReportSchema = z
  .object({
    score: z.int().meta({ description: '总分 0-100（各维度加权）' }),
    grade: z.enum(['A', 'B', 'C', 'D']),
    valid: z.boolean().meta({ description: '结构是否硬性合法（来自 validateFlowData）' }),
    checks: z.array(workflowDefinitionHealthCheckItemSchema),
    branchCoverage: z.array(workflowDefinitionBranchCoverageItemSchema),
    generatedAt: z.string(),
  })
  .meta({ id: 'WorkflowDefinitionHealthReport' });

export type WorkflowDefinitionHealthReport = z.infer<typeof workflowDefinitionHealthReportSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const workflowDefinitionSortFields = ['name', 'createdAt', 'updatedAt'] as const;

export const workflowDefinitionListQuery = paginationQuery.extend({
  sortBy: z.enum(workflowDefinitionSortFields).optional().meta({ description: '排序字段，默认按定义 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery('名称'),
  status: queryEnum(WORKFLOW_DEFINITION_STATUSES, { options: WORKFLOW_DEFINITION_STATUS_OPTIONS }),
  formType: queryEnum(WORKFLOW_FORM_TYPES, { description: '表单类型', options: WORKFLOW_FORM_TYPE_OPTIONS }),
  categoryId: idQuery(),
});

export const workflowDefinitionVersionParam = z.object({
  id: z.coerce.number().int().positive().meta({ description: '流程定义 ID', example: 1 }),
  versionId: z.coerce.number().int().positive().meta({ description: '历史版本记录 ID', example: 1 }),
});

export const workflowVersionDiffQuery = z.object({
  left: z.coerce.number().int().nonnegative().default(0).meta({ description: '左侧版本记录 ID；0 = 当前草稿' }),
  right: z.coerce.number().int().nonnegative().default(0).meta({ description: '右侧版本记录 ID；0 = 当前草稿' }),
});

export const workflowDefinitionContract = defineContract(
  '/api/workflows/definitions',
  {
    list: op.get('/', {
      access: { permission: 'workflow:definition:list' },
      query: workflowDefinitionListQuery,
      response: paginated(workflowDefinitionSchema),
      summary: '流程定义列表',
    }),
    all: op.get('/all', {
      access: {
        permission: [
          'workflow:definition:list',
          'workflow:form:list',
          'workflow:instance:monitor',
          'report:fill:template:list',
        ],
      },
      response: z.array(workflowDefinitionOptionSchema),
      summary: '流程定义选项（含业务系统主导及历史状态）',
    }),
    published: op.get('/published', {
      access: { permission: 'workflow:instance:create' },
      response: z.array(workflowDefinitionSchema),
      summary: '当前用户可发起的已发布流程（不含业务系统主导）',
    }),
    import: op.post('/import', {
      command: {
        type: 'workflow.definitions.import',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:definition:create' },
      audit: '导入流程',
      body: importWorkflowDefinitionSchema,
      response: workflowDefinitionSchema,
      summary: '导入流程定义',
    }),
    detail: op.get('/{id}', {
      access: { permission: 'workflow:definition:list' },
      params: idParam,
      response: workflowDefinitionSchema,
      summary: '流程定义详情',
    }),
    create: op.post('/', {
      command: {
        type: 'workflow.definitions.create',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:definition:create' },
      audit: '创建流程定义',
      body: createWorkflowDefinitionSchema,
      response: workflowDefinitionSchema,
      summary: '创建流程定义',
    }),
    update: op.put('/{id}', {
      command: {
        type: 'workflow.definitions.update',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:definition:edit' },
      audit: '更新流程定义',
      params: idParam,
      body: updateWorkflowDefinitionSchema,
      response: workflowDefinitionSchema,
      summary: '更新流程定义',
    }),
    publish: op.post('/{id}/publish', {
      command: {
        type: 'workflow.definitions.publish',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:definition:publish' },
      audit: '发布流程定义',
      params: idParam,
      response: workflowDefinitionSchema,
      summary: '发布流程',
    }),
    disable: op.post('/{id}/disable', {
      command: {
        type: 'workflow.definitions.disable',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:definition:publish' },
      audit: '禁用流程定义',
      params: idParam,
      response: workflowDefinitionSchema,
      summary: '禁用流程',
    }),
    enable: op.post('/{id}/enable', {
      command: {
        type: 'workflow.definitions.enable',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:definition:publish' },
      audit: '启用流程定义',
      params: idParam,
      response: workflowDefinitionSchema,
      summary: '启用流程',
    }),
    remove: op.delete('/{id}', {
      command: {
        type: 'workflow.definitions.remove',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:definition:delete' },
      audit: '删除流程定义',
      params: idParam,
      summary: '删除流程',
    }),
    batchDisable: op.post('/batch-disable', {
      command: {
        type: 'workflow.definitions.batch-disable',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:definition:publish' },
      audit: '批量禁用流程定义',
      body: batchIdsBody,
      summary: '批量禁用流程',
    }),
    batchEnable: op.post('/batch-enable', {
      command: {
        type: 'workflow.definitions.batch-enable',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:definition:publish' },
      audit: '批量启用流程定义',
      body: batchIdsBody,
      summary: '批量启用流程',
    }),
    batchDelete: op.post('/batch-delete', {
      command: {
        type: 'workflow.definitions.batch-delete',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:definition:delete' },
      audit: '批量删除流程定义',
      body: batchIdsBody,
      summary: '批量删除流程',
    }),
    versions: op.get('/{id}/versions', {
      access: { permission: 'workflow:definition:list' },
      params: idParam,
      query: paginationQuery,
      response: paginated(workflowDefinitionVersionSchema),
      summary: '历史版本列表',
    }),
    restoreVersion: op.post('/{id}/versions/{versionId}/restore', {
      command: {
        type: 'workflow.definitions.restore-version',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:definition:edit' },
      audit: '恢复历史版本',
      params: workflowDefinitionVersionParam,
      response: workflowDefinitionSchema,
      summary: '恢复历史版本',
    }),
    duplicate: op.post('/{id}/duplicate', {
      command: {
        type: 'workflow.definitions.duplicate',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'workflow:definition:create' },
      audit: '复制流程',
      params: idParam,
      response: workflowDefinitionSchema,
      summary: '复制流程',
    }),
    export: op.get('/{id}/export', {
      access: { permission: 'workflow:definition:list' },
      params: idParam,
      response: workflowDefinitionExportSchema,
      summary: '导出流程定义',
    }),
    diff: op.get('/{id}/diff', {
      access: { permission: 'workflow:definition:list' },
      params: idParam,
      query: workflowVersionDiffQuery,
      response: workflowVersionDiffSchema,
      summary: '版本对比',
    }),
    preview: op.post('/{id}/preview', {
      command: { type: 'workflow.definitions.preview', execution: 'sync', idempotency: 'natural' },
      access: { permission: 'workflow:instance:create' },
      params: idParam,
      body: previewWorkflowSchema,
      response: z.array(workflowApproverPreviewNodeSchema),
      summary: '提交前审批链路预览',
    }),
    simulate: op.post('/simulate', {
      command: { type: 'workflow.definitions.simulate', execution: 'sync', idempotency: 'natural' },
      access: { permission: 'workflow:definition:list' },
      body: simulateWorkflowSchema,
      response: workflowSimulationResultSchema,
      summary: '流程仿真',
    }),
    healthCheck: op.post('/health-check', {
      command: { type: 'workflow.definitions.health-check', execution: 'sync', idempotency: 'natural' },
      access: { permission: 'workflow:definition:list' },
      body: workflowHealthCheckSchema,
      response: workflowDefinitionHealthReportSchema,
      summary: '发布前健康体检（评分+分支覆盖）',
    }),
  },
  { auditModule: '工作流管理', tags: ['WorkflowDefinitions'] },
);
