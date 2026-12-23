import PageLoading from '@/components/PageLoading';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Empty,
  Modal,
  Popconfirm,
  Select,
  SideSheet,
  Space,
  Spin,
  TextArea,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { ExternalLink, Megaphone, Plus, Undo2 } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { optionalEnumField, optionalNumberField, usePageSearch } from '@/lib/page-search';
import { toHistoryState } from '@/lib/router-core';
import {
  WORKFLOW_INSTANCE_PRIORITIES,
  WORKFLOW_INSTANCE_STATUSES,
  WORKFLOW_INSTANCE_STATUS_OPTIONS,
  workflowInstanceContract,
  type WorkflowDefinition,
  type WorkflowInstance,
  type WorkflowUrgeResult,
} from '@zenith/shared/workflow';
import { buildWorkflowSummaryItems } from '@zenith/shared/workflow';
import { enumValueOf } from '@zenith/shared/core';
import SavedViewsBar from '@/components/workflow/SavedViewsBar';
import ConfigurableTable from '@/components/ConfigurableTable';
import ExportButton from '@/components/ExportButton';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { AppModal } from '@/components/AppModal';
import WorkflowInstanceDetailPanel from '@/components/workflow/WorkflowInstanceDetailPanel';
import UrgeModal, { type UrgeTarget } from '@/components/workflow/UrgeModal';
import WorkflowLaunchForm, { type WorkflowLaunchFormHandle } from '@/components/workflow/WorkflowLaunchForm';
import WorkflowPriorityTag from '@/components/workflow/WorkflowPriorityTag';
import { useWorkflowCategories } from '@/hooks/useWorkflowCategories';
import { dateTimeColumn, renderEllipsis, useServerTableSort } from '../../../utils/table-columns';
import { normalizeWorkflowFormSnapshot, resolveWorkflowFormType } from '@/utils/workflow-snapshot';
import WorkflowSummaryLine from '@/components/workflow/WorkflowSummaryLine';
import { useWorkflowInstanceWithDefinition, useWorkflowSelectableUsers } from '@/hooks/queries/workflow-shared';
import {
  useAddWorkflowCc,
  useBatchUrgeWorkflowInstances,
  useBatchWithdrawWorkflowInstances,
  useCreateWorkflowInstance,
  useDeleteWorkflowInstance,
  useMyWorkflowInstances,
  useResubmitWorkflowInstance,
  useSubmitWorkflowDraft,
  useUpdateWorkflowDraft,
  useUrgeWorkflowInstance,
  useWithdrawWorkflowInstance,
} from '@/hooks/queries/workflow-instances';
import { usePublishedWorkflowDefinitions } from '@/hooks/queries/workflow-definitions';
import { deleteAction, ListSearchToolbar, useRowSelection } from '@/components/list-page';
import { confirmDanger } from '@/utils/confirm';
import { workflowInstanceStatusColumn } from '@/components/workflow/WorkflowInstanceListColumns';
import { FilterSelect, KeywordInput } from '@/components/search-filters';
import { useListPage } from '@/hooks/useListPage';

function pendingUrgeTargets(instance: WorkflowInstance | null | undefined): UrgeTarget[] {
  return (instance?.tasks ?? [])
    .filter((task) => task.status === 'pending')
    .map((task) => ({
      taskId: task.id,
      assigneeId: task.assigneeId ?? null,
      assigneeName: task.assigneeName ?? null,
      nodeName: task.nodeName ?? null,
      instanceTitle: instance?.title ?? null,
    }));
}

