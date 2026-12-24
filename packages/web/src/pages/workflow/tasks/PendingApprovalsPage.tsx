import { lazy, Suspense, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AppModal } from '@/components/AppModal';
import { Button, Select, SideSheet, Spin, Tag, TextArea, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import OverflowTagList, { type OverflowTagItem } from '@/components/OverflowTagList';
import type { SignatureInput } from '@zenith/shared/core';
import type { WorkflowBatchActionResponse } from '@zenith/shared/workflow';
import WorkflowBatchResults from '@/components/workflow/WorkflowBatchResults';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Plus } from 'lucide-react';
import WorkflowSummaryLine from '@/components/workflow/WorkflowSummaryLine';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import WorkflowPriorityTag from '@/components/workflow/WorkflowPriorityTag';
import WorkflowSLATag from '@/components/workflow/WorkflowSLATag';
import WorkflowApprovalDetailSheet from '@/components/workflow/WorkflowApprovalDetailSheet';
import { WorkflowMySignGroupsModal } from '@/components/workflow/WorkflowMySignGroupsModal';
import SavedViewsBar from '@/components/workflow/SavedViewsBar';
import { useListSearch } from '@/hooks/useListSearch';
import { parseListDeepLinkId, useListDeepLink } from '@/hooks/useListDeepLink';
import { useQuickPhrases } from '@/hooks/useQuickPhrases';
import { dateTimeColumn, EMPTY_PLACEHOLDER, renderEllipsis, useServerTableSort } from '../../../utils/table-columns';
import { workflowPendingMineSortFields } from '@zenith/shared/workflow';
import { useWorkflowSelectableUsers } from '@/hooks/queries/workflow-shared';
import { ApiError } from '@/lib/query';
import {
  fetchPendingWorkflowTasks,
  type PendingWorkflowItem,
  useBatchApproveWorkflowTasks,
  useBatchRejectWorkflowTasks,
  useConsultWorkflowTask,
  useMyWorkflowConsults,
  usePendingWorkflowTasks,
  usePendingWorkflowDefinitionOptions,
  useReplyWorkflowConsult,
  workflowTaskKeys,
} from '@/hooks/queries/workflow-tasks';
import { FilterSelect, KeywordInput } from '@/components/search-filters';
import { ListSearchToolbar, listTableProps, useRowSelection } from '@/components/list-page';
import { useFilterQuery } from '@/hooks/useFilterQuery';

interface SearchParams {
  keyword: string;
  definitionId?: number;
}

const defaultSearchParams: SearchParams = { keyword: '', definitionId: undefined };

type PendingItem = PendingWorkflowItem;
type SheetState = { instanceId: number; taskId: number | null; action: 'approve' | 'reject' | null };
/** 批量审批交互状态（模式与意见总是一起出现/重置） */
type BatchMode = 'approve' | 'signedApprove' | 'reject';
type BatchState = { mode: BatchMode; comment: string } | null;
const SignatureField = lazy(() => import('@/components/signature/SignatureField'));
/** 发起协办弹窗状态（打开时一次性初始化，关闭即整体丢弃） */
type ConsultState = { taskId: number; userIds: number[]; question: string } | null;

