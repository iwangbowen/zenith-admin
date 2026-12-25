import * as z from 'zod';
import {
  dateRangeQuery,
  idParam,
  keywordQuery,
  paginated,
  paginationQuery,
  queryEnum,
  idQuery,
} from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import {
  WORKFLOW_TASK_MONITOR_NODE_TYPES,
  WORKFLOW_TASK_STATUSES,
  WORKFLOW_TASK_CONSULT_STATUSES,
  WORKFLOW_INSTANCE_STATUSES,
} from '../constants';
import {
  addSignWorkflowTaskSchema,
  approveWorkflowTaskSchema,
  batchApproveWorkflowTaskSchema,
  batchRejectWorkflowTaskSchema,
  createWorkflowConsultSchema,
  delegateWorkflowTaskSchema,
  reassignWorkflowTaskSchema,
  recallWorkflowTaskSchema,
  reduceSignWorkflowTaskSchema,
  rejectWorkflowTaskSchema,
  replyWorkflowConsultSchema,
  returnWorkflowTaskSchema,
  transferWorkflowTaskSchema,
  urgeWorkflowTaskSchema,
  workflowHandoverSchema,
} from '../validation';
import {
  workflowInstanceSchema,
  workflowTaskConsultSchema,
  workflowTaskSchema,
  workflowTaskUrgeSchema,
  workflowUrgeResultSchema,
} from './instances';
import { workflowSignGroupSchema } from './approval-state';

export const workflowAddSignResultSchema = z
  .object({ group: workflowSignGroupSchema, created: z.array(workflowTaskSchema), instance: workflowInstanceSchema })
  .meta({ id: 'WorkflowAddSignResult' });
export type WorkflowAddSignResult = z.infer<typeof workflowAddSignResultSchema>;
export const workflowReduceSignResultSchema = z
  .object({ group: workflowSignGroupSchema, removed: z.array(workflowTaskSchema), instance: workflowInstanceSchema })
  .meta({ id: 'WorkflowReduceSignResult' });
export type WorkflowReduceSignResult = z.infer<typeof workflowReduceSignResultSchema>;
export const workflowSignGroupIdParam = z.object({
  groupId: z.coerce.number().int().positive().meta({ description: '加签组 ID' }),
});
export const workflowMySignGroupItemSchema = workflowSignGroupSchema
  .extend({
    instanceId: z.int(),
    title: z.string(),
    nodeName: z.string(),
    instanceStatus: z.enum(WORKFLOW_INSTANCE_STATUSES),
  })
  .meta({ id: 'WorkflowMySignGroupItem' });
export type WorkflowMySignGroupItem = z.infer<typeof workflowMySignGroupItemSchema>;

// ─── 实体 ────────────────────────────────────────────────────────────────────

/**
 * 审批时「下一节点审批人自选」的候选分组：每个紧邻的下一 approverSelect 节点一组，
 * 候选人已按节点配置的范围（成员 / 角色 / 部门 / 用户组）在服务端解析收窄。
 * 每组最多返回 `limit` 人；`truncated` 为 true 时应带 `nodeKey` + `keyword` 远程搜索，而不是把整个组织拉到前端。
 */
export const workflowSelectableNextApproverGroupSchema = z
  .object({
    nodeKey: z.string(),
    label: z.string(),
    selectableApprovers: z.array(z.object({ id: z.int(), name: z.string() })),
    truncated: z.boolean().meta({ description: '候选超过 limit 被截断，需按关键词搜索' }),
  })
  .meta({ id: 'WorkflowSelectableNextApproverGroup' });

export type WorkflowSelectableNextApproverGroup = z.infer<typeof workflowSelectableNextApproverGroupSchema>;

export const workflowSelectableNextApproversQuery = z.object({
  /** 只返回该节点的分组：按组远程搜索时传入，避免一个组的关键词过滤掉其它组 */
  nodeKey: z.string().max(100).optional().meta({ description: '只取该下游节点的候选' }),
  keyword: z.string().trim().max(50).optional().meta({ description: '按姓名 / 用户名模糊匹配' }),
  limit: z.coerce.number().int().min(1).max(200).default(50).meta({ description: '每组候选上限' }),
  /**
   * 审批表单中尚未提交的可编辑字段值（JSON 字符串）。
   * 用编辑后的值求值分支条件，避免切换分支后缺少对应节点的选人控件；
   * 服务端仅采纳当前节点字段权限为 edit 的键。
   */
  formData: z
    .string()
    .max(8000)
    .optional()
    .meta({ description: '审批表单待提交字段值（JSON），仅当前节点可编辑字段生效' }),
});

