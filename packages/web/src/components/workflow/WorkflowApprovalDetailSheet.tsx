import { workflowAttachmentContract } from '@zenith/shared/workflow';
import { urlOf } from '@/lib/contract-query';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useDebouncedValue } from '@tanstack/react-pacer';
import { AppModal } from '@/components/AppModal';
import {
  Banner,
  Button,
  Dropdown,
  Form,
  Select,
  Space,
  Spin,
  SplitButtonGroup,
  Toast,
  Typography,
} from '@douyinfe/semi-ui';
import { ChevronDown } from 'lucide-react';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form/interface';
import type {
  WorkflowActionButtonConfig,
  WorkflowDefinition,
  WorkflowFieldPermission,
  WorkflowInstance,
  WorkflowTask,
} from '@zenith/shared/workflow';
import {
  hasEditableFieldPermission,
  isWorkflowBaseApprovalTask,
  resolveWorkflowActionButton as resolveButton,
  WORKFLOW_RETURN_TO_INITIATOR_KEY,
} from '@zenith/shared/workflow';
import { resolveRejectTargetHint } from '@/utils/workflow-reject';
import { resolveWorkflowDetailDefinition, pickPendingConditionValues } from '@/utils/workflow-snapshot';
import { useQuickPhrases } from '@/hooks/useQuickPhrases';
import type { SignatureInput } from '@zenith/shared/core';
import FileAttachment from '@/components/FileAttachment';
import { workflowFileToAttachment, type WorkflowUploadedFile } from '@/components/FileAttachment/utils';
import WorkflowInstanceDetailPanel, { WorkflowDetailSkeleton } from '@/components/workflow/WorkflowInstanceDetailPanel';
import BusinessFormHost, { type WorkflowBusinessFormApi } from '@/components/workflow/BusinessFormHost';
import WorkflowSideSheet from '@/components/workflow/WorkflowSideSheet';
import {
  useWorkflowInstanceWithDefinition,
  useWorkflowSelectableNextApprovers,
  useWorkflowUserOptions,
  workflowInstanceWithDefinitionQueryOptions,
  type WorkflowNextApproverSearch,
} from '@/hooks/queries/workflow-shared';
import {
  invalidateAfterTaskAction,
  useWorkflowTaskAction,
  type WorkflowTaskActionVariables,
} from '@/hooks/queries/workflow-tasks';

type ApprovalInitialAction = 'approve' | 'reject' | null;
const SignatureField = lazy(() => import('@/components/signature/SignatureField'));
type AddSignPosition = 'before' | 'after' | 'parallel';
type AddSignMode = 'and' | 'or';

type UploadedFile = WorkflowUploadedFile;

type ActionAttachmentKey = 'approve' | 'reject' | 'transfer' | 'delegate' | 'addSign' | 'return';
const EMPTY_ACTION_ATTACHMENTS: Record<ActionAttachmentKey, UploadedFile[]> = {
  approve: [],
  reject: [],
  transfer: [],
  delegate: [],
  addSign: [],
  return: [],
};

interface Props {
  instanceId: number | null;
  taskId: number | null;
  visible: boolean;
  initialAction?: ApprovalInitialAction;
  title?: string;
  onClose: () => void;
  onActionDone?: (result: 'agreed' | 'declined' | 'processed') => void;
}

// 按钮默认值（启用态 / 文案 / 意见标签）统一取 shared 的 WORKFLOW_ACTION_BUTTON_DEFAULTS，
// 与设计器「操作按钮」页、服务端动作校验同一份事实源，避免三处漂移
function appendPhrase(formApi: FormApi | null, text: string) {
  if (!formApi) return;
  const cur = (formApi.getValue('comment') as string | undefined) ?? '';
  formApi.setValue('comment', cur ? `${cur} ${text}` : text);
}

/** 通用审批文案集合：节点配置里的这些值视为"未定制"，办理节点按执行语义替换 */
const GENERIC_APPROVE_LABELS = new Set(['同意', '通过']);
const GENERIC_REJECT_LABELS = new Set(['拒绝', '驳回']);

/** 办理(handler)任务的动作文案：办理是执行动作而非审批意见，默认文案替换为「完成办理/无法办理」 */
export function resolveTaskActionLabel(
  displayName: string | undefined,
  key: 'approve' | 'reject',
  isHandlerTask: boolean,
): string {
  const generic = key === 'approve' ? GENERIC_APPROVE_LABELS : GENERIC_REJECT_LABELS;
  const fallback = key === 'approve' ? '同意' : '拒绝';
  const handlerLabel = key === 'approve' ? '完成办理' : '无法办理';
  const label = displayName ?? fallback;
  return isHandlerTask && generic.has(label) ? handlerLabel : label;
}