export default function PendingApprovalsPage() {
  const queryClient = useQueryClient();
  const { sort, sortColumn, changeSort } = useServerTableSort(workflowPendingMineSortFields, { urlKey: 'list' });
  const {
    selectedRowKeys,
    setSelectedRowKeys,
    clear: clearSelection,
    rowSelection,
  } = useRowSelection<number, PendingItem>({
    extra: {
      getCheckboxProps: (record: PendingItem) => ({
        disabled: !!record.requiresIndividual || record.pendingSignaturePolicy === 'handwritten',
      }),
    },
  });
  const {
    page,
    pageSize,
    setPage,
    buildPagination,
    bind,
    bindKeyword,
    submittedParams,
    handleSearch,
    applySearch,
    handleReset,
  } = useListSearch<SearchParams>({
    urlKey: 'list',
    defaults: defaultSearchParams,
    listKey: workflowTaskKeys.pendingLists,
    onSearch: clearSelection,
    onReset: clearSelection,
  });
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [mySignGroupsVisible, setMySignGroupsVisible] = useState(false);
  // 深链：/workflow/pending?instanceId=&taskId= 自动弹出对应审批详情；?consults=1 打开「我的协办」抽屉（发起工作台概览卡片）——消费后清掉参数
  useListDeepLink(['instanceId', 'taskId', 'consults'], (params) => {
    const instanceId = parseListDeepLinkId(params.instanceId);
    const taskId = parseListDeepLinkId(params.taskId);
    if (instanceId !== undefined && taskId !== undefined) setSheet({ instanceId, taskId, action: null });
    if (params.consults === '1' || params.consults === 'true') setMyConsultsVisible(true);
  });
  const { renderPhraseBar, phraseManageModal } = useQuickPhrases();
  const [batch, setBatch] = useState<BatchState>(null);
  const [batchSignature, setBatchSignature] = useState<SignatureInput | null>(null);
  const [batchResult, setBatchResult] = useState<{
    result: WorkflowBatchActionResponse;
    titles: Record<number, string>;
    instances: Record<number, number>;
  } | null>(null);
  const [consult, setConsult] = useState<ConsultState>(null);
  const [myConsultsVisible, setMyConsultsVisible] = useState(false);
  const [replyDraft, setReplyDraft] = useState<Record<number, string>>({});
  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    definitionId: submittedParams.definitionId,
  });

  const listParams = { page, pageSize, ...filterQuery };
  const listQuery = usePendingWorkflowTasks({ ...listParams, ...sort });
  const definitionsQuery = usePendingWorkflowDefinitionOptions();
  const usersQuery = useWorkflowSelectableUsers({ enabled: consult !== null });
  const myConsultsQuery = useMyWorkflowConsults(myConsultsVisible);
  const batchApproveMutation = useBatchApproveWorkflowTasks();
  const batchRejectMutation = useBatchRejectWorkflowTasks();
  const consultMutation = useConsultWorkflowTask();
  const replyMutation = useReplyWorkflowConsult();
  const definitions = definitionsQuery.data ?? [];
  const userOptions = useMemo(
    () => (usersQuery.data ?? []).map((u) => ({ label: `${u.nickname ?? u.username}`, value: u.id })),
    [usersQuery.data],
  );
  const myConsults = myConsultsQuery.data?.list ?? [];
  const batchSubmitting = batchApproveMutation.isPending || batchRejectMutation.isPending;
  const submitting = consultMutation.isPending;
  const selectedSignatureCount = (listQuery.data?.list ?? []).filter(
    (item) => selectedRowKeys.includes(item.pendingTaskId) && item.pendingSignaturePolicy === 'reusable',
  ).length;
  const selectedRequiresSignature = selectedSignatureCount > 0;
  const openBatch = (mode: BatchMode) => {
    setBatchSignature(null);
    setBatch({ mode, comment: '' });
  };

  const handleBatch = async () => {
    if (batchSubmitting || !batch) return;
    // 行键即待办任务 ID（同一实例可能有多条并行待办，各自独立勾选/审批）
    const taskIds = selectedRowKeys;
    if (taskIds.length === 0) {
      Toast.warning('请先选择待审批项');
      return;
    }
    if (batch.mode === 'reject' && !batch.comment.trim()) {
      Toast.error('请填写驳回原因');
      return;
    }
    if (batch.mode === 'signedApprove' && batchSignature?.source !== 'saved') {
      Toast.error('请先确认本次使用的个人签名');
      return;
    }
    try {
      const latest = await fetchPendingWorkflowTasks(listParams);
      const latestTaskIds = new Set((latest?.list ?? []).map((item) => item.pendingTaskId));
      const staleKeys = selectedRowKeys.filter((taskId) => !latestTaskIds.has(taskId));
      if (staleKeys.length > 0) {
        Toast.warning('部分任务状态已变化，请刷新后重试');
        setPage(latest.page);
        void queryClient.setQueryData(workflowTaskKeys.pendingList(listParams), latest);
        setSelectedRowKeys((keys) => keys.filter((key) => !staleKeys.includes(key)));
        return;
      }
      const selectedItems = latest.list.filter((item) => taskIds.includes(item.pendingTaskId));
      if (batch.mode === 'approve' && selectedItems.some((item) => item.pendingSignaturePolicy === 'reusable')) {
        Toast.warning('所选待办包含签名要求，请使用「使用我的签名并批量同意」');
        return;
      }
      const res =
        batch.mode === 'reject'
          ? await batchRejectMutation.mutateAsync({ body: { taskIds, comment: batch.comment.trim() } })
          : await batchApproveMutation.mutateAsync({
              body: {
                taskIds,
                comment: batch.comment.trim() || undefined,
                signature:
                  batch.mode === 'signedApprove' && batchSignature?.source === 'saved' ? batchSignature : undefined,
              },
            });
      setBatchResult({
        result: res,
        titles: Object.fromEntries(selectedItems.map((item) => [item.pendingTaskId, item.title])),
        instances: Object.fromEntries(selectedItems.map((item) => [item.pendingTaskId, item.id])),
      });
      const failed = res.failed ?? 0;
      if (failed > 0) {
        const reasons = [
          ...new Set((res.results ?? []).filter((r) => !r.success && r.message).map((r) => r.message as string)),
        ];
        Toast.warning(reasons.length > 0 ? `批量处理完成（${reasons.join('；')}）` : '部分任务未处理');
      } else {
        Toast.success('批量处理完成');
      }
      setBatch(null);
      setBatchSignature(null);
      clearSelection();
    } catch (err) {
      // 409 并发冲突：任务已被他人处理/流程状态变化，刷新列表引导重试（request 层已 toast 兜底其它错误）
      if (err instanceof ApiError && err.code === 409) {
        Toast.warning('任务状态已变化，已刷新列表，请重新选择');
        clearSelection();
        void queryClient.invalidateQueries({ queryKey: workflowTaskKeys.pendingLists });
      }
    }
  };

  const openConsult = (record: PendingItem) => {
    setConsult({ taskId: record.pendingTaskId, userIds: [], question: '' });
  };

  const submitConsult = async () => {
    if (!consult) return;
    if (consult.userIds.length === 0) {
      Toast.warning('请选择协办人');
      return;
    }
    await consultMutation.mutateAsync({
      params: { taskId: consult.taskId },
      body: { consulteeIds: consult.userIds, question: consult.question || undefined },
    });
    Toast.success('已发起协办');
    setConsult(null);
  };

  const openMyConsults = () => {
    setMyConsultsVisible(true);
  };

  const submitReply = async (id: number) => {
    const opinion = (replyDraft[id] ?? '').trim();
    if (!opinion) {
      Toast.warning('请填写协办意见');
      return;
    }
    await replyMutation.mutateAsync({ params: { id }, body: { opinion } });
    Toast.success('已回复');
  };

  const columns: ColumnProps<PendingItem>[] = [
    {
      title: '申请标题',
      dataIndex: 'title',
      minWidth: 220,
      render: (v: string, record: PendingItem) => {
        const titleTags: OverflowTagItem[] = [
          ...(record.pendingDelegatedFromName
            ? [
                {
                  key: 'delegated',
                  label: (
                    <Tooltip
                      content={
                        record.pendingDelegationMode === 'suggest'
                          ? `${record.pendingDelegatedFromName} 委托你提出审批建议，最终由其确认`
                          : `代 ${record.pendingDelegatedFromName} 审批，你的操作将直接推进流程`
                      }
                    >
                      代 {record.pendingDelegatedFromName}
                    </Tooltip>
                  ),
                  color: 'cyan' as const,
                },
              ]
            : []),
          ...(record.requiresIndividual ? [{ key: 'individual', label: '需单独审批', color: 'amber' as const }] : []),
          ...(!record.requiresIndividual && record.pendingSignaturePolicy === 'reusable'
            ? [{ key: 'signature', label: '需签名', color: 'blue' as const }]
            : []),
        ];
        return (
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
              <Typography.Text ellipsis={{ showTooltip: true }} style={{ flex: 1, minWidth: 0 }}>
                {v}
              </Typography.Text>
              {titleTags.length > 0 && (
                <div style={{ minWidth: 0, maxWidth: 240 }}>
                  <OverflowTagList items={titleTags} contentWidth="100%" tagSize="small" />
                </div>
              )}
            </div>
            <WorkflowSummaryLine items={record.summary} />
          </div>
        );
      },
    },
    {
      title: '优先级',
      dataIndex: 'priority',
      width: 80,
      ...sortColumn('priority'),
      render: (v: PendingItem['priority']) => <WorkflowPriorityTag priority={v} />,
    },
    {
      title: '时限',
      dataIndex: 'slaLevel',
      width: 150,
      render: (_: unknown, record: PendingItem) => (
        <WorkflowSLATag level={record.slaLevel} overdueSec={record.slaOverdueSec} deadline={record.slaDeadline} />
      ),
    },
    {
      title: '流程名称',
      dataIndex: 'definitionName',
      width: 200,
      render: renderEllipsis,
    },
    {
      title: '申请人',
      dataIndex: 'initiatorName',
      width: 150,
      render: (v: string | null) =>
        v ? (
          <Typography.Text ellipsis={{ showTooltip: true }} style={{ maxWidth: '100%' }}>
            {v}
          </Typography.Text>
        ) : (
          <span style={{ color: 'var(--semi-color-text-2)' }}>{EMPTY_PLACEHOLDER}</span>
        ),
    },
    { ...dateTimeColumn('提交时间', 'createdAt'), ...sortColumn('createdAt') },
    createOperationColumn<PendingItem>({
      width: 290,
      desktopInlineKeys: ['detail', 'approve', 'reject'],
      actions: (record) => [
        {
          key: 'detail',
          label: '详情',
          onClick: () => setSheet({ instanceId: record.id, taskId: record.pendingTaskId, action: null }),
        },
        {
          key: 'approve',
          label: record.pendingTaskNodeType === 'handler' ? '完成办理' : '同意',
          type: 'primary',
          onClick: () => setSheet({ instanceId: record.id, taskId: record.pendingTaskId, action: 'approve' }),
        },
        {
          key: 'reject',
          label: record.pendingTaskNodeType === 'handler' ? '无法办理' : '拒绝',
          danger: true,
          onClick: () => setSheet({ instanceId: record.id, taskId: record.pendingTaskId, action: 'reject' }),
        },
        { key: 'consult', label: '协办', onClick: () => openConsult(record) },
      ],
    }),
  ];

  return (
    <div className="page-container">
      <SavedViewsBar
        pageKey="workflow-pending"
        currentFilters={submittedParams as unknown as Record<string, unknown>}
        onApply={(filters) => {
          const next = { ...defaultSearchParams, ...(filters as Partial<SearchParams>) };
          applySearch(next);
        }}
      />
      <ListSearchToolbar
        className="workflow-approval-search"
        keyword={
          <KeywordInput placeholder="搜索申请标题 / 业务编号 / 流程名称" {...bindKeyword('keyword')} width={360} />
        }
        filters={
          <FilterSelect<number>
            placeholder="全部流程类型"
            items={definitions.map((d) => ({ value: d.id, label: d.name }))}
            {...bind('definitionId')}
            width={180}
          />
        }
        onSearch={handleSearch}
        onReset={handleReset}
        actions={
          <>
            <Button type="tertiary" onClick={openMyConsults}>
              我的协办
            </Button>
            <Button type="tertiary" onClick={() => setMySignGroupsVisible(true)}>
              我的加签
            </Button>
            {selectedRowKeys.length > 0 ? (
              <>
                <Button
                  type="primary"
                  theme="solid"
                  icon={<Plus size={14} />}
                  disabled={selectedRequiresSignature}
                  onClick={() => openBatch('approve')}
                >
                  批量同意（{selectedRowKeys.length}）
                </Button>
                {selectedRequiresSignature && (
                  <Button type="primary" theme="solid" onClick={() => openBatch('signedApprove')}>
                    使用我的签名并批量同意
                  </Button>
                )}
                <Button type="danger" theme="solid" onClick={() => openBatch('reject')}>
                  批量拒绝（{selectedRowKeys.length}）
                </Button>
              </>
            ) : null}
          </>
        }
        filterTitle="待办审批筛选"
      />
      <ConfigurableTable<PendingItem>
        columns={columns}
        onChange={(change) =>
          changeSort(change, () => {
            clearSelection();
            setPage(1);
          })
        }
        {...listTableProps(listQuery, {
          pagination: (total, _onFetch, settled) => {
            const p = buildPagination(total, undefined, settled);
            return {
              ...p,
              onPageChange: (next) => {
                clearSelection();
                p.onPageChange(next);
              },
              onPageSizeChange: (size) => {
                clearSelection();
                p.onPageSizeChange(size);
              },
            };
          },
          rowKey: 'pendingTaskId',
          rowSelection,
        })}
      />

      <WorkflowApprovalDetailSheet
        instanceId={sheet?.instanceId ?? null}
        taskId={sheet?.taskId ?? null}
        initialAction={sheet?.action ?? null}
        visible={!!sheet}
        onClose={() => setSheet(null)}
      />
      <WorkflowMySignGroupsModal
        visible={mySignGroupsVisible}
        onClose={() => setMySignGroupsVisible(false)}
        onOpenInstance={(instanceId) => setSheet({ instanceId, taskId: null, action: null })}
      />

      <AppModal
        title={
          batch?.mode === 'signedApprove'
            ? `使用我的签名并批量同意（${selectedRowKeys.length}）`
            : batch?.mode === 'approve'
              ? `批量同意（${selectedRowKeys.length}）`
              : `批量拒绝（${selectedRowKeys.length}）`
        }
        visible={!!batch}
        onCancel={() => {
          if (!batchSubmitting) {
            setBatch(null);
            setBatchSignature(null);
          }
        }}
        onOk={() => void handleBatch()}
        okButtonProps={{
          loading: batchSubmitting,
          type: batch?.mode === 'reject' ? 'danger' : 'primary',
          disabled: batch?.mode === 'signedApprove' && batchSignature?.source !== 'saved',
        }}
        okText={batch?.mode === 'signedApprove' ? '使用我的签名并批量同意' : '确认'}
        style={{ width: 480 }}
      >
        <Typography.Text type="tertiary" style={{ display: 'block', marginBottom: 8 }}>
          将对选中的 {selectedRowKeys.length} 条待办执行{batch?.mode === 'reject' ? '拒绝' : '同意'}
          操作。每条任务会独立校验并展示处理结果，必须现场手写的任务请单独处理。
        </Typography.Text>
        <TextArea
          value={batch?.comment ?? ''}
          onChange={(v) => setBatch((b) => (b ? { ...b, comment: v } : b))}
          placeholder={batch?.mode === 'reject' ? '批量拒绝原因（必填）' : '批量审批意见（可选）'}
          autosize={{ minRows: 2, maxRows: 4 }}
          maxCount={500}
        />
        <div style={{ marginTop: 8 }}>
          {renderPhraseBar((t) => setBatch((b) => (b ? { ...b, comment: b.comment ? `${b.comment} ${t}` : t } : b)))}
        </div>
        {batch?.mode === 'signedApprove' && (
          <div style={{ marginTop: 12 }}>
            <Typography.Paragraph>
              其中 {selectedSignatureCount} 项使用以下个人签名，其余按节点规则同意。请确认本次批量签署。
            </Typography.Paragraph>
            <Suspense fallback={<Spin size="small" />}>
              <SignatureField
                policy="reusable"
                savedOnly
                autoSelectSaved
                value={batchSignature}
                onChange={setBatchSignature}
              />
            </Suspense>
          </div>
        )}
      </AppModal>
      <AppModal
        title="批量审批结果"
        visible={batchResult !== null}
        onCancel={() => setBatchResult(null)}
        footer={null}
        width={600}
      >
        {batchResult && (
          <WorkflowBatchResults
            {...batchResult}
            onOpenTask={(taskId) => {
              const instanceId = batchResult.instances[taskId];
              if (instanceId) {
                setBatchResult(null);
                setSheet({ instanceId, taskId, action: null });
              }
            }}
          />
        )}
      </AppModal>
      {phraseManageModal}

      <AppModal
        title="邀请协办"
        visible={!!consult}
        closeOnEsc={false}
        onCancel={() => setConsult(null)}
        onOk={() => void submitConsult()}
        okButtonProps={{ loading: submitting, type: 'primary' }}
        okText="发起协办"
        style={{ width: 480 }}
      >
        <Typography.Text type="tertiary" style={{ display: 'block', marginBottom: 8 }}>
          邀请他人就本单据给出协办意见（不代替你审批，你仍需自行决策）。
        </Typography.Text>
        <Select
          multiple
          filter
          style={{ width: '100%', marginBottom: 8 }}
          placeholder="选择协办人"
          optionList={userOptions}
          value={consult?.userIds ?? []}
          maxTagCount={2}
          showRestTagsPopover
          onChange={(v) => setConsult((s) => (s ? { ...s, userIds: (v as number[]) ?? [] } : s))}
        />
        <TextArea
          value={consult?.question ?? ''}
          onChange={(v) => setConsult((s) => (s ? { ...s, question: v } : s))}
          placeholder="协办说明（可选）"
          autosize={{ minRows: 2, maxRows: 4 }}
          maxCount={500}
        />
      </AppModal>

      <SideSheet
        title="我的协办"
        visible={myConsultsVisible}
        onCancel={() => setMyConsultsVisible(false)}
        width={560}
        bodyStyle={{ padding: 16 }}
      >
        {myConsults.length === 0 ? (
          <Typography.Text type="tertiary">暂无协办邀请。</Typography.Text>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {myConsults.map((c) => (
              <div
                key={c.id}
                style={{
                  border: '1px solid var(--semi-color-border)',
                  borderRadius: 'var(--semi-border-radius-medium)',
                  padding: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                  <Typography.Text strong>{c.inviterName ?? `用户#${c.inviterId}`}</Typography.Text>
                  <Typography.Text type="tertiary" size="small">
                    邀请你协办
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
                </div>
                {c.question && (
                  <div style={{ marginBottom: 6, color: 'var(--semi-color-text-2)' }}>问题：{c.question}</div>
                )}
                {c.status === 'replied' ? (
                  <div>我的意见：{c.opinion}</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <TextArea
                      value={replyDraft[c.id] ?? ''}
                      onChange={(v) => setReplyDraft((prev) => ({ ...prev, [c.id]: v }))}
                      placeholder="填写协办意见"
                      autosize={{ minRows: 2, maxRows: 4 }}
                      maxCount={1000}
                    />
                    <div>
                      <Button type="primary" size="small" onClick={() => void submitReply(c.id)}>
                        回复
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </SideSheet>
    </div>
  );
}