export const workflowBatchActionResultSchema = z
  .object({
    taskId: z.int(),
    success: z.boolean(),
    message: z.string().optional(),
  })
  .meta({ id: 'WorkflowBatchActionResult' });

export type WorkflowBatchActionResult = z.infer<typeof workflowBatchActionResultSchema>;

export const workflowBatchActionResponseSchema = z
  .object({
    succeeded: z.int(),
    failed: z.int(),
    results: z.array(workflowBatchActionResultSchema),
  })
  .meta({ id: 'WorkflowBatchActionResponse' });

export type WorkflowBatchActionResponse = z.infer<typeof workflowBatchActionResponseSchema>;

/** 全局任务监控行（运维视角的任务粒度读模型） */
export const workflowTaskMonitorItemSchema = z
  .object({
    id: z.int(),
    instanceId: z.int(),
    instanceTitle: z.string(),
    instanceStatus: z.string(),
    instanceCreatedAt: z.string(),
    priority: z.string().nullable(),
    serialNo: z.string().nullable(),
    definitionId: z.int().nullable(),
    definitionName: z.string().nullable(),
    nodeKey: z.string(),
    nodeName: z.string(),
    nodeType: z.string().nullable(),
    status: z.enum(WORKFLOW_TASK_STATUSES),
    assigneeId: z.int().nullable(),
    assigneeName: z.string().nullable(),
    assigneeAvatar: z.string().nullable(),
    initiatorName: z.string().nullable(),
    initiatorAvatar: z.string().nullable(),
    createdAt: z.string(),
    actionAt: z.string().nullable(),
    stayedSec: z
      .int()
      .nullable()
      .meta({ description: '停留 / 处理耗时（秒）：未终态=至今，终态=创建→处理；无 actionAt 的终态为 null' }),
    comment: z.string().nullable(),
    commentSource: z
      .enum(['user', 'system'])
      .nullable()
      .meta({ description: '处理意见来源：user=人工填写，system=引擎自动留痕' }),
  })
  .meta({ id: 'WorkflowTaskMonitorItem' });

export type WorkflowTaskMonitorItem = z.infer<typeof workflowTaskMonitorItemSchema>;

/** 全局任务监控响应（stats 为口径内任务状态分布） */
export const workflowTaskMonitorResultSchema = z
  .object({
    stats: z.record(z.string(), z.int()),
    list: z.array(workflowTaskMonitorItemSchema),
    total: z.int(),
    page: z.int(),
    pageSize: z.int(),
  })
  .meta({ id: 'WorkflowTaskMonitorResult' });

export type WorkflowTaskMonitorResult = z.infer<typeof workflowTaskMonitorResultSchema>;

/** 离职交接影响范围预览 */
export const workflowHandoverPreviewSchema = z
  .object({
    previewToken: z.string(),
    fromUserName: z.string(),
    pendingTaskCount: z.int(),
    waitingTaskCount: z.int(),
    delegationCount: z.int().meta({ description: '交接人名下启用中的审批代理规则数' }),
    affectedDefinitions: z
      .array(z.object({ id: z.int(), name: z.string(), nodeNames: z.array(z.string()) }))
      .meta({ description: '已发布定义中将其写死为「指定成员」审批人的节点清单（仅提示）' }),
  })
  .meta({ id: 'WorkflowHandoverPreview' });

export type WorkflowHandoverPreview = z.infer<typeof workflowHandoverPreviewSchema>;

/** 离职交接执行结果（逐条改派互不阻断） */
export const workflowHandoverResultSchema = z
  .object({
    taskTotal: z.int(),
    succeeded: z.int(),
    failed: z.int(),
    delegationsDisabled: z.int(),
    results: z.array(
      z.object({
        taskId: z.int(),
        title: z.string(),
        nodeName: z.string(),
        success: z.boolean(),
        message: z.string().optional(),
      }),
    ),
  })
  .meta({ id: 'WorkflowHandoverResult' });

export type WorkflowHandoverResult = z.infer<typeof workflowHandoverResultSchema>;

// ─── 契约 ────────────────────────────────────────────────────────────────────

export const workflowTaskIdParam = z.object({
  taskId: z.coerce.number().meta({ description: '任务 ID', example: 1 }),
});