export default function WorkflowApprovalDetailSheet({
  instanceId,
  taskId,
  visible,
  initialAction = null,
  title = '申请详情',
  onClose,
  onActionDone,
}: Readonly<Props>) {
  const queryClient = useQueryClient();
  const approveFormApi = useRef<FormApi | null>(null);
  const businessActionFormApi = useRef<WorkflowBusinessFormApi | null>(null);
  const rejectFormApi = useRef<FormApi | null>(null);
  const transferFormApi = useRef<FormApi | null>(null);
  const delegateFormApi = useRef<FormApi | null>(null);
  const addSignFormApi = useRef<FormApi | null>(null);
  const returnFormApi = useRef<FormApi | null>(null);
  const initialActionKeyRef = useRef<string | null>(null);

  const [approveVisible, setApproveVisible] = useState(false);
  const [rejectVisible, setRejectVisible] = useState(false);
  const [transferVisible, setTransferVisible] = useState(false);
  const [delegateVisible, setDelegateVisible] = useState(false);
  const [addSignVisible, setAddSignVisible] = useState(false);
  const [returnVisible, setReturnVisible] = useState(false);
  const [viewId, setViewId] = useState<number | null>(instanceId);
  const [rejectInstance, setRejectInstance] = useState<WorkflowInstance | null>(null);
  const [rejectDef, setRejectDef] = useState<WorkflowDefinition | null>(null);
  const [rejectHintLoading, setRejectHintLoading] = useState(false);
  const [actionAttachments, setActionAttachments] = useState<Record<ActionAttachmentKey, UploadedFile[]>>(() => ({
    ...EMPTY_ACTION_ATTACHMENTS,
  }));
  const [approveSignature, setApproveSignature] = useState<SignatureInput | null>(null);
  const { userOptions, ensureLoaded: ensureUserOptions } = useWorkflowUserOptions();
  const [selectedNextApprovers, setSelectedNextApprovers] = useState<Record<string, number[]>>({});
  // 远程搜索会把候选换成另一批人：已选中者的姓名单独记住，标签不退化成「用户#id」
  const [selectedNextApproverNames, setSelectedNextApproverNames] = useState<Record<number, string>>({});
  // 候选被服务端限量截断（truncated）的组按组远程搜索；防抖后再发请求
  const [nextApproverSearch, setNextApproverSearch] = useState<WorkflowNextApproverSearch | null>(null);
  const [debouncedNextApproverSearch] = useDebouncedValue(nextApproverSearch, { wait: 300 });
  // 审批表单里尚未提交、参与分支条件求值的值：切换分支时及时换出对应的选人控件
  const [pendingFormValues, setPendingFormValues] = useState<Record<string, unknown>>({});
  const [debouncedPendingFormValues] = useDebouncedValue(pendingFormValues, { wait: 300 });
  const resetNextApprovers = useCallback(() => {
    setSelectedNextApprovers({});
    setSelectedNextApproverNames({});
    setNextApproverSearch(null);
  }, []);
  const [addSignPosition, setAddSignPosition] = useState<AddSignPosition>('after');
  const [signMode, setSignMode] = useState<AddSignMode>('and');
  const { renderPhraseBar, phraseManageModal } = useQuickPhrases();
  const detailQuery = useWorkflowInstanceWithDefinition(viewId, visible);
  const detail = detailQuery.data?.instance ?? null;
  const detailDef = detailQuery.data?.definition ?? null;
  const detailLoading = detailQuery.isFetching;

  const setAttachmentsFor = useCallback((key: ActionAttachmentKey, files: UploadedFile[]) => {
    setActionAttachments((prev) => ({ ...prev, [key]: files }));
  }, []);
  const resetActionAttachments = useCallback(() => {
    setActionAttachments({ ...EMPTY_ACTION_ATTACHMENTS });
  }, []);
  const ensureUploadSatisfied = (btn: WorkflowActionButtonConfig, key: ActionAttachmentKey): boolean => {
    if ((btn.uploadMode ?? 'hidden') === 'required' && actionAttachments[key].length === 0) {
      Toast.error('请上传附件后再提交');
      return false;
    }
    return true;
  };
  const attachmentsPayload = (key: ActionAttachmentKey): Array<{ fileId: string }> | undefined =>
    actionAttachments[key].length > 0 ? actionAttachments[key].map(({ fileId }) => ({ fileId })) : undefined;
  const renderAttachmentField = (btn: WorkflowActionButtonConfig, key: ActionAttachmentKey) => {
    const mode = btn.uploadMode ?? 'hidden';
    if (mode === 'hidden') return null;
    return (
      <div style={{ marginTop: 12 }}>
        <Typography.Text strong>
          附件{mode === 'required' ? <span style={{ color: 'var(--semi-color-danger)' }}> *</span> : null}
        </Typography.Text>
        <div style={{ marginTop: 6 }}>
          <FileAttachment
            mode="edit"
            uploadPath={urlOf(workflowAttachmentContract.upload)}
            uploadData={viewId ? { instanceId: viewId } : undefined}
            showTitle={false}
            limit={5}
            value={actionAttachments[key].map((a, i) => workflowFileToAttachment(a, i))}
            onChange={(items) =>
              setAttachmentsFor(
                key,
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
        </div>
      </div>
    );
  };

  useEffect(() => {
    if (visible) setViewId(instanceId);
  }, [visible, instanceId]);

  // 切换实例 / 任务时清空待提交表单值，避免把上一条的编辑带入当前选人分支
  useEffect(() => {
    setPendingFormValues({});
  }, [instanceId, taskId]);

  useEffect(() => {
    if (!visible) {
      setRejectInstance(null);
      setRejectDef(null);
      setApproveVisible(false);
      setRejectVisible(false);
      setTransferVisible(false);
      setDelegateVisible(false);
      setAddSignVisible(false);
      setReturnVisible(false);
      resetActionAttachments();
      setApproveSignature(null);
      resetNextApprovers();
      initialActionKeyRef.current = null;
    }
  }, [resetActionAttachments, resetNextApprovers, visible]);

  const currentTask: WorkflowTask | null = useMemo(() => {
    if (!detail || taskId == null) return null;
    return detail.tasks?.find((t) => t.id === taskId) ?? null;
  }, [detail, taskId]);

  const actionButtons = currentTask?.actionButtons ?? null;
  const currentDetailDefinition = useMemo(
    () => resolveWorkflowDetailDefinition(detail, detailDef),
    [detail, detailDef],
  );
  const btnApprove = useMemo(() => resolveButton(actionButtons, 'approve'), [actionButtons]);
  const btnReject = useMemo(() => resolveButton(actionButtons, 'reject'), [actionButtons]);
  const btnTransfer = useMemo(() => resolveButton(actionButtons, 'transfer'), [actionButtons]);
  const btnDelegate = useMemo(() => resolveButton(actionButtons, 'delegate'), [actionButtons]);
  const btnAddSign = useMemo(() => resolveButton(actionButtons, 'addSign'), [actionButtons]);
  const btnReturn = useMemo(() => resolveButton(actionButtons, 'return'), [actionButtons]);

  const canAddSign =
    !!currentTask &&
    (detail?.approvalActivations ?? []).some((activation) =>
      activation.slots.some((slot) => isWorkflowBaseApprovalTask(currentTask, slot, currentTask.id)),
    );

  const returnTargetOptions = useMemo(() => {
    if (!currentDetailDefinition || !currentTask || !detail) return [] as Array<{ label: string; value: string }>;
    const flow = currentDetailDefinition.flowData;
    if (!flow) return [];
    const currentNode = flow.nodes.find((n) => n.data.key === currentTask.nodeKey);
    if (!currentNode) return [];

    const nodeById = new Map(flow.nodes.map((n) => [n.id, n]));
    const inEdges = new Map<string, string[]>();
    for (const edge of flow.edges ?? []) {
      const targetNode = nodeById.get(edge.target);
      if (edge.isException || targetNode?.data.type === 'catchNode') continue;
      const prev = inEdges.get(edge.target) ?? [];
      prev.push(edge.source);
      inEdges.set(edge.target, prev);
    }

    const ancestorKeys = new Set<string>();
    const visited = new Set<string>();
    const queue = [...(inEdges.get(currentNode.id) ?? [])];
    while (queue.length > 0) {
      const id = queue.shift();
      if (!id || visited.has(id)) continue;
      visited.add(id);
      const node = nodeById.get(id);
      if (node) ancestorKeys.add(node.data.key);
      for (const parentId of inEdges.get(id) ?? []) queue.push(parentId);
    }

    const approvedNodeKeys = new Set(
      (detail.tasks ?? []).filter((t) => t.id !== currentTask.id && t.status === 'approved').map((t) => t.nodeKey),
    );

    return (
      flow.nodes
        .filter(
          (n) =>
            (n.data.type === 'approve' || n.data.type === 'handler') &&
            ancestorKeys.has(n.data.key) &&
            approvedNodeKeys.has(n.data.key),
        )
        .map((n) => ({ label: n.data.label ?? n.data.key, value: n.data.key }))
        // 恒定提供「退回发起人」：首个审批节点没有前序节点时也能退回补材料重提
        .concat([{ label: '发起人（退回修改后重新提交）', value: WORKFLOW_RETURN_TO_INITIATOR_KEY }])
    );
  }, [currentDetailDefinition, currentTask, detail]);

  const defaultReturnTargetKeys = useMemo(
    () =>
      btnReturn.jumpToNodeKey && returnTargetOptions.some((item) => item.value === btnReturn.jumpToNodeKey)
        ? [btnReturn.jumpToNodeKey]
        : [],
    [btnReturn.jumpToNodeKey, returnTargetOptions],
  );

  // 审批弹窗打开时，向服务端拉取「紧邻下一审批节点」中需当前审批人选人的 approverSelect 候选分组。
  // 候选人已按各节点 selectScope（成员/角色/部门/用户组）在服务端解析收窄，前端无需自行计算范围。
  // 审批操作可用时（pending 且为当前实例）即预取「下一节点自选审批人」候选：
  // 既供审批弹窗使用，也用于判断「同意」能否走一键快速通道（无下游自选才允许）。
  const nextApproversEnabled =
    visible && taskId != null && detail?.id === instanceId && currentTask?.status === 'pending';
  const pendingConditionValues = useMemo(
    () => pickPendingConditionValues(currentDetailDefinition?.flowData, debouncedPendingFormValues),
    [currentDetailDefinition, debouncedPendingFormValues],
  );
  const nextApproversQuery = useWorkflowSelectableNextApprovers(
    taskId,
    nextApproversEnabled,
    undefined,
    pendingConditionValues,
  );
  const selectedNextGroups = nextApproversEnabled ? (nextApproversQuery.data ?? []) : [];
  const hasApproverSelectDownstream = selectedNextGroups.length > 0;
  // 仅 truncated 的组会发起：只取该节点按关键词过滤后的候选
  const nextApproverSearchQuery = useWorkflowSelectableNextApprovers(
    taskId,
    nextApproversEnabled && !!debouncedNextApproverSearch,
    debouncedNextApproverSearch ?? undefined,
    pendingConditionValues,
  );

  // 一键快速同意的门槛：通过按钮无必填附件、节点无意见必填 / 签名要求、且下一节点无需自选审批人。
  const currentNodeConfig = useMemo(
    () => currentDetailDefinition?.flowData?.nodes.find((n) => n.data.key === currentTask?.nodeKey)?.data ?? null,
    [currentDetailDefinition, currentTask],
  );
  const hasBusinessActionForm = !!currentDetailDefinition?.customForm?.actionComponent;
  const approveNeedsModal =
    hasBusinessActionForm ||
    btnApprove.uploadMode === 'required' ||
    (currentNodeConfig?.operations?.includes('opinionRequired') ?? false) ||
    (currentTask?.signaturePolicy ?? 'none') !== 'none' ||
    hasApproverSelectDownstream;
  const canQuickApprove = !approveNeedsModal && !nextApproversQuery.isFetching;

  // 节点表单字段权限：hidden 过滤 + edit 可编辑（仅当前待办处理人可编辑）
  const viewerFieldPermissions = (currentNodeConfig?.fieldPermissions ?? null) as Record<
    string,
    WorkflowFieldPermission
  > | null;
  const formEditable =
    currentTask?.status === 'pending' &&
    detail?.id === instanceId &&
    hasEditableFieldPermission(viewerFieldPermissions);
  // designer 表单为 Semi FormApi；custom 业务表单为组件注册的 WorkflowBusinessFormApi，二者均暴露 validate()
  const detailFormApi = useRef<FormApi | WorkflowBusinessFormApi | null>(null);

  /** 校验并收集「可编辑」字段的修改值；无可编辑字段返回 undefined，校验失败抛错 */
  const collectFormUpdates = async (): Promise<Record<string, unknown> | undefined> => {
    if (!formEditable || !viewerFieldPermissions) return undefined;
    const api = detailFormApi.current;
    if (!api) return undefined;
    try {
      const values = await (api.validate as () => Promise<Record<string, unknown>>)();
      const updates: Record<string, unknown> = {};
      for (const [key, perm] of Object.entries(viewerFieldPermissions)) {
        if (perm === 'edit' && key in values) updates[key] = values[key];
      }
      return Object.keys(updates).length > 0 ? updates : undefined;
    } catch (err) {
      Toast.error('表单填写有误，请检查可编辑字段');
      throw err;
    }
  };

  const openReject = useCallback(async () => {
    if (!instanceId) return;
    setRejectVisible(true);
    if (detail?.id === instanceId) {
      setRejectInstance(detail);
      setRejectDef(detailDef);
      return;
    }
    setRejectInstance(null);
    setRejectDef(null);
    setRejectHintLoading(true);
    try {
      const result = await queryClient.fetchQuery(workflowInstanceWithDefinitionQueryOptions(instanceId));
      setRejectInstance(result.instance);
      setRejectDef(result.definition);
    } finally {
      setRejectHintLoading(false);
    }
  }, [detail, detailDef, instanceId, queryClient]);

  useEffect(() => {
    if (!visible || !initialAction) return;
    const key = `${instanceId ?? 'null'}:${taskId ?? 'null'}:${initialAction}`;
    if (initialActionKeyRef.current === key) return;
    initialActionKeyRef.current = key;
    if (initialAction === 'approve') {
      setAttachmentsFor('approve', []);
      setApproveSignature(null);
      resetNextApprovers();
      setApproveVisible(true);
    } else if (initialAction === 'reject') {
      void openReject();
    }
  }, [initialAction, instanceId, openReject, resetNextApprovers, setAttachmentsFor, taskId, visible]);

  const rejectHint = useMemo(
    () =>
      resolveRejectTargetHint(
        rejectInstance,
        resolveWorkflowDetailDefinition(rejectInstance, rejectDef)?.flowData ?? null,
      ),
    [rejectInstance, rejectDef],
  );

  /** 动作成功关闭面板：待办 / 申请 / 监控等缓存在此统一回源（面板内连续动作只回源一次），再通知调用方做业务副作用 */
  const closeAfterAction = useCallback(
    (result: 'agreed' | 'declined' | 'processed' = 'processed') => {
      invalidateAfterTaskAction(queryClient, instanceId ?? undefined);
      onActionDone?.(result);
      onClose();
    },
    [instanceId, onActionDone, onClose, queryClient],
  );

  const taskActionMutation = useWorkflowTaskAction();
  const submitting = taskActionMutation.isPending;

  const handleApprove = async () => {
    if (taskId == null) return;
    if (submitting) return;
    const policy = currentTask?.signaturePolicy ?? 'none';
    const needSignature = policy !== 'none';
    try {
      const values = await approveFormApi.current?.validate();
      if (!ensureUploadSatisfied(btnApprove, 'approve')) return;
      if (needSignature && !approveSignature) {
        Toast.error('请确认本次使用的签名');
        return;
      }
      if (policy === 'handwritten' && approveSignature?.source !== 'drawn') {
        Toast.error('该节点要求本次重新手写签名');
        return;
      }
      if (hasApproverSelectDownstream) {
        const missing = selectedNextGroups.find((g) => (selectedNextApprovers[g.nodeKey]?.length ?? 0) === 0);
        if (missing) {
          Toast.error(`请选择「${missing.label}」的审批人`);
          return;
        }
      }
      const formUpdates = await collectFormUpdates();
      if (hasBusinessActionForm && !businessActionFormApi.current) {
        Toast.warning('补充审批表单尚未就绪，请稍候重试');
        return;
      }
      const businessInput = await businessActionFormApi.current?.validate();
      await taskActionMutation.mutateAsync({
        taskId,
        action: 'approve',
        body: {
          comment: values?.comment ?? '',
          businessInput,
          attachments: attachmentsPayload('approve'),
          signature: needSignature ? (approveSignature ?? undefined) : undefined,
          selectedNextApprovers: hasApproverSelectDownstream ? selectedNextApprovers : undefined,
          formUpdates,
        },
      });
      businessActionFormApi.current?.onActionSuccess?.();
      Toast.success('审批通过');
      setApproveVisible(false);
      setAttachmentsFor('approve', []);
      setApproveSignature(null);
      resetNextApprovers();
      closeAfterAction('agreed');
    } catch {
      // validation / request failed
    }
  };

  const handleReject = async () => {
    if (taskId == null) return;
    if (submitting) return;
    try {
      const values = (await rejectFormApi.current?.validate()) as Record<string, unknown>;
      if (!ensureUploadSatisfied(btnReject, 'reject')) return;
      await taskActionMutation.mutateAsync({
        taskId,
        action: 'reject',
        body: { comment: values.comment as string, attachments: attachmentsPayload('reject') },
      });
      Toast.success('已驳回');
      setRejectVisible(false);
      setAttachmentsFor('reject', []);
      closeAfterAction('declined');
    } catch {
      // validation / request failed
    }
  };

  const submitSimpleAction = async (
    build: (id: number) => WorkflowTaskActionVariables,
    successMsg: string,
    closer: () => void,
  ) => {
    if (taskId == null) return;
    if (submitting) return;
    await taskActionMutation.mutateAsync(build(taskId));
    Toast.success(successMsg);
    closer();
    closeAfterAction();
  };

  const handleTransfer = async () => {
    try {
      const values = (await transferFormApi.current?.validate()) as { targetUserId: number; comment?: string };
      if (!ensureUploadSatisfied(btnTransfer, 'transfer')) return;
      await submitSimpleAction(
        (id) => ({ taskId: id, action: 'transfer', body: { ...values, attachments: attachmentsPayload('transfer') } }),
        '已转办',
        () => {
          setTransferVisible(false);
          setAttachmentsFor('transfer', []);
        },
      );
    } catch {
      /* validation */
    }
  };

  const handleDelegate = async () => {
    try {
      const values = (await delegateFormApi.current?.validate()) as { targetUserId: number; comment?: string };
      if (!ensureUploadSatisfied(btnDelegate, 'delegate')) return;
      await submitSimpleAction(
        (id) => ({ taskId: id, action: 'delegate', body: { ...values, attachments: attachmentsPayload('delegate') } }),
        '已委派',
        () => {
          setDelegateVisible(false);
          setAttachmentsFor('delegate', []);
        },
      );
    } catch {
      /* validation */
    }
  };

  const resetAddSignForm = useCallback(() => {
    setAddSignPosition('after');
    setSignMode('and');
    addSignFormApi.current?.setValues({
      targetUserIds: [],
      position: 'after',
      signMode: 'and',
      comment: '',
    });
  }, []);

  const handleAddSign = async () => {
    try {
      const values = (await addSignFormApi.current?.validate()) as {
        targetUserIds: number[];
        position: AddSignPosition;
        comment?: string;
        signMode?: AddSignMode;
      };
      const { targetUserIds, position, comment } = values;
      if (!ensureUploadSatisfied(btnAddSign, 'addSign')) return;
      await submitSimpleAction(
        (id) => ({
          taskId: id,
          action: 'add-sign',
          body: {
            targetUserIds,
            position,
            comment,
            attachments: attachmentsPayload('addSign'),
            signMode,
          },
        }),
        '已加签',
        () => {
          resetAddSignForm();
          setAddSignVisible(false);
          setAttachmentsFor('addSign', []);
        },
      );
    } catch {
      /* validation */
    }
  };

  const handleReturn = async () => {
    try {
      const values = (await returnFormApi.current?.validate()) as { targetNodeKeys: string[]; comment: string };
      if (!ensureUploadSatisfied(btnReturn, 'return')) return;
      await submitSimpleAction(
        (id) => ({ taskId: id, action: 'return', body: { ...values, attachments: attachmentsPayload('return') } }),
        '已退回',
        () => {
          setReturnVisible(false);
          setAttachmentsFor('return', []);
        },
      );
    } catch {
      /* validation */
    }
  };

  const openUserPickerModal = (opener: () => void) => {
    void ensureUserOptions();
    opener();
  };

  const openAddSignModal = () => {
    resetAddSignForm();
    openUserPickerModal(() => setAddSignVisible(true));
  };

  const openApproveModal = () => {
    businessActionFormApi.current = null;
    setAttachmentsFor('approve', []);
    setApproveSignature(null);
    resetNextApprovers();
    setApproveVisible(true);
  };

  const handleQuickApprove = async () => {
    if (taskId == null || submitting) return;
    if (hasBusinessActionForm) {
      openApproveModal();
      return;
    }
    try {
      const formUpdates = await collectFormUpdates();
      await taskActionMutation.mutateAsync({ taskId, action: 'approve', body: { comment: '', formUpdates } });
      Toast.success('审批通过');
      closeAfterAction('agreed');
    } catch {
      /* request failed */
    }
  };

  const moreActions: Array<{ key: string; label: string; onClick: () => void }> = [];
  if (btnTransfer.enabled)
    moreActions.push({
      key: 'transfer',
      label: btnTransfer.displayName ?? '转办',
      onClick: () => openUserPickerModal(() => setTransferVisible(true)),
    });
  if (btnDelegate.enabled)
    moreActions.push({
      key: 'delegate',
      label: btnDelegate.displayName ?? '委派',
      onClick: () => openUserPickerModal(() => setDelegateVisible(true)),
    });
  if (btnAddSign.enabled && canAddSign)
    moreActions.push({ key: 'addSign', label: btnAddSign.displayName ?? '加签', onClick: openAddSignModal });
  if (btnReturn.enabled)
    moreActions.push({ key: 'return', label: btnReturn.displayName ?? '退回', onClick: () => setReturnVisible(true) });

  const isHandlerTask = currentTask?.nodeType === 'handler';
  const signaturePolicy = currentTask?.signaturePolicy ?? 'none';
  const isSuggestionTask = currentTask?.taskKind === 'suggestion';
  const approveActionLabel = isSuggestionTask
    ? '提交同意建议'
    : resolveTaskActionLabel(btnApprove.displayName, 'approve', isHandlerTask);
  const approveLabel = signaturePolicy === 'none' ? approveActionLabel : `签名并${approveActionLabel}`;
  const rejectLabel = isSuggestionTask
    ? '提交拒绝建议'
    : resolveTaskActionLabel(btnReject.displayName, 'reject', isHandlerTask);
  // 仅当前 pending 任务显示操作按钮（深链打开已处理任务时只读查看）
  const extraActions =
    taskId != null && detail?.id === instanceId && currentTask?.status === 'pending' ? (
      <Space>
        {btnApprove.enabled !== false &&
          (canQuickApprove ? (
            <SplitButtonGroup>
              {/* 与待办列表「同意」一致：主按钮恒弹意见弹窗（意见选填）；快速通过收进下拉作为显式选项 */}
              <Button type="primary" loading={submitting} onClick={openApproveModal}>
                {approveLabel}
              </Button>
              <Dropdown
                trigger="click"
                position="topRight"
                clickToHide
                render={
                  <Dropdown.Menu>
                    <Dropdown.Item onClick={() => void handleQuickApprove()}>
                      快速{approveLabel}（免填意见）
                    </Dropdown.Item>
                  </Dropdown.Menu>
                }
              >
                <Button type="primary" icon={<ChevronDown size={14} />} />
              </Dropdown>
            </SplitButtonGroup>
          ) : (
            <Button type="primary" onClick={openApproveModal}>
              {approveLabel}
            </Button>
          ))}
        {btnReject.enabled !== false && (
          <Button
            type="danger"
            onClick={() => {
              void openReject();
            }}
          >
            {rejectLabel}
          </Button>
        )}
        {moreActions.length > 0 && (
          <Dropdown
            trigger="click"
            position="topRight"
            render={
              <Dropdown.Menu>
                {moreActions.map((a) => (
                  <Dropdown.Item key={a.key} onClick={a.onClick}>
                    {a.label}
                  </Dropdown.Item>
                ))}
              </Dropdown.Menu>
            }
          >
            <Button icon={<ChevronDown size={14} />} iconPosition="right">
              更多
            </Button>
          </Dropdown>
        )}
      </Space>
    ) : undefined;

  const detailSheetVisible = visible && initialAction == null;

  return (
    <>
      <WorkflowSideSheet
        title={title}
        visible={detailSheetVisible}
        onCancel={onClose}
        variant="split"
        footerRight={extraActions}
      >
        {/* 骨架只在首次加载时出现：审批 / 评论触发的后台 refetch 若把面板换掉，
            Tabs 会随卸载丢掉当前页签 */}
        {detailLoading && !detail ? (
          <WorkflowDetailSkeleton />
        ) : (
          <WorkflowInstanceDetailPanel
            instance={detail}
            definition={detailDef}
            loading={detailLoading}
            onOpenInstance={(id) => setViewId(id)}
            viewerFieldPermissions={detail?.id === instanceId ? viewerFieldPermissions : null}
            formEditable={formEditable}
            onFormApiReady={(api) => {
              detailFormApi.current = api;
            }}
            onFormValuesChange={setPendingFormValues}
          />
        )}
      </WorkflowSideSheet>

      {/* 审批/办理动作弹窗：只有一段意见输入，去掉右上角冗余的全屏切换按钮（fullscreenable=false） */}
      <AppModal
        title={approveLabel}
        fullscreenable={false}
        visible={approveVisible}
        onCancel={() => {
          setApproveVisible(false);
          setAttachmentsFor('approve', []);
          setApproveSignature(null);
          resetNextApprovers();
          if (!detailSheetVisible) onClose();
        }}
        onOk={() => void handleApprove()}
        okButtonProps={{
          loading: submitting,
          type: 'primary',
          disabled: detailLoading || !currentTask || (signaturePolicy !== 'none' && !approveSignature),
        }}
        okText={signaturePolicy === 'none' ? '确认' : approveLabel}
        style={{ width: 480 }}
      >
        {detailQuery.isError && (
          <Banner
            type="danger"
            closeIcon={null}
            description={
              <Space wrap>
                <Typography.Text>审批资料暂时无法加载，请重试后继续。</Typography.Text>
                <Button size="small" onClick={() => void detailQuery.refetch()} loading={detailLoading}>
                  重新加载审批资料
                </Button>
              </Space>
            }
            style={{ marginBottom: 12 }}
          />
        )}
        <Form
          allowEmpty
          getFormApi={(api) => {
            approveFormApi.current = api;
          }}
        >
          <Form.TextArea
            field="comment"
            label={btnApprove.opinionName ?? '审批意见'}
            placeholder={`请填写${btnApprove.opinionName ?? '审批意见'}`}
            rules={
              currentNodeConfig?.operations?.includes('opinionRequired')
                ? [
                    { required: true, message: `请填写${btnApprove.opinionName ?? '审批意见'}` },
                    { pattern: /\S/, message: '意见不能只包含空白字符' },
                  ]
                : []
            }
            rows={3}
          />
        </Form>
        {approveVisible && hasBusinessActionForm && detail && (
          <BusinessFormHost
            key={`action-${taskId}`}
            customForm={currentDetailDefinition?.customForm}
            mode="action"
            definitionId={detail.definitionId}
            instanceId={detail.id}
            value={detail.formData ?? {}}
            bizType={detail.bizType}
            bizId={detail.bizId}
            getFormApi={(api) => {
              businessActionFormApi.current = api;
            }}
          />
        )}
        {renderPhraseBar((t) => appendPhrase(approveFormApi.current, t))}
        {renderAttachmentField(btnApprove, 'approve')}
        {approveVisible && signaturePolicy !== 'none' && (
          <div style={{ marginTop: 12 }}>
            <Typography.Text strong>
              本次签名<span style={{ color: 'var(--semi-color-danger)' }}> *</span>
            </Typography.Text>
            <div style={{ marginTop: 6 }}>
              <Suspense fallback={<Spin size="small" />}>
                <SignatureField
                  key={taskId}
                  value={approveSignature}
                  onChange={setApproveSignature}
                  policy={signaturePolicy}
                  autoSelectSaved={signaturePolicy === 'reusable'}
                />
              </Suspense>
            </div>
          </div>
        )}
        {hasApproverSelectDownstream && (
          <div style={{ marginTop: 12 }}>
            <Typography.Text strong>下一节点审批人</Typography.Text>
            <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 6 }}>
              后续存在“前一审批人选择”节点，请为每个节点选择审批人（可多选）
            </Typography.Text>
            {selectedNextGroups.map((group) => {
              const selected = selectedNextApprovers[group.nodeKey] ?? [];
              const searching =
                group.truncated &&
                debouncedNextApproverSearch?.nodeKey === group.nodeKey &&
                debouncedNextApproverSearch.keyword !== '';
              const candidates = searching
                ? (nextApproverSearchQuery.data?.find((g) => g.nodeKey === group.nodeKey)?.selectableApprovers ?? [])
                : group.selectableApprovers;
              const optionList = [
                ...candidates.map((u) => ({ value: u.id, label: u.name })),
                // 远程搜索换了一批候选后，已选中者仍要能显示姓名
                ...selected
                  .filter((id) => !candidates.some((u) => u.id === id))
                  .map((id) => ({ value: id, label: selectedNextApproverNames[id] ?? `用户#${id}` })),
              ];
              return (
                <div key={group.nodeKey} style={{ marginBottom: 10 }}>
                  <Typography.Text size="small" style={{ display: 'block', marginBottom: 4 }}>
                    {group.label}
                    <span style={{ color: 'var(--semi-color-danger)' }}> *</span>
                  </Typography.Text>
                  {/* 下一节点可能采用顺序会签，完整展示所选审批人以便核对次序。 */}
                  <Select
                    multiple
                    filter
                    remote={group.truncated}
                    onSearch={
                      group.truncated
                        ? (keyword: string) =>
                            setNextApproverSearch(keyword ? { nodeKey: group.nodeKey, keyword } : null)
                        : undefined
                    }
                    loading={nextApproversQuery.isFetching || (searching && nextApproverSearchQuery.isFetching)}
                    style={{ width: '100%' }}
                    placeholder={group.truncated ? '候选人较多，请输入姓名搜索' : '请选择审批人'}
                    emptyContent={searching ? '没有匹配的人员' : '暂无可选审批人'}
                    optionList={optionList}
                    value={selected}
                    onChange={(v) => {
                      const ids = (v as number[]) ?? [];
                      setSelectedNextApproverNames((prev) => {
                        const next = { ...prev };
                        for (const id of ids) {
                          const hit = optionList.find((option) => option.value === id);
                          if (hit) next[id] = hit.label;
                        }
                        return next;
                      });
                      setSelectedNextApprovers((prev) => ({ ...prev, [group.nodeKey]: ids }));
                    }}
                  />
                </div>
              );
            })}
          </div>
        )}
      </AppModal>

      <AppModal
        title="驳回申请"
        fullscreenable={false}
        visible={rejectVisible}
        onCancel={() => {
          setRejectVisible(false);
          setRejectInstance(null);
          setRejectDef(null);
          setAttachmentsFor('reject', []);
          if (!detailSheetVisible) onClose();
        }}
        onOk={() => void handleReject()}
        okButtonProps={{ loading: submitting, type: 'danger' }}
        okText="确认驳回"
        style={{ width: 480 }}
      >
        <Banner
          type={rejectHint.terminating ? 'warning' : 'info'}
          description={rejectHintLoading ? '正在加载驳回去向...' : rejectHint.text}
          fullMode={false}
          closeIcon={null}
          style={{ marginBottom: 16 }}
        />
        <Form
          getFormApi={(api) => {
            rejectFormApi.current = api;
          }}
        >
          <Form.TextArea
            field="comment"
            label="驳回原因"
            placeholder="请填写驳回原因"
            rules={[{ required: true, message: '请填写驳回原因' }]}
            rows={3}
          />
        </Form>
        {renderPhraseBar((t) => appendPhrase(rejectFormApi.current, t))}
        {renderAttachmentField(btnReject, 'reject')}
      </AppModal>

      <AppModal
        title={btnTransfer.displayName ?? '转办'}
        fullscreenable={false}
        visible={transferVisible}
        onCancel={() => {
          setTransferVisible(false);
          setAttachmentsFor('transfer', []);
        }}
        onOk={() => void handleTransfer()}
        okButtonProps={{ loading: submitting, type: 'primary' }}
        okText="确认"
        style={{ width: 480 }}
      >
        <Form
          allowEmpty
          getFormApi={(api) => {
            transferFormApi.current = api;
          }}
        >
          <Form.Select
            field="targetUserId"
            label="转办人"
            placeholder="请选择转办人"
            filter
            optionList={userOptions}
            rules={[{ required: true, message: '请选择转办人' }]}
            style={{ width: '100%' }}
          />
          <Form.TextArea field="comment" label={btnTransfer.opinionName ?? '转办说明'} rows={3} />
        </Form>
        {renderAttachmentField(btnTransfer, 'transfer')}
      </AppModal>

      <AppModal
        title={btnDelegate.displayName ?? '委派'}
        fullscreenable={false}
        visible={delegateVisible}
        onCancel={() => {
          setDelegateVisible(false);
          setAttachmentsFor('delegate', []);
        }}
        onOk={() => void handleDelegate()}
        okButtonProps={{ loading: submitting, type: 'primary' }}
        okText="确认"
        style={{ width: 480 }}
      >
        <Form
          allowEmpty
          getFormApi={(api) => {
            delegateFormApi.current = api;
          }}
        >
          <Form.Select
            field="targetUserId"
            label="委派人"
            placeholder="请选择委派人"
            filter
            optionList={userOptions}
            rules={[{ required: true, message: '请选择委派人' }]}
            style={{ width: '100%' }}
          />
          <Form.TextArea field="comment" label={btnDelegate.opinionName ?? '委派说明'} rows={3} />
        </Form>
        {renderAttachmentField(btnDelegate, 'delegate')}
      </AppModal>

      <AppModal
        title={btnAddSign.displayName ?? '加签'}
        fullscreenable={false}
        visible={addSignVisible}
        onCancel={() => {
          resetAddSignForm();
          setAddSignVisible(false);
          setAttachmentsFor('addSign', []);
        }}
        onOk={() => void handleAddSign()}
        okButtonProps={{ loading: submitting, type: 'primary' }}
        okText="确认"
        style={{ width: 520 }}
      >
        <Form
          getFormApi={(api) => {
            addSignFormApi.current = api;
          }}
          initValues={{ position: 'after', signMode: 'and' }}
        >
          <Form.Select
            field="targetUserIds"
            label="加签人"
            placeholder="请选择加签人，可多选"
            multiple
            filter
            maxTagCount={2}
            showRestTagsPopover
            optionList={userOptions}
            rules={[{ required: true, message: '请选择加签人' }]}
            style={{ width: '100%' }}
          />
          <Form.RadioGroup
            field="position"
            label="位置"
            onChange={(e) => setAddSignPosition((e.target as HTMLInputElement).value as AddSignPosition)}
          >
            <Form.Radio value="before">前加签（加签人先审批）</Form.Radio>
            <Form.Radio value="parallel">并加签（与自己同时审批）</Form.Radio>
            <Form.Radio value="after">后加签（自己之后再审批）</Form.Radio>
          </Form.RadioGroup>
          <Form.RadioGroup
            field="signMode"
            label="新增组审批方式"
            onChange={(e) => setSignMode((e.target as HTMLInputElement).value as AddSignMode)}
          >
            <Form.Radio value="and">会签（全部通过）</Form.Radio>
            <Form.Radio value="or">或签（一人通过）</Form.Radio>
          </Form.RadioGroup>
          <Banner
            type="info"
            closeIcon={null}
            description={
              addSignPosition === 'parallel'
                ? '本组为必办补充意见，不改变原节点的会签方式或比例分母。'
                : '前/后加签会要求你形成正式意见，即使原节点已达到或签或比例阈值。后加签在你正式同意后才能办理。'
            }
          />
          <Form.TextArea field="comment" label={btnAddSign.opinionName ?? '加签说明'} rows={3} />
        </Form>
        {renderAttachmentField(btnAddSign, 'addSign')}
      </AppModal>

      <AppModal
        title={btnReturn.displayName ?? '退回'}
        fullscreenable={false}
        visible={returnVisible}
        onCancel={() => {
          setReturnVisible(false);
          setAttachmentsFor('return', []);
        }}
        onOk={() => void handleReturn()}
        okButtonProps={{ loading: submitting, type: 'primary' }}
        okText="确认"
        style={{ width: 480 }}
      >
        <Form
          getFormApi={(api) => {
            returnFormApi.current = api;
          }}
          initValues={{ targetNodeKeys: defaultReturnTargetKeys }}
        >
          <Form.Select
            field="targetNodeKeys"
            label="退回到节点"
            placeholder="请选择退回节点（可多选）"
            multiple
            maxTagCount={2}
            showRestTagsPopover
            optionList={returnTargetOptions}
            rules={[{ required: true, message: '请选择退回节点' }]}
            style={{ width: '100%' }}
            onChange={(v) => {
              // 「发起人」与具体节点互斥：后选者生效
              const arr = (v as string[] | undefined) ?? [];
              if (arr.length > 1 && arr.includes(WORKFLOW_RETURN_TO_INITIATOR_KEY)) {
                const next =
                  arr[arr.length - 1] === WORKFLOW_RETURN_TO_INITIATOR_KEY
                    ? [WORKFLOW_RETURN_TO_INITIATOR_KEY]
                    : arr.filter((k) => k !== WORKFLOW_RETURN_TO_INITIATOR_KEY);
                returnFormApi.current?.setValue('targetNodeKeys', next);
              }
            }}
          />
          <Form.TextArea
            field="comment"
            label={btnReturn.opinionName ?? '退回原因'}
            placeholder="请填写退回原因"
            rules={[{ required: true, message: '请填写退回原因' }]}
            rows={3}
          />
        </Form>
        {renderAttachmentField(btnReturn, 'return')}
      </AppModal>
      {phraseManageModal}
    </>
  );
}
