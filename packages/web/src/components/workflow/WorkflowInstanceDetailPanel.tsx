import { getWorkflowNumberingFields, workflowAttachmentContract } from '@zenith/shared/workflow';
import { urlOf } from '@/lib/contract-query';
/**
 * 通用流程实例详情面板
 * 在 MyApplications / WorkflowMonitor / PendingApprovals 中复用
 */
import type { ReactNode } from 'react';
import { EntityContextView } from '@/components/entity-relations/EntityRelationButton';
import { useEffect, useState } from 'react';
import {
  Descriptions,
  Empty,
  Skeleton,
  Table,
  Tabs,
  TabPane,
  Tag,
  Typography,
  Button,
  Avatar,
  TextArea,
  Select,
  Toast,
  Popconfirm,
  Radio,
  RadioGroup,
  Tooltip,
} from '@douyinfe/semi-ui';
import { CornerUpLeft, Reply, Send, ShieldCheck, Undo2, X } from 'lucide-react';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form/interface';
import type {
  WorkflowDefinition,
  WorkflowFieldPermission,
  WorkflowInstance,
  WorkflowComment,
  WorkflowTask,
  WorkflowTaskConsult,
} from '@zenith/shared/workflow';
import { applyFieldPermissionsToFields, workflowInstanceContract, workflowTaskContract } from '@zenith/shared/workflow';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { contractKey, useApiMutation } from '@/lib/contract-query';
import { invalidateEntityRelations } from '@/lib/entity-relation-cache';
import { invalidateAfterTaskAction } from '@/hooks/queries/workflow-tasks';
import { ApiError } from '@/lib/query';
import { useAuth } from '@/hooks/useAuth';
import { usePermission } from '@/hooks/usePermission';
import { formatDateTime, formatDurationBetween } from '@/utils/date';
import DateTimeText from '@/components/DateTimeText';
import { renderEllipsis, EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import ApprovalTimeline from '@/components/ApprovalTimeline';
import { WorkflowApprovalGroupsPanel } from './WorkflowApprovalGroupsPanel';
import FileAttachment from '@/components/FileAttachment';
import { workflowFileToAttachment, type WorkflowUploadedFile } from '@/components/FileAttachment/utils';
import WorkflowFormRenderer from '@/pages/workflow/designer/components/WorkflowFormRenderer';
import BusinessFormHost, { type WorkflowBusinessFormApi } from '@/components/workflow/BusinessFormHost';
import WorkflowGraphView from './WorkflowGraphView';
import WorkflowPrintButton from './WorkflowPrintButton';
import WorkflowProcessLayout from './WorkflowProcessLayout';
import WorkflowPriorityTag from '@/components/workflow/WorkflowPriorityTag';
import { linearizeApprovalNodes, INSTANCE_STATUS_MAP, taskStatusDisplay } from './workflow-runtime';
import {
  resolveWorkflowCustomForm,
  resolveWorkflowDetailDefinition,
  resolveWorkflowFlowData,
  resolveWorkflowFormFields,
  resolveWorkflowFormSettings,
  resolveWorkflowFormType,
} from '@/utils/workflow-snapshot';

type FlowRecordKind = 'approve' | 'handler' | 'cc' | 'consult';

/** 流转记录行类型 → 展示标签（审批/办理/抄送任务与协办邀请同表对账） */
const FLOW_RECORD_KIND_TAG: Record<FlowRecordKind, { text: string; color: 'blue' | 'cyan' | 'grey' | 'purple' }> = {
  approve: { text: '审批', color: 'blue' },
  handler: { text: '办理', color: 'cyan' },
  cc: { text: '抄送', color: 'grey' },
  consult: { text: '协办', color: 'purple' },
};

/** 流转记录行：任务行与协办行动态合成，字段口径已在构造时统一 */
interface FlowRecordRow {
  key: string;
  kind: FlowRecordKind;
  nodeName: string;
  actor: string;
  activatedAt: string | null;
  actionAt: string | null;
  status: { text: string; color: string };
  suggestion: string | null;
  duration: string;
}

/** 流转记录列：与审批链时间线同源（instance.tasks + instance.consults），表格形态便于审计对账 */
const FLOW_RECORD_COLUMNS: ColumnProps<FlowRecordRow>[] = [
  {
    title: '类型',
    dataIndex: 'kind',
    width: 82,
    render: (v: FlowRecordKind) => (
      <Tag size="small" color={FLOW_RECORD_KIND_TAG[v].color}>
        {FLOW_RECORD_KIND_TAG[v].text}
      </Tag>
    ),
  },
  { title: '审批节点', dataIndex: 'nodeName', width: 130, render: renderEllipsis },
  { title: '处理人', dataIndex: 'actor', width: 160, render: renderEllipsis },
  {
    title: '激活时间',
    dataIndex: 'activatedAt',
    width: 165,
    className: 'table-cell-muted',
    render: (v: string | null) => (v ? <DateTimeText value={v} /> : EMPTY_PLACEHOLDER),
  },
  {
    title: '结束时间',
    dataIndex: 'actionAt',
    width: 165,
    className: 'table-cell-muted',
    render: (v: string | null) => (v ? <DateTimeText value={v} /> : EMPTY_PLACEHOLDER),
  },
  {
    title: '状态',
    dataIndex: 'status',
    width: 92,
    render: (v: FlowRecordRow['status']) => (
      <Tag size="small" color={v.color as 'green'}>
        {v.text}
      </Tag>
    ),
  },
  { title: '意见', dataIndex: 'suggestion', width: 180, render: renderEllipsis },
  { title: '耗时', dataIndex: 'duration', width: 100 },
];

interface Props {
  instance: WorkflowInstance | null;
  /** 业务入口直接提供已授权的业务资料，避免再走审批人视角接口。 */
  formContent?: ReactNode;
  /** 业务流程上下文只授予查看权限，不提供评论、撤回、打印等独立操作。 */
  readOnly?: boolean;
  definition?: WorkflowDefinition | null;
  loading?: boolean;
  extraActions?: ReactNode;
  /** 跳转到关联的父 / 子流程实例详情 */
  onOpenInstance?: (id: number) => void;
  /** 撤回已办成功后的回调（刷新详情） */
  onRecalled?: () => void;
  /** 查看者所处节点的字段权限（hidden 字段将被隐藏；edit 字段在 formEditable 时可编辑） */
  viewerFieldPermissions?: Record<string, WorkflowFieldPermission> | null;
  /** 是否允许编辑权限为 edit 的字段（当前待办处理人查看时为 true） */
  formEditable?: boolean;
  /**
   * formEditable 时暴露表单取值/校验 API，供审批提交前 validate 收集修改：
   * designer 表单为 Semi FormApi；custom 业务表单为组件注册的 WorkflowBusinessFormApi。
   */
  onFormApiReady?: (api: FormApi | WorkflowBusinessFormApi) => void;
  /** designer 表单值变化（仅 formEditable）：供「下一节点自选审批人」按待提交值求值分支 */
  onFormValuesChange?: (values: Record<string, unknown>) => void;
}

/** 流转记录显示范围：默认审批与协办（真实环节），可放开到抄送 / 全部留痕 */
type FlowRecordScope = 'approval' | 'with-cc' | 'all';

const FLOW_RECORD_SCOPE_OPTIONS: Array<{ value: FlowRecordScope; label: string }> = [
  { value: 'approval', label: '审批与协办' },
  { value: 'with-cc', label: '含抄送' },
  { value: 'all', label: '全部记录' },
];

/**
 * 合成流转记录行：按任务流转顺序输出，协办行紧跟其邀请任务。
 * 协办不影响节点状态，但属于协同留痕，默认范围就应看得到，不再需要单独开关。
 */
function buildFlowRecordRows(
  tasks: WorkflowTask[],
  consults: readonly WorkflowTaskConsult[],
  scope: FlowRecordScope,
): FlowRecordRow[] {
  const consultsByTask = new Map<number, WorkflowTaskConsult[]>();
  for (const c of [...consults].sort((a, b) => a.id - b.id)) {
    const list = consultsByTask.get(c.taskId) ?? [];
    list.push(c);
    consultsByTask.set(c.taskId, list);
  }
  const rows: FlowRecordRow[] = [];
  for (const t of [...tasks].sort((a, b) => a.id - b.id)) {
    const isCc = t.nodeType === 'ccNode';
    if (scope !== 'all' && (t.taskKind === 'excluded' || (isCc && scope === 'approval'))) continue;
    const kind: FlowRecordKind = isCc ? 'cc' : t.nodeType === 'handler' ? 'handler' : 'approve';
    rows.push({
      key: `task-${t.id}`,
      kind,
      nodeName: t.nodeName,
      actor: t.assigneeName ?? (t.assigneeId != null ? `#${t.assigneeId}` : EMPTY_PLACEHOLDER),
      activatedAt: t.activatedAt ?? null,
      actionAt: t.actionAt ?? null,
      // 文案/配色统一走 taskStatusDisplay：抄送任务送达即完成，显示「已抄送」而非「已跳过」
      status: taskStatusDisplay({ status: t.status, nodeType: t.nodeType }),
      suggestion: t.comment ?? null,
      duration:
        t.actionAt && t.activatedAt ? formatDurationBetween(t.activatedAt, t.actionAt) || '0秒' : EMPTY_PLACEHOLDER,
    });
    for (const c of consultsByTask.get(t.id) ?? []) {
      rows.push({
        key: `consult-${c.id}`,
        kind: 'consult',
        nodeName: t.nodeName,
        actor: `${c.inviterName ?? `用户#${c.inviterId}`} → ${c.consulteeName ?? `用户#${c.consulteeId}`}`,
        activatedAt: c.createdAt,
        actionAt: c.repliedAt ?? null,
        status: c.status === 'replied' ? { text: '已回复', color: 'green' } : { text: '待回复', color: 'amber' },
        suggestion: c.opinion ?? (c.question ? `问题：${c.question}` : null),
        duration: c.repliedAt ? formatDurationBetween(c.createdAt, c.repliedAt) || '0秒' : EMPTY_PLACEHOLDER,
      });
    }
  }
  return rows;
}

/** 流转记录：分段切换显示范围，审批任务与协办邀请同表对账 */
function FlowRecords({
  tasks,
  consults,
}: Readonly<{ tasks: WorkflowTask[]; consults: readonly WorkflowTaskConsult[] }>) {
  const [scope, setScope] = useState<FlowRecordScope>('approval');
  const rows = buildFlowRecordRows(tasks, consults, scope);
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
        <RadioGroup type="button" value={scope} onChange={(e) => setScope(e.target.value as FlowRecordScope)}>
          {FLOW_RECORD_SCOPE_OPTIONS.map((o) => (
            <Radio key={o.value} value={o.value}>
              {o.label}
            </Radio>
          ))}
        </RadioGroup>
        <Typography.Text type="tertiary" size="small">
          共 {rows.length} 条
        </Typography.Text>
      </div>
      <Table
        size="small"
        bordered
        dataSource={rows}
        rowKey="key"
        pagination={false}
        columns={FLOW_RECORD_COLUMNS}
        scroll={{ x: 1080 }}
        empty={<Empty title="暂无流转记录" />}
      />
    </>
  );
}