export const workflowTaskMonitorQuery = paginationQuery.extend({
  view: queryEnum(['actionable', 'waiting', 'suspended', 'all'] as const),
  status: queryEnum(WORKFLOW_TASK_STATUSES),
  nodeType: queryEnum(WORKFLOW_TASK_MONITOR_NODE_TYPES),
  keyword: keywordQuery(),
  assigneeKeyword: z.string().optional(),
  definitionId: idQuery(),
  instanceId: idQuery(),
  ...dateRangeQuery('任务创建时间'),
  stuckMinutes: z.coerce.number().int().positive().optional().meta({ description: '仅看停留超过 N 分钟的未终态任务' }),
});

export const workflowMyConsultsQuery = paginationQuery.extend({
  status: queryEnum(WORKFLOW_TASK_CONSULT_STATUSES),
});

export const workflowHandoverPreviewQuery = z.object({
  fromUserId: z.coerce.number().int().positive().meta({ description: '交接人用户 ID', example: 1 }),
});

const workflowTaskCommand = (type: string) => ({
  type,
  execution: 'sync' as const,
  idempotency: 'required' as const,
  maxExecutionMs: 2000,
});

/** 审批任务动作 / 流转 / 协办 / 批量审批 / 任务监控 / 离职交接（与实例契约共用工作流资源根） */
export const workflowTaskContract = defineContract(
  '/api/workflows',
  {
    mySignGroups: op.get('/sign-groups/mine', {
      access: { permission: ['workflow:task:list', 'workflow:task:handle'] },
      query: paginationQuery,
      response: paginated(workflowMySignGroupItemSchema),
      summary: '我创建或负责的未完成加签组',
    }),
    taskMonitor: op.get('/tasks/monitor', {
      access: { permission: 'workflow:instance:monitor' },
      query: workflowTaskMonitorQuery,
      response: workflowTaskMonitorResultSchema,
      summary: '全局任务监控列表',
    }),
    myConsults: op.get('/instances/consults/mine', {
      access: { permission: ['workflow:task:list', 'workflow:task:handle'] },
      query: workflowMyConsultsQuery,
      response: paginated(workflowTaskConsultSchema),
      summary: '我的协办列表',
    }),
    handoverPreview: op.get('/tasks/handover-preview', {
      access: { permission: 'workflow:task:handover' },
      query: workflowHandoverPreviewQuery,
      response: workflowHandoverPreviewSchema,
      summary: '离职交接影响范围预览',
    }),
    handover: op.post('/tasks/handover', {
      access: { permission: 'workflow:task:handover' },
      audit: '离职交接待办',
      body: workflowHandoverSchema,
      response: workflowHandoverResultSchema,
      summary: '离职交接（批量移交待办）',
      command: workflowTaskCommand('workflow.task.handover'),
    }),
    batchApprove: op.post('/tasks/batch-approve', {
      access: { permission: 'workflow:task:handle' },
      audit: { description: '批量审批通过', recordBody: false, recordResponseBody: false },
      body: batchApproveWorkflowTaskSchema,
      response: workflowBatchActionResponseSchema,
      summary: '批量审批通过',
      command: workflowTaskCommand('workflow.task.batch-approve'),
    }),
    batchReject: op.post('/tasks/batch-reject', {
      access: { permission: 'workflow:task:handle' },
      audit: '批量审批驳回',
      body: batchRejectWorkflowTaskSchema,
      response: workflowBatchActionResponseSchema,
      summary: '批量审批驳回',
      command: workflowTaskCommand('workflow.task.batch-reject'),
    }),
    approve: op.post('/tasks/{taskId}/approve', {
      access: { permission: 'workflow:task:handle' },
      audit: { description: '审批通过', recordBody: false, recordResponseBody: false },
      params: workflowTaskIdParam,
      body: approveWorkflowTaskSchema,
      response: workflowInstanceSchema,
      summary: '审批通过',
      command: workflowTaskCommand('workflow.task.approve'),
    }),
    selectableNextApprovers: op.get('/tasks/{taskId}/selectable-next-approvers', {
      access: { permission: 'workflow:task:handle' },
      params: workflowTaskIdParam,
      query: workflowSelectableNextApproversQuery,
      response: z.array(workflowSelectableNextApproverGroupSchema),
      summary: '下一节点自选审批人候选（每组限量，可按节点关键词搜索）',
    }),
    reject: op.post('/tasks/{taskId}/reject', {
      access: { permission: 'workflow:task:handle' },
      audit: { description: '审批驳回', recordResponseBody: false },
      params: workflowTaskIdParam,
      body: rejectWorkflowTaskSchema,
      response: workflowInstanceSchema,
      summary: '审批驳回',
      command: workflowTaskCommand('workflow.task.reject'),
    }),
    transfer: op.post('/tasks/{taskId}/transfer', {
      access: { permission: 'workflow:task:handle' },
      audit: { description: '转办任务', recordResponseBody: false },
      params: workflowTaskIdParam,
      body: transferWorkflowTaskSchema,
      response: workflowTaskSchema,
      summary: '转办',
      command: workflowTaskCommand('workflow.task.transfer'),
    }),
    reassign: op.post('/tasks/{taskId}/reassign', {
      access: { permission: 'workflow:instance:cancel' },
      audit: { description: '改派审批处理人', recordResponseBody: false },
      params: workflowTaskIdParam,
      body: reassignWorkflowTaskSchema,
      response: workflowTaskSchema,
      summary: '管理员改派处理人',
      command: {
        type: 'workflows.tasks.taskId.reassign.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    recall: op.post('/tasks/{taskId}/recall', {
      access: { permission: 'workflow:task:handle' },
      audit: { description: '撤回已办', recordResponseBody: false },
      params: workflowTaskIdParam,
      body: recallWorkflowTaskSchema,
      response: workflowInstanceSchema,
      summary: '撤回已办',
      command: {
        type: 'workflows.tasks.taskId.recall.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    consult: op.post('/tasks/{taskId}/consult', {
      access: { permission: 'workflow:task:handle' },
      audit: '发起协办',
      params: workflowTaskIdParam,
      body: createWorkflowConsultSchema,
      response: z.array(workflowTaskConsultSchema),
      summary: '发起协办',
      command: {
        type: 'workflows.tasks.taskId.consult.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    replyConsult: op.post('/instances/consults/{id}/reply', {
      access: { permission: 'workflow:task:handle' },
      audit: '回复协办意见',
      params: idParam,
      body: replyWorkflowConsultSchema,
      response: workflowTaskConsultSchema,
      summary: '回复协办意见',
      command: {
        type: 'workflows.instances.consults.id.reply.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    delegate: op.post('/tasks/{taskId}/delegate', {
      access: { permission: 'workflow:task:handle' },
      audit: { description: '委派任务', recordResponseBody: false },
      params: workflowTaskIdParam,
      body: delegateWorkflowTaskSchema,
      response: workflowTaskSchema,
      summary: '委派',
      command: workflowTaskCommand('workflow.task.delegate'),
    }),
    addSign: op.post('/tasks/{taskId}/add-sign', {
      access: { permission: 'workflow:task:handle' },
      audit: { description: '创建补充加签组', recordResponseBody: false },
      params: workflowTaskIdParam,
      body: addSignWorkflowTaskSchema,
      response: workflowAddSignResultSchema,
      summary: '创建补充加签组',
      command: workflowTaskCommand('workflow.task.add-sign'),
    }),
    reduceSign: op.post('/sign-groups/{groupId}/reduce', {
      access: { permission: ['workflow:task:handle', 'workflow:instance:cancel'] },
      audit: { description: '移除未办加签席位', recordResponseBody: false },
      params: workflowSignGroupIdParam,
      body: reduceSignWorkflowTaskSchema,
      response: workflowReduceSignResultSchema,
      summary: '组级减签',
      command: workflowTaskCommand('workflow.task.reduce-sign'),
    }),
    returnTask: op.post('/tasks/{taskId}/return', {
      access: { permission: 'workflow:task:handle' },
      audit: { description: '退回任务', recordResponseBody: false },
      params: workflowTaskIdParam,
      body: returnWorkflowTaskSchema,
      response: workflowInstanceSchema,
      summary: '退回',
      command: workflowTaskCommand('workflow.task.return'),
    }),
    urgeTask: op.post('/tasks/{taskId}/urge', {
      access: { permission: 'workflow:instance:create' },
      audit: '催办任务',
      params: workflowTaskIdParam,
      body: urgeWorkflowTaskSchema,
      response: workflowUrgeResultSchema,
      summary: '催办',
      command: {
        type: 'workflows.tasks.taskId.urge.post',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
    }),
    taskUrges: op.get('/tasks/{taskId}/urges', {
      access: { permission: 'workflow:instance:list' },
      params: workflowTaskIdParam,
      response: z.array(workflowTaskUrgeSchema),
      summary: '查询任务催办历史',
    }),
  },
  { auditModule: '工作流管理', tags: ['WorkflowInstances'] },
);