function InstanceDetailDrawer({
  instanceId,
  visible,
  onClose,
  onResubmitted,
}: Readonly<{
  instanceId: number | null;
  visible: boolean;
  onClose: () => void;
  /** 已驳回/已撤回实例在详情内重新提交后回调（父级打开草稿编辑） */
  onResubmitted?: (draft: WorkflowInstance) => void;
}>) {
  const [viewId, setViewId] = useState<number | null>(instanceId);
  const navigate = useNavigate();
  const detailQuery = useWorkflowInstanceWithDefinition(viewId, visible);
  const data = detailQuery.data?.instance ?? null;
  const definition = detailQuery.data?.definition ?? null;
  const loading = detailQuery.isFetching;
  // 撤回 / 重新提交 / 补加抄送的列表与详情回源都由各自 hook 的失效负责，抽屉不再额外广播
  const withdrawMutation = useWithdrawWorkflowInstance();
  const urgeMutation = useUrgeWorkflowInstance();
  const addCcMutation = useAddWorkflowCc();
  const resubmitMutation = useResubmitWorkflowInstance();

  useEffect(() => {
    if (visible) setViewId(instanceId);
  }, [visible, instanceId]);

  const handleResubmitFromDetail = async () => {
    if (!viewId) return;
    const draft = await resubmitMutation.mutateAsync({ params: { id: viewId } });
    Toast.success('已生成草稿');
    onClose();
    onResubmitted?.(draft);
  };

  const handleWithdraw = async () => {
    if (!viewId) return;
    await withdrawMutation.mutateAsync({ params: { id: viewId } });
    Toast.success('已撤回');
    onClose();
  };

  const [urgeVisible, setUrgeVisible] = useState(false);
  const [urgeMessage, setUrgeMessage] = useState('');
  const [urgeResult, setUrgeResult] = useState<WorkflowUrgeResult | null>(null);
  const handleUrge = async () => {
    if (!viewId) return;
    try {
      const result = await urgeMutation.mutateAsync({
        params: { id: viewId },
        body: { message: urgeMessage || undefined },
      });
      setUrgeResult(result);
    } catch {
      /* request 层已提示 */
    }
  };
  const closeUrgeModal = () => {
    setUrgeVisible(false);
    setUrgeMessage('');
    setUrgeResult(null);
  };

  const ccNodeOptions = (definition?.flowData?.nodes ?? [])
    .filter((n) => n.data.type === 'ccNode')
    .map((n) => ({ label: n.data.label, value: n.data.key }));
  const [ccVisible, setCcVisible] = useState(false);
  const [ccNodeKey, setCcNodeKey] = useState<string | undefined>(undefined);
  const [ccUserIds, setCcUserIds] = useState<number[]>([]);
  const usersQuery = useWorkflowSelectableUsers({ enabled: ccVisible });
  const ccUserOptions = useMemo(
    () => (usersQuery.data ?? []).map((u) => ({ label: u.nickname ?? u.username, value: u.id })),
    [usersQuery.data],
  );
  const openCcModal = () => {
    setCcNodeKey(ccNodeOptions[0]?.value);
    setCcUserIds([]);
    setCcVisible(true);
  };
  const handleAddCc = async () => {
    if (!viewId || !ccNodeKey || ccUserIds.length === 0) {
      Toast.warning('请选择抄送节点与抄送人');
      return;
    }
    await addCcMutation.mutateAsync({ params: { id: viewId }, body: { nodeKey: ccNodeKey, userIds: ccUserIds } });
    Toast.success('已补加抄送');
    setCcVisible(false);
  };

  // 打印入口由 WorkflowInstanceDetailPanel 内置提供，这里只保留页面级动作
  const openInTabAction = data ? (
    <Button
      theme="borderless"
      size="small"
      icon={<ExternalLink size={13} />}
      onClick={() => {
        onClose();
        void navigate({ href: `/workflow/instance/${viewId}`, state: toHistoryState({ tabTitle: data.title }) });
      }}
    >
      在新页签打开
    </Button>
  ) : null;

  return (
    <SideSheet
      title="申请详情"
      visible={visible}
      onCancel={onClose}
      width={1080}
      bodyStyle={{ padding: 0, height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
      footer={
        data?.status === 'running' ? (
          <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
            <Button
              onClick={() => {
                setUrgeMessage('');
                setUrgeResult(null);
                setUrgeVisible(true);
              }}
            >
              催办
            </Button>
            {ccNodeOptions.length > 0 && <Button onClick={() => openCcModal()}>添加抄送人</Button>}
            {data?.allowWithdraw !== false && (
              <Popconfirm title="确定要撤回吗？" onConfirm={() => void handleWithdraw()}>
                <Button type="danger">撤回申请</Button>
              </Popconfirm>
            )}
          </Space>
        ) : (data?.status === 'rejected' || data?.status === 'withdrawn') && data?.allowResubmit !== false ? (
          <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
            <Button type="primary" loading={resubmitMutation.isPending} onClick={() => void handleResubmitFromDetail()}>
              重新提交
            </Button>
          </Space>
        ) : null
      }
    >
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {/* 占位符只在首次加载、尚无数据时出现：后台 refetch（如沟通发完消息回源详情）
            若也把面板换掉，面板会卸载重挂，Tabs 的当前页签随之回到「表单」 */}
        {loading && !data ? (
          <div style={{ textAlign: 'center', padding: 40 }}>
            <Spin />
          </div>
        ) : (
          <WorkflowInstanceDetailPanel
            instance={data}
            definition={definition}
            loading={loading}
            onOpenInstance={(id) => setViewId(id)}
            extraActions={openInTabAction}
          />
        )}
      </div>
      <UrgeModal
        visible={urgeVisible}
        targets={pendingUrgeTargets(data)}
        message={urgeMessage}
        onMessageChange={setUrgeMessage}
        onSubmit={() => void handleUrge()}
        onClose={closeUrgeModal}
        confirmLoading={urgeMutation.isPending}
        result={urgeResult}
      />
      <AppModal
        title="添加抄送人"
        visible={ccVisible}
        onCancel={() => setCcVisible(false)}
        onOk={() => void handleAddCc()}
        confirmLoading={addCcMutation.isPending}
        okText="提交"
      >
        <Typography.Text type="tertiary" size="small">
          为运行中的流程实例的抄送节点动态补加抄送人（自动去重，不会重复抄送）。
        </Typography.Text>
        <div style={{ marginTop: 12 }}>
          <Typography.Text strong>抄送节点</Typography.Text>
          <Select
            style={{ width: '100%', marginTop: 4 }}
            value={ccNodeKey}
            onChange={(v) => setCcNodeKey(v as string)}
            optionList={ccNodeOptions}
            placeholder="请选择抄送节点"
          />
        </div>
        <div style={{ marginTop: 12 }}>
          <Typography.Text strong>抄送人</Typography.Text>
          <Select
            style={{ width: '100%', marginTop: 4 }}
            multiple
            filter
            value={ccUserIds}
            maxTagCount={2}
            showRestTagsPopover
            onChange={(v) => setCcUserIds(v as number[])}
            optionList={ccUserOptions}
            placeholder="请选择抄送人"
          />
        </div>
      </AppModal>
    </SideSheet>
  );
}

const myApplicationsSearch = {
  instanceId: optionalNumberField({ integer: true, positive: true }),
  status: optionalEnumField(WORKFLOW_INSTANCE_STATUSES),
};

export default function MyApplicationsPage() {
  const launchFormRef = useRef<WorkflowLaunchFormHandle>(null);
  const [detailVisible, setDetailVisible] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [applyVisible, setApplyVisible] = useState(false);
  const [selectedDef, setSelectedDef] = useState<WorkflowDefinition | null>(null);
  const [applyCategoryId, setApplyCategoryId] = useState<number | null>(null);
  const {
    selectedRowKeys,
    clear: clearSelection,
    rowSelection,
  } = useRowSelection<number, WorkflowInstance>({
    // 草稿不参与批量操作
    extra: { getCheckboxProps: (record: WorkflowInstance) => ({ disabled: record.status === 'draft' }) },
  });
  const { sort, sortColumn, changeSort } = useServerTableSort(['createdAt'] as const, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    contract: workflowInstanceContract,
    useList: useMyWorkflowInstances,
    extraQuery: sort,
    table: { rowSelection },
  });
  const { submittedParams, applySearch, tableProps, listQuery } = page;
  const [batchWithdrawVisible, setBatchWithdrawVisible] = useState(false);
  const [batchWithdrawComment, setBatchWithdrawComment] = useState('');
  const [batchUrgeVisible, setBatchUrgeVisible] = useState(false);
  const [batchUrgeMessage, setBatchUrgeMessage] = useState('');
  const [batchUrgeResult, setBatchUrgeResult] = useState<WorkflowUrgeResult | null>(null);
  const { categories } = useWorkflowCategories();
  // draft editing state
  const [editingDraft, setEditingDraft] = useState<WorkflowInstance | null>(null);
  const [dynamicFormInitValues, setDynamicFormInitValues] = useState<Record<string, unknown>>({});
  const [formKey, setFormKey] = useState(0);
  const data = listQuery.data;
  const definitionsQuery = usePublishedWorkflowDefinitions({ enabled: applyVisible });
  const definitions = definitionsQuery.data ?? [];
  const submitMutation = useCreateWorkflowInstance();
  const saveDraftMutation = useCreateWorkflowInstance();
  const updateDraftMutation = useUpdateWorkflowDraft();
  const submitDraftMutation = useSubmitWorkflowDraft();
  const deleteMutation = useDeleteWorkflowInstance();
  const resubmitMutation = useResubmitWorkflowInstance();
  const batchWithdrawMutation = useBatchWithdrawWorkflowInstances();
  const batchUrgeMutation = useBatchUrgeWorkflowInstances();
  const withdrawMutation = useWithdrawWorkflowInstance();
  const urgeMutation = useUrgeWorkflowInstance();
  const submitting = submitMutation.isPending || submitDraftMutation.isPending;
  const savingDraft = saveDraftMutation.isPending || updateDraftMutation.isPending;

  const loadDefinitions = async (): Promise<WorkflowDefinition[]> => {
    const res = await definitionsQuery.refetch();
    return res.data ?? definitions;
  };

  const openDetail = (id: number) => {
    setSelectedId(id);
    setDetailVisible(true);
  };

  // 深链：/workflow/applications?instanceId= 自动弹出实例详情；?status= 带筛选进入（发起工作台概览卡片）——消费后清掉参数
  const pageSearch = usePageSearch(myApplicationsSearch);
  useEffect(() => {
    const instanceId = pageSearch.values.instanceId;
    const status = pageSearch.values.status;
    if (instanceId) openDetail(instanceId);
    if (status) applySearch({ ...submittedParams, status });
    if (instanceId || status) pageSearch.clear({ replace: true });
    // oxlint-disable-next-line react/exhaustive-deps
  }, []);

  const closeApply = () => {
    setApplyVisible(false);
    setEditingDraft(null);
    setSelectedDef(null);
    setApplyCategoryId(null);
    setDynamicFormInitValues({});
  };

  const openApply = async () => {
    setEditingDraft(null);
    setSelectedDef(null);
    setApplyCategoryId(null);
    setDynamicFormInitValues({});
    setFormKey((k) => k + 1);
    await loadDefinitions();
    setApplyVisible(true);
  };

  const openEditDraft = async (record: WorkflowInstance) => {
    const defs = await loadDefinitions();
    const def = defs.find((d) => d.id === record.definitionId) ?? null;
    setEditingDraft(record);
    setSelectedDef(def);
    setApplyCategoryId(def?.categoryId ?? null);
    setDynamicFormInitValues((record.formData as Record<string, unknown>) ?? {});
    setFormKey((k) => k + 1);
    setApplyVisible(true);
  };

  const launchSubmitNonceRef = useRef<string>('');
  const handleSubmitApply = async () => {
    if (!selectedDef) {
      Toast.error('请先选择流程');
      return;
    }
    const result = await launchFormRef.current?.collectFormData({ requireInitiatorApprovers: true });
    if (!result) return;
    const { values, formData } = result;
    if (!launchSubmitNonceRef.current) launchSubmitNonceRef.current = crypto.randomUUID();
    await submitMutation.mutateAsync({
      headers: { 'x-idempotency-key': `workflow-launch-${launchSubmitNonceRef.current}` },
      body: {
        definitionId: selectedDef.id,
        title: values.title,
        formData,
        priority: values.priority ?? 'normal',
        ccUserIds: Array.isArray(values.ccUserIds) ? values.ccUserIds : undefined,
        selectedInitiatorApprovers: result.selectedInitiatorApprovers,
      },
    });
    launchSubmitNonceRef.current = '';
    Toast.success('申请已提交');
    closeApply();
  };

  const handleSaveDraft = async () => {
    if (!selectedDef) {
      Toast.error('请先选择流程');
      return;
    }
    const result = await launchFormRef.current?.collectFormData({
      requireInitiatorApprovers: false,
      validateForm: false,
    });
    if (!result) return;
    const { values, formData } = result;
    await saveDraftMutation.mutateAsync({
      headers: {},
      body: {
        definitionId: selectedDef.id,
        title: values.title,
        formData,
        priority: values.priority ?? 'normal',
        ccUserIds: Array.isArray(values.ccUserIds) ? values.ccUserIds : undefined,
        asDraft: true,
      },
    });
    Toast.success('草稿已保存');
    closeApply();
  };

  const handleUpdateDraft = async () => {
    if (!editingDraft) return;
    const result = await launchFormRef.current?.collectFormData({
      requireInitiatorApprovers: false,
      validateForm: false,
    });
    if (!result) return;
    const { values, formData } = result;
    await updateDraftMutation.mutateAsync({
      params: { id: editingDraft.id },
      body: {
        title: values.title,
        formData,
      },
    });
    Toast.success('草稿已更新');
    closeApply();
  };

  const handleSaveAndSubmitDraft = async () => {
    if (!editingDraft) return;
    const result = await launchFormRef.current?.collectFormData({ requireInitiatorApprovers: true });
    if (!result) return;
    const { values, formData } = result;
    await updateDraftMutation.mutateAsync({
      params: { id: editingDraft.id },
      body: {
        title: values.title,
        formData,
      },
    });
    await submitDraftMutation.mutateAsync({
      params: { id: editingDraft.id },
      body: {
        selectedInitiatorApprovers: result.selectedInitiatorApprovers,
      },
    });
    Toast.success('申请已提交');
    closeApply();
  };

  const handleDirectSubmitDraft = async (id: number) => {
    await submitDraftMutation.mutateAsync({ params: { id }, body: {} });
    Toast.success('申请已提交');
  };

  /**
   * 草稿「提交」入口分流：designer 草稿由服务端按表单快照全量校验兜底，可直接提交；
   * custom 业务表单的校验只存在于业务组件 validate()，直接提交会绕过 —— 引导到编辑抽屉走校验后提交。
   */
  const handleSubmitDraftAction = (record: WorkflowInstance) => {
    if (resolveWorkflowFormType(record) === 'custom') {
      Toast.info('自定义业务表单草稿需在编辑页中校验后提交');
      void openEditDraft(record);
      return;
    }
    Modal.confirm({
      title: '确定要提交此草稿吗？',
      onOk: () => handleDirectSubmitDraft(record.id),
    });
  };

  const handleResubmit = async (id: number) => {
    await resubmitMutation.mutateAsync({ params: { id } });
    Toast.success('已生成草稿，请在草稿箱中编辑提交');
  };

  /** 列表行内撤回：与详情面板内的撤回共用同一契约操作与失效范围 */
  const handleWithdraw = async (id: number) => {
    await withdrawMutation.mutateAsync({ params: { id } });
    Toast.success('已撤回');
  };

  // 单条催办：与详情面板内的催办共用同一契约操作，留言可选
  const [rowUrgeId, setRowUrgeId] = useState<number | null>(null);
  const [rowUrgeMessage, setRowUrgeMessage] = useState('');
  const [rowUrgeResult, setRowUrgeResult] = useState<WorkflowUrgeResult | null>(null);
  const rowDetailQuery = useWorkflowInstanceWithDefinition(rowUrgeId ?? 0, rowUrgeId !== null);
  const openRowUrge = (id: number) => {
    setRowUrgeId(id);
    setRowUrgeMessage('');
    setRowUrgeResult(null);
  };
  const closeRowUrge = () => {
    setRowUrgeId(null);
    setRowUrgeMessage('');
    setRowUrgeResult(null);
  };
  const handleRowUrge = async () => {
    if (!rowUrgeId) return;
    const result = await urgeMutation.mutateAsync({
      params: { id: rowUrgeId },
      body: { message: rowUrgeMessage.trim() || undefined },
    });
    setRowUrgeResult(result);
  };

  const selectedRunningIds = selectedRowKeys.filter((id) =>
    (data?.list ?? []).some((item) => item.id === id && item.status === 'running'),
  );

  const selectedWithdrawableIds = selectedRowKeys.filter((id) =>
    (data?.list ?? []).some((item) => item.id === id && item.status === 'running' && item.allowWithdraw !== false),
  );

  // 已提交的申请都可导出审批单（草稿无审批链与流水号）
  const selectedPrintableIds = selectedRowKeys.filter((id) =>
    (data?.list ?? []).some((item) => item.id === id && item.status !== 'draft'),
  );

  const openBatchWithdraw = () => {
    if (selectedWithdrawableIds.length === 0) {
      Toast.warning('请选择审批中且允许撤回的申请');
      return;
    }
    setBatchWithdrawComment('');
    setBatchWithdrawVisible(true);
  };

  const handleBatchWithdraw = async () => {
    const instanceIds = selectedWithdrawableIds;
    if (instanceIds.length === 0) {
      Toast.warning('请选择审批中且允许撤回的申请');
      return;
    }
    const res = await batchWithdrawMutation.mutateAsync({
      body: { instanceIds, comment: batchWithdrawComment.trim() || undefined },
    });
    Toast.success(`成功 ${res.succeeded} 条，失败 ${res.failed} 条`);
    setBatchWithdrawVisible(false);
    setBatchWithdrawComment('');
    clearSelection();
  };

  const openBatchUrge = () => {
    if (selectedRunningIds.length === 0) {
      Toast.warning('请选择审批中的申请');
      return;
    }
    setBatchUrgeMessage('');
    setBatchUrgeResult(null);
    setBatchUrgeVisible(true);
  };
  const closeBatchUrge = () => {
    setBatchUrgeVisible(false);
    setBatchUrgeMessage('');
    setBatchUrgeResult(null);
  };

  const handleBatchUrge = async () => {
    const instanceIds = selectedRunningIds;
    if (instanceIds.length === 0) {
      Toast.warning('请选择审批中的申请');
      return;
    }
    const res = await batchUrgeMutation.mutateAsync({
      body: { instanceIds, message: batchUrgeMessage.trim() || undefined },
    });
    const urged = res.results.flatMap((item) => item.urged);
    const skipped = res.results.flatMap((item) => item.skipped);
    const people = new Set(urged.map((item) => item.assigneeId).filter((id): id is number => id != null)).size;
    setBatchUrgeResult({
      instanceId: 0,
      instanceTitle: null,
      urged,
      skipped,
      message: `成功 ${res.succeeded} 个实例，失败 ${res.failed} 个；已催办 ${people} 人（${urged.length} 个待办）${skipped.length > 0 ? `，${skipped.length} 个待办已跳过` : ''}`,
    });
    clearSelection();
  };

  const columns: ColumnProps<WorkflowInstance>[] = [
    {
      title: '申请标题',
      dataIndex: 'title',
      minWidth: 200,
      render: (v: string, record: WorkflowInstance) => {
        // 客户端按定义快照 settings.summaryFields + 表单快照计算摘要（列表 DTO 含完整快照）
        const summaryKeys = record.definitionSnapshot?.flowData?.settings?.summaryFields;
        const snapFields = normalizeWorkflowFormSnapshot(record.formSnapshot)?.fields ?? [];
        const items = buildWorkflowSummaryItems(
          snapFields,
          (record.formData ?? {}) as Record<string, unknown>,
          summaryKeys,
        );
        return (
          <div style={{ minWidth: 0 }}>
            <Typography.Text ellipsis={{ showTooltip: true }} style={{ display: 'block', minWidth: 0 }}>
              {v}
            </Typography.Text>
            <WorkflowSummaryLine items={items} />
          </div>
        );
      },
    },
    {
      title: '业务编号',
      dataIndex: 'serialNo',
      width: 200,
      render: renderEllipsis,
    },
    {
      title: '优先级',
      dataIndex: 'priority',
      width: 80,
      render: (v: WorkflowInstance['priority']) => <WorkflowPriorityTag priority={v} />,
    },
    {
      title: '流程名称',
      dataIndex: 'definitionName',
      width: 160,
      render: renderEllipsis,
    },
    { ...dateTimeColumn('提交时间', 'createdAt'), ...sortColumn('createdAt') },
    workflowInstanceStatusColumn<WorkflowInstance>(),
    createOperationColumn<WorkflowInstance>({
      // 草稿：编辑 / 提交 + 更多（删除）；已退回：修改重提 / 详情；审批中：详情 / 催办 / 撤回；已驳回：详情 / 重新提交
      width: 180,
      desktopInlineKeys: ['edit-draft', 'submit-draft', 'detail', 'urge', 'withdraw', 'resubmit'],
      actions: (record) => [
        {
          key: 'edit-draft',
          // 与「重新提交」区分：退回是在原单上改（保留编号与历史），驳回/撤回是另起新草稿
          label:
            record.status === 'returned' ? (
              <Tooltip content="已退回的申请：在原单上修改后重新提交，保留业务编号与审批历史">
                <span>修改重提</span>
              </Tooltip>
            ) : (
              '编辑'
            ),
          hidden: record.status !== 'draft' && record.status !== 'returned',
          onClick: () => void openEditDraft(record),
        },
        {
          key: 'submit-draft',
          label: '提交',
          hidden: record.status !== 'draft',
          onClick: () => handleSubmitDraftAction(record),
        },
        deleteAction({
          key: 'delete-draft',
          hidden: record.status !== 'draft',
          title: '确定要删除此草稿吗？',
          run: () => deleteMutation.mutateAsync({ params: { id: record.id } }),
          successMessage: '已删除',
        }),
        {
          key: 'detail',
          label: '详情',
          hidden: record.status === 'draft',
          onClick: () => openDetail(record.id),
        },
        {
          // 发起人最常用催办：审批中的行与详情、撤回一起内联，不再埋进「更多」
          key: 'urge',
          label: '催办',
          hidden: record.status !== 'running',
          onClick: () => openRowUrge(record.id),
        },
        {
          key: 'withdraw',
          label: '撤回',
          danger: true,
          hidden: record.status !== 'running' || record.allowWithdraw === false,
          onClick: () => {
            confirmDanger({
              title: '确定要撤回该申请吗？',
              content:
                record.allowResubmit === false
                  ? '撤回后流程终止。如仍需权限，请回到发起工作台重新申请。'
                  : '撤回后流程终止，需要继续处理时可在本页「重新提交」。',
              okText: '确认撤回',
              onOk: () => handleWithdraw(record.id),
            });
          },
        },
        {
          key: 'resubmit',
          // 与「修改重提」区分：驳回/撤回后按原数据另起一份新草稿，原单保留
          label: (
            <Tooltip content="已驳回或已撤回的申请：基于原数据生成新草稿重新审批，原单保留">
              <span>重新提交</span>
            </Tooltip>
          ),
          hidden: (record.status !== 'rejected' && record.status !== 'withdrawn') || record.allowResubmit === false,
          onClick: () => {
            Modal.confirm({
              title: '将生成新草稿，确定要重新提交吗？',
              onOk: () => handleResubmit(record.id),
            });
          },
        },
      ],
    }),
  ];

  const applySheetTitle = editingDraft
    ? editingDraft.status === 'returned'
      ? '修改并重新提交'
      : '编辑草稿'
    : '发起申请';

  const applySheetFooter = editingDraft ? (
    <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
      <Button onClick={closeApply}>取消</Button>
      <Button loading={savingDraft} disabled={submitting} onClick={() => void handleUpdateDraft()}>
        保存
      </Button>
      <Button
        type="primary"
        loading={submitting}
        disabled={savingDraft}
        onClick={() => void handleSaveAndSubmitDraft()}
      >
        保存并提交
      </Button>
    </Space>
  ) : (
    <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
      <Button onClick={closeApply}>取消</Button>
      <Button loading={savingDraft} disabled={submitting} onClick={() => void handleSaveDraft()}>
        保存草稿
      </Button>
      <Button type="primary" loading={submitting} disabled={savingDraft} onClick={() => void handleSubmitApply()}>
        提交
      </Button>
    </Space>
  );

  if (listQuery.isLoading) return <PageLoading inline />;
  return (
    <div className="page-container">
      <SavedViewsBar
        pageKey="workflow-my-applications"
        currentFilters={submittedParams as unknown as Record<string, unknown>}
        onApply={(filters) => {
          // 保存的视图存的是裸字符串：按契约枚举校验后再回填（非法值当作未选）
          const saved = filters as Partial<{ status?: string; priority?: string; keyword?: string }>;
          applySearch({
            keyword: typeof saved.keyword === 'string' ? saved.keyword : '',
            status: enumValueOf(WORKFLOW_INSTANCE_STATUSES, saved.status),
            priority: enumValueOf(WORKFLOW_INSTANCE_PRIORITIES, saved.priority),
          });
        }}
      />
      <ListSearchToolbar
        className="workflow-approval-search"
        page={page}
        filters={['keyword', 'status', 'priority']}
        overrides={{
          keyword: (p) => (
            <KeywordInput placeholder="搜索申请标题 / 业务编号 / 流程名称" {...p.bindKeyword('keyword')} width={360} />
          ),
          // 派生 FilterSelect 宽 120 装不下 6 字占位「全部实例状态」，此处仅加宽（占位与契约 description 保持一致）
          status: (p) => (
            <FilterSelect
              placeholder="全部实例状态"
              items={WORKFLOW_INSTANCE_STATUS_OPTIONS}
              {...p.bind('status')}
              width={140}
            />
          ),
        }}
        create={
          <Button
            type="primary"
            icon={<Plus size={14} />}
            onClick={() => {
              void openApply();
            }}
          >
            发起申请
          </Button>
        }
        actions={
          <>
            {selectedWithdrawableIds.length > 0 ? (
              <Button
                type="tertiary"
                icon={<Undo2 size={14} />}
                disabled={selectedWithdrawableIds.length === 0}
                onClick={openBatchWithdraw}
              >
                批量撤回
              </Button>
            ) : null}
            {selectedRunningIds.length > 0 ? (
              <Button
                type="primary"
                icon={<Megaphone size={14} />}
                disabled={selectedRunningIds.length === 0}
                onClick={openBatchUrge}
              >
                批量催办
              </Button>
            ) : null}
            {selectedPrintableIds.length > 0 ? (
              <ExportButton
                entity="workflow.approval-sheets"
                formats={['pdf']}
                label={`导出审批单 PDF（${selectedPrintableIds.length}）`}
                executionMode="auto"
                permission="workflow:instance:print"
                query={{ instanceIds: selectedPrintableIds }}
              />
            ) : null}
          </>
        }
        filterTitle="我的申请筛选"
      />
      <ConfigurableTable<WorkflowInstance>
        columns={columns}
        onChange={(change) => changeSort(change, () => page.setPage(1))}
        {...tableProps}
      />

      {/* 申请详情 */}
      <InstanceDetailDrawer
        instanceId={selectedId}
        visible={detailVisible}
        onClose={() => setDetailVisible(false)}
        onResubmitted={(draft) => {
          void openEditDraft(draft);
        }}
      />

      {/* 发起 / 编辑草稿 */}
      <SideSheet
        title={applySheetTitle}
        visible={applyVisible}
        onCancel={closeApply}
        width={1080}
        bodyStyle={{ padding: 0, height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
        footer={applySheetFooter}
      >
        <div
          style={{
            flexShrink: 0,
            display: 'flex',
            gap: 12,
            alignItems: 'flex-end',
            padding: '12px 16px',
            borderBottom: '1px solid var(--semi-color-border)',
          }}
        >
          <div style={{ width: 220 }}>
            <div style={{ fontSize: 13, color: 'var(--semi-color-text-1)', marginBottom: 4 }}>流程分类</div>
            <FilterSelect
              placeholder="全部分类"
              items={categories.map((c) => ({ value: c.id, label: c.name }))}
              value={applyCategoryId ?? undefined}
              onChange={(v) => {
                const next = v ?? null;
                setApplyCategoryId(next);
                if (!editingDraft) {
                  setSelectedDef(null);
                  setDynamicFormInitValues({});
                  setFormKey((k) => k + 1);
                }
              }}
              width="100%"
              disabled={editingDraft !== null}
            />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, color: 'var(--semi-color-text-1)', marginBottom: 4 }}>
              选择流程 <span style={{ color: 'var(--semi-color-danger)' }}>*</span>
            </div>
            <Select
              placeholder="请选择要发起的流程"
              value={selectedDef?.id}
              filter
              disabled={editingDraft !== null}
              style={{ width: '100%' }}
              optionList={definitions
                .filter((d) => applyCategoryId === null || d.categoryId === applyCategoryId)
                .map((d) => ({ value: d.id, label: d.name }))}
              onChange={(v) => {
                const def = definitions.find((d) => d.id === v) ?? null;
                setSelectedDef(def);
                setDynamicFormInitValues({});
                setFormKey((k) => k + 1);
              }}
            />
          </div>
        </div>
        <div style={{ flex: 1, minHeight: 0 }}>
          {selectedDef ? (
            <WorkflowLaunchForm
              instanceId={editingDraft?.id}
              instanceSerialNo={editingDraft?.serialNo}
              key={`launch-${selectedDef.id}-${formKey}`}
              ref={launchFormRef}
              def={selectedDef}
              container="sheet"
              initialTitle={editingDraft?.title}
              initialFormData={editingDraft ? dynamicFormInitValues : undefined}
              initialPriority={editingDraft?.priority ?? undefined}
              showCc={!editingDraft}
            />
          ) : (
            <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Empty title="请选择要发起的流程" description="从上方选择流程分类与流程后填写申请表单" />
            </div>
          )}
        </div>
      </SideSheet>

      <AppModal
        title="批量撤回"
        visible={batchWithdrawVisible}
        onCancel={() => setBatchWithdrawVisible(false)}
        onOk={() => void handleBatchWithdraw()}
        confirmLoading={batchWithdrawMutation.isPending}
        okText="确认撤回"
      >
        <Typography.Text>确定撤回选中的 {selectedWithdrawableIds.length} 个申请吗？</Typography.Text>
        <TextArea
          value={batchWithdrawComment}
          onChange={setBatchWithdrawComment}
          placeholder="可选撤回说明（最多 500 个字符）"
          maxLength={500}
          rows={3}
          style={{ marginTop: 12 }}
        />
      </AppModal>

      <UrgeModal
        visible={rowUrgeId !== null}
        targets={pendingUrgeTargets(rowDetailQuery.data?.instance)}
        message={rowUrgeMessage}
        onMessageChange={setRowUrgeMessage}
        onSubmit={() => void handleRowUrge()}
        onClose={closeRowUrge}
        confirmLoading={urgeMutation.isPending}
        result={rowUrgeResult}
      />

      <UrgeModal
        title="批量催办"
        visible={batchUrgeVisible}
        message={batchUrgeMessage}
        onMessageChange={setBatchUrgeMessage}
        onSubmit={() => void handleBatchUrge()}
        onClose={closeBatchUrge}
        confirmLoading={batchUrgeMutation.isPending}
        result={batchUrgeResult}
      />
    </div>
  );
}