/** 流程沟通时间线（自由评论 + @提及 + 附件 + 回复引用），自管理状态与请求 */
function InstanceComments({
  instance,
  readOnly = false,
}: Readonly<{ instance: WorkflowInstance; readOnly?: boolean }>) {
  const [comments, setComments] = useState<WorkflowComment[]>(instance.comments ?? []);
  const [content, setContent] = useState('');
  const [mentions, setMentions] = useState<number[]>([]);
  const [attachments, setAttachments] = useState<WorkflowUploadedFile[]>([]);
  const [replyTo, setReplyTo] = useState<WorkflowComment | null>(null);
  const commentMutation = useApiMutation(workflowInstanceContract.addComment, {
    invalidate: (qc, _comment, { params }) => {
      void qc.invalidateQueries({
        queryKey: contractKey(workflowInstanceContract.detail, { params: { id: params.id } }),
      });
      void invalidateEntityRelations(qc);
    },
  });
  const submitting = commentMutation.isPending;

  useEffect(() => {
    setComments(instance.comments ?? []);
  }, [instance.id, instance.comments]);
  useEffect(() => {
    setReplyTo(null);
    setAttachments([]);
  }, [instance.id]);

  // @提及候选：发起人 + 各任务处理人（去重）
  const mentionOptions = (() => {
    const map = new Map<number, string>();
    if (instance.initiatorId) map.set(instance.initiatorId, instance.initiatorName ?? `用户#${instance.initiatorId}`);
    for (const t of instance.tasks ?? []) {
      if (t.assigneeId) map.set(t.assigneeId, t.assigneeName ?? `用户#${t.assigneeId}`);
    }
    return [...map.entries()].map(([value, label]) => ({ value, label }));
  })();

  const submit = async () => {
    const text = content.trim();
    if (!text) {
      Toast.warning('请输入评论内容');
      return;
    }
    try {
      const created = await commentMutation.mutateAsync({
        params: { id: instance.id },
        body: {
          content: text,
          mentions,
          attachments: attachments.map(({ fileId }) => ({ fileId })),
          parentId: replyTo?.id ?? null,
        },
      });
      if (!created) {
        Toast.error('评论失败');
        return;
      }
      setComments((prev) => [...prev, created]);
      setContent('');
      setMentions([]);
      setAttachments([]);
      setReplyTo(null);
    } catch (err) {
      // 业务错误已由请求层统一提示，这里只兜底非业务异常
      if (!(err instanceof ApiError)) Toast.error('评论失败');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {comments.length === 0 ? (
        <Empty title="暂无沟通记录" style={{ padding: '24px 0' }} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {comments.map((c) => (
            <div key={c.id} style={{ display: 'flex', gap: 8 }}>
              <Avatar size="small" src={c.userAvatar ?? undefined} style={{ flexShrink: 0 }}>
                {(c.userName ?? 'U').slice(0, 1)}
              </Avatar>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Typography.Text strong>{c.userName ?? `用户#${c.userId}`}</Typography.Text>
                  <Typography.Text type="tertiary" size="small">
                    <DateTimeText value={c.createdAt} />
                  </Typography.Text>
                  {!readOnly && instance.allowComment !== false && (
                    <Button theme="borderless" size="small" icon={<Reply size={12} />} onClick={() => setReplyTo(c)}>
                      回复
                    </Button>
                  )}
                </div>
                {c.parentSummary && (
                  <div
                    style={{
                      marginTop: 4,
                      padding: '4px 8px',
                      borderLeft: '2px solid var(--semi-color-border)',
                      background: 'var(--semi-color-fill-0)',
                      borderRadius: 'var(--semi-border-radius-small)',
                      fontSize: 12,
                      color: 'var(--semi-color-text-2)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {c.parentSummary.userName ?? '—'}：{c.parentSummary.content}
                  </div>
                )}
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginTop: 2 }}>{c.content}</div>
                {c.attachments && c.attachments.length > 0 && (
                  <div style={{ marginTop: 4 }}>
                    <FileAttachment
                      mode="view"
                      showTitle={false}
                      value={c.attachments.map((a, i) => workflowFileToAttachment(a, i))}
                    />
                  </div>
                )}
                {c.mentionNames && c.mentionNames.length > 0 && (
                  <div style={{ marginTop: 4, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {c.mentionNames.map((n) => (
                      <Tag key={n} size="small" color="light-blue">
                        @{n}
                      </Tag>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {readOnly ? null : instance.allowComment === false ? (
        <div
          style={{
            borderTop: '1px solid var(--semi-color-border)',
            paddingTop: 12,
            color: 'var(--semi-color-text-2)',
            fontSize: 13,
          }}
        >
          该流程已关闭评论
        </div>
      ) : (
        <div
          style={{
            borderTop: '1px solid var(--semi-color-border)',
            paddingTop: 12,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          {replyTo && (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '4px 8px',
                background: 'var(--semi-color-fill-0)',
                borderRadius: 'var(--semi-border-radius-small)',
                fontSize: 12,
                color: 'var(--semi-color-text-2)',
              }}
            >
              <span
                style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                回复 {replyTo.userName ?? `用户#${replyTo.userId}`}：{replyTo.content}
              </span>
              <Button
                theme="borderless"
                size="small"
                icon={<X size={12} />}
                onClick={() => setReplyTo(null)}
                aria-label="取消回复"
              />
            </div>
          )}
          <TextArea
            value={content}
            onChange={setContent}
            placeholder={replyTo ? `回复 ${replyTo.userName ?? '评论'}…` : '发表评论，与流程相关人员沟通…'}
            autosize={{ minRows: 2, maxRows: 5 }}
            maxCount={2000}
          />
          <FileAttachment
            mode="edit"
            uploadPath={urlOf(workflowAttachmentContract.upload)}
            uploadData={{ instanceId: instance.id }}
            showTitle={false}
            limit={5}
            value={attachments.map((a, i) => workflowFileToAttachment(a, i))}
            onChange={(items) =>
              setAttachments(
                items.map((a) => ({
                  fileId: a.fileId,
                  name: a.file.originalName,
                  url: a.file.url,
                  size: a.file.size,
                  mimeType: a.file.mimeType,
                })),
              )
            }
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between' }}>
            <Select
              multiple
              filter
              placeholder="提醒谁（@提及）"
              value={mentions}
              onChange={(v) => setMentions((v as number[]) ?? [])}
              optionList={mentionOptions}
              maxTagCount={3}
              showRestTagsPopover
              style={{ flex: 1, minWidth: 0 }}
              showClear
            />
            <Button theme="solid" type="primary" icon={<Send size={14} />} loading={submitting} onClick={submit}>
              发送
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** 流程详情加载骨架屏（替代居中 Spin，减少跳动），发起/审批详情共用 */
export function WorkflowDetailSkeleton() {
  const placeholder = (
    <div style={{ padding: '16px 20px' }}>
      <Skeleton.Title style={{ width: 260, height: 22, marginBottom: 16 }} />
      <Skeleton.Paragraph rows={2} style={{ width: '55%', marginBottom: 28 }} />
      <Skeleton.Title style={{ width: 120, height: 18, marginBottom: 14 }} />
      <Skeleton.Paragraph rows={6} />
    </div>
  );
  return (
    <Skeleton active loading placeholder={placeholder}>
      <span />
    </Skeleton>
  );
}

export default function WorkflowInstanceDetailPanel({
  instance,
  definition,
  loading,
  extraActions,
  onOpenInstance,
  onRecalled,
  viewerFieldPermissions,
  formEditable = false,
  onFormApiReady,
  onFormValuesChange,
  formContent,
  readOnly = false,
}: Readonly<Props>) {
  const { user } = useAuth();
  const { hasPermission } = usePermission();
  // 撤回已办让实例回到我的节点：已办 / 待办 / 详情 / 监控与任务动作同一失效口径（响应即所属实例）
  const recallMutation = useApiMutation(workflowTaskContract.recall, {
    invalidate: (qc, recalled) => invalidateAfterTaskAction(qc, recalled.id),
  });
  if (loading && !instance) {
    return <WorkflowDetailSkeleton />;
  }
  if (!instance) {
    return <Empty title="暂无数据" />;
  }
  const statusInfo = INSTANCE_STATUS_MAP[instance.status];
  // 撤回已办：当前用户在运行中实例上最近一次已通过/驳回的任务
  const myRecallableTask =
    !readOnly && instance.status === 'running' && user
      ? [...(instance.tasks ?? [])]
          .reverse()
          .find((t) => t.assigneeId === user.id && (t.status === 'approved' || t.status === 'rejected'))
      : null;
  const handleRecall = async () => {
    if (!myRecallableTask) return;
    try {
      await recallMutation.mutateAsync({ params: { taskId: myRecallableTask.id }, body: {} });
      Toast.success('已撤回');
      onRecalled?.();
    } catch (err) {
      if (!(err instanceof ApiError)) Toast.error('撤回失败');
    }
  };
  const consults = instance.consults ?? [];
  // 流转记录：真实审批任务（排除运行时留痕行与抄送节点）+ 协办邀请，口径与审批链徽标一致
  const flowTasks = (instance.tasks ?? []).filter((t) => t.taskKind !== 'excluded' && t.taskKind !== 'cc');
  const flowRecordCount = flowTasks.length + consults.length;
  const effectiveDefinition = resolveWorkflowDetailDefinition(instance, definition);
  // 历史实例渲染冻结快照（发起时绑定），不受表单后续修改影响；无快照时回退到当前表单
  const formFields = resolveWorkflowFormFields(instance, effectiveDefinition);
  // 按查看者节点字段权限过滤：hidden 移除、非 edit 只读（未传权限时原样渲染，兼容监控/发起人视角）
  const visibleFormFields = applyFieldPermissionsToFields(formFields, viewerFieldPermissions ?? undefined);
  const formSettings = resolveWorkflowFormSettings(instance, effectiveDefinition);
  const formType = resolveWorkflowFormType(instance, effectiveDefinition);
  const customForm = resolveWorkflowCustomForm(instance, effectiveDefinition);
  const hasFormFields = visibleFormFields.length > 0;
  const flowData = resolveWorkflowFlowData(instance, effectiveDefinition) ?? null;
  const childInstances = instance.childInstances ?? [];
  const activeNodeNames =
    instance.currentNodeNames && instance.currentNodeNames.length > 0
      ? instance.currentNodeNames
      : instance.currentNodeName
        ? [instance.currentNodeName]
        : [];

  const renderFormData = () => {
    if (formContent !== undefined) return formContent;
    // 自定义业务表单（custom）/ 业务系统主导（external）：渲染业务页面
    // custom 且当前处理人具有可编辑字段权限时以 approve 模式渲染（组件注册 API 供提交时取值）；
    // external 业务数据归属业务系统，审批时恒为只读查看
    if (formType === 'custom' || formType === 'external') {
      const businessEditable = formEditable && formType === 'custom';
      return (
        <BusinessFormHost
          key={businessEditable ? `biz-approve-${instance.id}` : `biz-view-${instance.id}`}
          customForm={customForm}
          mode={businessEditable ? 'approve' : 'view'}
          container="sheet"
          definitionId={instance.definitionId}
          instanceId={instance.id}
          value={(instance.formData as Record<string, unknown>) ?? {}}
          bizType={instance.bizType ?? null}
          bizId={instance.bizId ?? null}
          readOnly={!businessEditable}
          getFormApi={businessEditable ? onFormApiReady : undefined}
        />
      );
    }
    if (hasFormFields) {
      return (
        <WorkflowFormRenderer
          attachmentInstanceId={instance.id}
          instanceSerialNo={instance.serialNo}
          key={formEditable ? `edit-${instance.id}` : `view-${instance.id}`}
          fields={visibleFormFields}
          initValues={(instance.formData as Record<string, unknown>) ?? {}}
          readOnly={!formEditable}
          readOnlyAsText
          getFormApi={formEditable ? onFormApiReady : undefined}
          onValueChange={formEditable ? onFormValuesChange : undefined}
          settings={formSettings}
        />
      );
    }
    // 有表单定义但当前节点全部字段被隐藏：给出提示而非回退展示原始数据，避免泄露 hidden 字段值
    if (formFields.length > 0) {
      return <Empty title="当前节点无可见表单字段" />;
    }
    const formatValue = (v: unknown): string => {
      if (v === null || v === undefined) return '';
      if (typeof v === 'object') return JSON.stringify(v);
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
      return JSON.stringify(v);
    };
    if (instance.formData && Object.keys(instance.formData).length > 0) {
      return (
        <Descriptions data={Object.entries(instance.formData).map(([k, v]) => ({ key: k, value: formatValue(v) }))} />
      );
    }
    return <Empty title="无表单数据" />;
  };

  const header = (
    <>
      <div
        style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}
      >
        <Typography.Title heading={5} style={{ margin: 0, lineHeight: 1.4, flex: 1, minWidth: 0 }}>
          {instance.title}
        </Typography.Title>
        <div style={{ flexShrink: 0, marginTop: 2, display: 'flex', alignItems: 'center', gap: 6 }}>
          {(instance.priority === 'high' || instance.priority === 'urgent') && (
            <WorkflowPriorityTag priority={instance.priority} />
          )}
          {statusInfo ? (
            <Tag color={statusInfo.color}>{statusInfo.text}</Tag>
          ) : (
            <span style={{ fontSize: 13 }}>{instance.status}</span>
          )}
        </div>
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 5,
          fontSize: 12,
          color: 'var(--semi-color-text-2)',
          flexWrap: 'wrap',
        }}
      >
        {instance.serialNo && (
          <>
            <Tag size="small" color="grey" style={{ cursor: 'default' }}>
              {instance.serialNo}
            </Tag>
            <span>·</span>
          </>
        )}
        <span>{instance.definitionName ?? '—'}</span>
        {effectiveDefinition?.categoryName && (
          <>
            <span>·</span>
            <Tag size="small" color="blue" style={{ cursor: 'default' }}>
              {effectiveDefinition.categoryName}
            </Tag>
          </>
        )}
        <span>·</span>
        <span>{instance.initiatorName ?? '—'}</span>
        <span>·</span>
        <span>
          <DateTimeText value={instance.createdAt} />
        </span>
        {activeNodeNames.length > 0 && (
          <>
            <span>·</span>
            <span>当前节点</span>
            {activeNodeNames.map((name) => (
              <Tag key={name} size="small" color="cyan" style={{ cursor: 'default' }}>
                {name}
              </Tag>
            ))}
          </>
        )}
      </div>
      {instance.status === 'suspended' && (
        <div
          style={{
            marginTop: 8,
            padding: '6px 10px',
            borderRadius: 'var(--semi-border-radius-medium)',
            background: 'var(--semi-color-warning-light-default)',
            fontSize: 12,
            color: 'var(--semi-color-warning-dark)',
          }}
        >
          该流程已挂起{instance.suspendedAt ? `（${formatDateTime(instance.suspendedAt)}）` : ''}
          ，待办暂不可处理，自动推进作业已暂停。
          {instance.suspendReason ? ` 原因：${instance.suspendReason}` : ''}
        </div>
      )}
      {instance.parentInstanceId ||
      extraActions ||
      myRecallableTask ||
      instance.archive ||
      (!readOnly && instance.status !== 'draft' && hasPermission('workflow:instance:print')) ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
          {instance.parentInstanceId ? (
            <Button
              theme="borderless"
              size="small"
              icon={<CornerUpLeft size={14} />}
              disabled={!onOpenInstance}
              onClick={() => onOpenInstance?.(instance.parentInstanceId as number)}
            >
              来自父流程实例 #{instance.parentInstanceId}
            </Button>
          ) : null}
          {/* 草稿尚无审批链与流水号，不提供打印；其余状态按打印权限提供当前快照的 PDF */}
          {!readOnly && instance.status !== 'draft' && hasPermission('workflow:instance:print') ? (
            <WorkflowPrintButton instanceId={instance.id} />
          ) : null}
          {instance.archive ? (
            <Tooltip
              content={`办结时固化的 PDF 存证 · ${formatDateTime(instance.archive.archivedAt)} · SHA-256 ${instance.archive.sha256.slice(0, 16)}…`}
            >
              <Tag size="small" color="green" prefixIcon={<ShieldCheck size={12} />} style={{ cursor: 'default' }}>
                已归档
              </Tag>
            </Tooltip>
          ) : null}
          {extraActions}
          {myRecallableTask ? (
            <Popconfirm
              title="撤回我刚做的处理？"
              content="后续节点已处理时无法撤回。"
              onConfirm={() => void handleRecall()}
            >
              <Button theme="borderless" size="small" type="warning" icon={<Undo2 size={14} />}>
                撤回我的处理
              </Button>
            </Popconfirm>
          ) : null}
        </div>
      ) : null}
    </>
  );

  const chainContent = (
    <ApprovalTimeline
      approvalActivations={instance.approvalActivations}
      childInstances={instance.childInstances ?? []}
      tasks={instance.tasks ?? []}
      consults={consults}
      flowNodes={instance.predictedPath ?? linearizeApprovalNodes(flowData)}
      initiator={{ name: instance.initiatorName, avatar: instance.initiatorAvatar, submittedAt: instance.createdAt }}
      instanceStatus={instance.status}
      finishedAt={instance.updatedAt}
      currentUserId={user?.id}
    />
  );

  const graphContent = (
    <WorkflowGraphView
      flowData={flowData}
      tasks={instance.tasks ?? []}
      consults={consults}
      instanceStatus={instance.status}
      formFields={getWorkflowNumberingFields(formType, formFields, customForm)}
      height="calc(100vh - 160px)"
    />
  );

  return (
    <WorkflowProcessLayout
      persistKey="workflow-detail"
      header={header}
      chain={chainContent}
      graph={graphContent}
      left={
        <Tabs collapsible="auto" type="line">
          <TabPane tab="表单" itemKey="form">
            {renderFormData()}
            {effectiveDefinition?.description ? (
              <div style={{ marginTop: 16, color: 'var(--semi-color-text-2)', fontSize: 13 }}>
                <Typography.Text type="tertiary">流程说明：{effectiveDefinition.description}</Typography.Text>
              </div>
            ) : null}
          </TabPane>
          <TabPane
            tab={`沟通${instance.comments && instance.comments.length > 0 ? ` (${instance.comments.length})` : ''}`}
            itemKey="comments"
          >
            <InstanceComments key={instance.id} instance={instance} readOnly={readOnly} />
          </TabPane>
          {consults.length > 0 && (
            <TabPane tab={`协办 (${consults.length})`} itemKey="consults">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {consults.map((c: WorkflowTaskConsult) => (
                  <div key={c.id}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <Typography.Text strong>{c.inviterName ?? `用户#${c.inviterId}`}</Typography.Text>
                      <Typography.Text type="tertiary" size="small">
                        邀请
                      </Typography.Text>
                      <Typography.Text strong>{c.consulteeName ?? `用户#${c.consulteeId}`}</Typography.Text>
                      <Typography.Text type="tertiary" size="small">
                        协办
                      </Typography.Text>
                      {c.nodeName && (
                        <Tag size="small" color="grey">
                          {c.nodeName}
                        </Tag>
                      )}
                      {c.status === 'pending' ? (
                        <Tag size="small" color="amber">
                          待回复
                        </Tag>
                      ) : (
                        <Tag size="small" color="green">
                          已回复
                        </Tag>
                      )}
                      <Typography.Text type="tertiary" size="small">
                        <DateTimeText value={c.repliedAt ?? c.createdAt} />
                      </Typography.Text>
                    </div>
                    {c.question && (
                      <div style={{ marginTop: 4, color: 'var(--semi-color-text-2)' }}>问题：{c.question}</div>
                    )}
                    {c.opinion && <div style={{ marginTop: 4 }}>意见：{c.opinion}</div>}
                  </div>
                ))}
              </div>
            </TabPane>
          )}
          {childInstances.length > 0 && (
            <TabPane tab={`子流程 (${childInstances.length})`} itemKey="children">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {childInstances.map((c) => {
                  const ci = INSTANCE_STATUS_MAP[c.status];
                  return (
                    <div
                      key={c.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '8px 12px',
                        border: '1px solid var(--semi-color-border)',
                        borderRadius: 'var(--semi-border-radius-medium)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        {ci ? (
                          <Tag color={ci.color} size="small">
                            {ci.text}
                          </Tag>
                        ) : (
                          <Tag size="small">{c.status}</Tag>
                        )}
                        <Typography.Text ellipsis={{ showTooltip: true }} style={{ maxWidth: 320 }}>
                          {c.title}
                        </Typography.Text>
                        <Typography.Text type="tertiary" size="small">
                          #{c.id} · <DateTimeText value={c.createdAt} />
                        </Typography.Text>
                      </div>
                      <Button
                        theme="borderless"
                        size="small"
                        disabled={!onOpenInstance}
                        onClick={() => onOpenInstance?.(c.id)}
                      >
                        查看
                      </Button>
                    </div>
                  );
                })}
              </div>
            </TabPane>
          )}
          <TabPane tab={`流转记录${flowRecordCount > 0 ? ` (${flowRecordCount})` : ''}`} itemKey="flow-records">
            <FlowRecords key={instance.id} tasks={instance.tasks ?? []} consults={consults} />
          </TabPane>
          {!!instance.approvalActivations?.length && (
            <TabPane tab="审批明细" itemKey="approval-groups">
              <WorkflowApprovalGroupsPanel
                activations={instance.approvalActivations}
                tasks={instance.tasks ?? []}
                consults={consults}
                allowActions={!readOnly}
              />
            </TabPane>
          )}
          <TabPane tab="关联信息" itemKey="relations">
            <EntityContextView entityType="workflow.instance" entityKey={String(instance.id)} />
          </TabPane>
        </Tabs>
      }
    />
  );
}
