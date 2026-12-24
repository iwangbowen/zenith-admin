import { lazy, Suspense, useState } from 'react';
import { Banner, Button, Modal, Space, Tabs, Tag, TextArea, Timeline, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Check, X } from 'lucide-react';
import type { WikiDoc, WikiReviewRecord } from '@zenith/shared/wiki';
import { WIKI_DOC_STATUS_LABELS, WIKI_REVIEW_ACTION_LABELS } from '@zenith/shared/wiki';
import ConfigurableTable from '@/components/ConfigurableTable';
import { ListSearchToolbar, listTableProps } from '@/components/list-page';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { KeywordInput } from '@/components/search-filters';
import AppModal from '@/components/AppModal';
import { EMPTY_PLACEHOLDER, renderEllipsis, updatedAtColumn, dateTimeColumn } from '@/utils/table-columns';
import { usePermission } from '@/hooks/usePermission';
import { useAuth } from '@/hooks/useAuth';
import { useListSearch } from '@/hooks/useListSearch';
import { usePagination } from '@/hooks/usePagination';
import { useTabScopedSelection } from '@/hooks/useTabScopedSelection';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import {
  useMyProcessedReviews,
  useReviewWikiDoc,
  useWikiDocDetail,
  useWikiDocList,
  useWikiDocReviewRecords,
  useWithdrawWikiDoc,
  wikiDocKeys,
} from '@/hooks/queries/wiki-docs';
import { WIKI_DOC_STATUS_TAG_COLOR } from '../wiki-tag-colors';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import PageLoading from '@/components/PageLoading';

const { Text } = Typography;

// Markdown 渲染（react-markdown + highlight.js）只在「预览」弹窗里用到：与 FilePreviewModal 同样按需加载，列表页 chunk 不带它
const MarkdownPreviewPanel = lazy(() => import('@/components/MarkdownPreviewPanel'));

interface SearchParams {
  keyword: string;
}

const defaultSearchParams: SearchParams = { keyword: '' };

const ACTION_TAG_COLOR: Record<WikiReviewRecord['action'], 'blue' | 'green' | 'red' | 'grey'> = {
  submit: 'blue',
  approve: 'green',
  reject: 'red',
  withdraw: 'grey',
};

type WikiApprovalTab = 'pending' | 'mine' | 'processed';

/** 待审核 Tab */
function PendingPane({ activeTab }: { activeTab: WikiApprovalTab }) {
  const { hasPermission } = usePermission();
  const { user } = useAuth();
  const canReview = hasPermission('wiki:approval:review');
  // 禁自审（与后端同口径）：作者或最后编辑人为本人时不展示审核动作
  const isSelfReview = (record: WikiDoc) =>
    record.createdBy === user?.id || record.updatedBy === user?.id || record.lastSubmitActorId === user?.id;

  const { page, pageSize, buildPagination, bindKeyword, submittedParams, handleSearch, handleReset } =
    useListSearch<SearchParams>({ urlKey: 'pendingPane', defaults: defaultSearchParams, listKey: wikiDocKeys.lists });

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({ keyword: submittedParams.keyword });

  const listQuery = useWikiDocList({ page, pageSize, status: 'pending', ...filterQuery });

  const reviewMutation = useReviewWikiDoc();
  // 预览 / 驳回弹窗归属于「待审核」页签，切走页签后不保留上一层弹窗
  const [previewId, setPreviewId] = useTabScopedSelection<number>(activeTab, 'pending');
  const previewQuery = useWikiDocDetail(previewId);
  const [rejectTarget, setRejectTarget] = useTabScopedSelection<WikiDoc>(activeTab, 'pending');
  const [rejectReason, setRejectReason] = useState('');

  function handleApprove(record: WikiDoc) {
    Modal.confirm({
      title: `确认通过「${record.title}」并发布？`,
      content: '发布后，所有可访问该空间的成员将立即看到当前版本。',
      okText: '通过并发布',
      onOk: async () => {
        await reviewMutation.mutateAsync({ params: { id: record.id }, body: { action: 'approve' } });
        Toast.success('已通过并发布');
        setPreviewId(undefined);
      },
    });
  }

  function handleReject() {
    if (!rejectTarget) return;
    const reason = rejectReason.trim();
    if (!reason) {
      Toast.warning('请填写驳回意见');
      return;
    }
    reviewMutation.mutate(
      { params: { id: rejectTarget.id }, body: { action: 'reject', reason } },
      {
        onSuccess: () => {
          Toast.success('已驳回');
          setRejectTarget(undefined);
          setRejectReason('');
          setPreviewId(undefined);
        },
      },
    );
  }

  const columns: ColumnProps<WikiDoc>[] = [
    { title: '标题', dataIndex: 'title', minWidth: 240, render: renderEllipsis },
    { title: '所属空间', dataIndex: 'spaceName', width: 140, render: renderEllipsis },
    { title: '作者', dataIndex: 'authorName', width: 120, render: (v: string | null) => v ?? EMPTY_PLACEHOLDER },
    { title: '版本', dataIndex: 'currentVersion', width: 80, render: (v: number) => `v${v}` },
    updatedAtColumn,
    createOperationColumn<WikiDoc>({
      width: 210,
      desktopInlineKeys: ['preview', 'approve', 'reject'],
      actions: (record) => [
        { key: 'preview', label: '预览', onClick: () => setPreviewId(record.id) },
        ...(canReview && !isSelfReview(record)
          ? [
              {
                key: 'approve',
                label: '通过',
                onClick: () => handleApprove(record),
              },
              {
                key: 'reject',
                label: '驳回',
                danger: true,
                onClick: () => {
                  setRejectTarget(record);
                  setRejectReason('');
                },
              },
            ]
          : []),
      ],
    }),
  ];

  return (
    <>
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索标题..." {...bindKeyword('keyword')} />}
        onSearch={handleSearch}
        onReset={handleReset}
      />

      <ConfigurableTable<WikiDoc>
        columns={columns}
        empty="没有待审核的文档"
        {...listTableProps(listQuery, { pagination: buildPagination })}
      />

      <AppModal
        title={previewQuery.data?.title ?? '文档预览'}
        visible={previewId !== undefined}
        closeOnEsc
        width={860}
        onCancel={() => setPreviewId(undefined)}
        footer={
          canReview && previewQuery.data && !isSelfReview(previewQuery.data) ? (
            <Space spacing={8}>
              <Button
                icon={<X size={14} />}
                type="danger"
                onClick={() => {
                  setRejectTarget(previewQuery.data!);
                  setRejectReason('');
                }}
              >
                驳回
              </Button>
              <Button
                theme="solid"
                icon={<Check size={14} />}
                loading={reviewMutation.isPending}
                onClick={() => handleApprove(previewQuery.data!)}
              >
                通过并发布
              </Button>
            </Space>
          ) : null
        }
      >
        {canReview && previewQuery.data && isSelfReview(previewQuery.data) ? (
          <Banner
            type="warning"
            description="这是你自己编辑/提交的文档，按职责分离不能自审，请等待其他审核人处理"
            style={{ marginBottom: 12 }}
          />
        ) : null}
        {previewQuery.isError ? (
          <Banner type="danger" description="文档预览加载失败" style={{ marginBottom: 12 }}>
            <Button size="small" style={{ marginTop: 8 }} onClick={() => void previewQuery.refetch()}>
              重试
            </Button>
          </Banner>
        ) : null}
        <div
          style={{
            height: '60vh',
            overflow: 'hidden',
            border: '1px solid var(--semi-color-border)',
            borderRadius: 'var(--semi-border-radius-medium)',
          }}
        >
          <Suspense
            fallback={
              <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <PageLoading inline label="加载预览组件" />
              </div>
            }
          >
            <MarkdownPreviewPanel content={previewQuery.data?.content ?? ''} />
          </Suspense>
        </div>
      </AppModal>

      <AppModal
        title={`驳回「${rejectTarget?.title ?? ''}」`}
        visible={!!rejectTarget}
        closeOnEsc
        width={480}
        onCancel={() => setRejectTarget(undefined)}
        onOk={handleReject}
        okText="确认驳回"
        okButtonProps={{ type: 'danger', loading: reviewMutation.isPending }}
      >
        <Text type="tertiary">驳回后文档将标记为「已驳回」，作者可修改后重新提交。</Text>
        <TextArea
          style={{ marginTop: 12 }}
          value={rejectReason}
          onChange={setRejectReason}
          placeholder="请填写驳回意见（必填）"
          rows={4}
          maxCount={500}
        />
      </AppModal>
    </>
  );
}

/** 我提交的 Tab：完整提交历史，支持撤回待审文档与查看时间线 */
function MySubmissionsPane({ activeTab }: { activeTab: WikiApprovalTab }) {
  const { hasPermission } = usePermission();
  const { page, pageSize, buildPagination } = usePagination({ urlKey: 'mySubmissionsPane' });
  const listQuery = useWikiDocList({ page, pageSize, submitted: true });

  const withdrawMutation = useWithdrawWikiDoc();
  const [timelineDocId, setTimelineDocId] = useTabScopedSelection<number>(activeTab, 'mine');
  const timelineQuery = useWikiDocReviewRecords(timelineDocId, timelineDocId !== undefined);

  const columns: ColumnProps<WikiDoc>[] = [
    { title: '标题', dataIndex: 'title', minWidth: 240, render: renderEllipsis },
    { title: '所属空间', dataIndex: 'spaceName', width: 140, render: renderEllipsis },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (v: WikiDoc['status']) => <Tag color={WIKI_DOC_STATUS_TAG_COLOR[v]}>{WIKI_DOC_STATUS_LABELS[v]}</Tag>,
    },
    { title: '驳回意见', dataIndex: 'rejectReason', width: 220, render: renderEllipsis },
    updatedAtColumn,
    createOperationColumn<WikiDoc>({
      width: 180,
      desktopInlineKeys: ['timeline', 'withdraw'],
      actions: (record) => [
        { key: 'timeline', label: '审核记录', onClick: () => setTimelineDocId(record.id) },
        ...(record.status === 'pending' && hasPermission('wiki:doc:publish')
          ? [
              {
                key: 'withdraw',
                label: '撤回',
                onClick: () =>
                  Modal.confirm({
                    title: `撤回「${record.title}」的审核申请？`,
                    content: '撤回后文档回到草稿，可继续编辑后重新提交。',
                    okText: '撤回',
                    onOk: async () => {
                      await withdrawMutation.mutateAsync({ params: { id: record.id } });
                      Toast.success('已撤回，可继续编辑');
                    },
                  }),
              },
            ]
          : []),
      ],
    }),
  ];

  return (
    <>
      <ConfigurableTable<WikiDoc>
        columns={columns}
        empty="还没有提交过文档审核"
        {...listTableProps(listQuery, { pagination: buildPagination })}
      />

      <AppModal
        title="审核记录"
        visible={timelineDocId !== undefined}
        closeOnEsc
        width={520}
        footer={null}
        onCancel={() => setTimelineDocId(undefined)}
      >
        {timelineQuery.isPending ? <PageLoading inline /> : null}
        {timelineQuery.isError ? (
          <div>
            <Text type="danger">审核记录加载失败。</Text>
            <Button size="small" style={{ marginLeft: 8 }} onClick={() => void timelineQuery.refetch()}>
              重试
            </Button>
          </div>
        ) : null}
        <Timeline>
          {(timelineQuery.data ?? []).map((r) => (
            <Timeline.Item
              key={r.id}
              time={r.createdAt}
              type={r.action === 'approve' ? 'success' : r.action === 'reject' ? 'error' : 'default'}
            >
              <Space spacing={8}>
                <Tag size="small" color={ACTION_TAG_COLOR[r.action]}>
                  {WIKI_REVIEW_ACTION_LABELS[r.action]}
                </Tag>
                <Text>{r.actorName ?? EMPTY_PLACEHOLDER}</Text>
                <Text type="tertiary" size="small">
                  v{r.version}
                </Text>
              </Space>
              {r.reason ? (
                <div>
                  <Text type="tertiary" size="small">
                    {r.reason}
                  </Text>
                </div>
              ) : null}
            </Timeline.Item>
          ))}
        </Timeline>
        {timelineQuery.data?.length === 0 ? <Text type="tertiary">暂无审核记录</Text> : null}
      </AppModal>
    </>
  );
}

/** 已处理 Tab：我通过 / 驳回过的记录 */
function ProcessedPane() {
  const { page, pageSize, buildPagination } = usePagination({ urlKey: 'processedPane' });
  const listQuery = useMyProcessedReviews({ page, pageSize });

  const columns: ColumnProps<WikiReviewRecord>[] = [
    { title: '文档标题', dataIndex: 'docTitle', width: 260, render: renderEllipsis },
    {
      title: '处理结果',
      dataIndex: 'action',
      width: 110,
      render: (v: WikiReviewRecord['action']) => <Tag color={ACTION_TAG_COLOR[v]}>{WIKI_REVIEW_ACTION_LABELS[v]}</Tag>,
    },
    { title: '版本', dataIndex: 'version', width: 80, render: (v: number) => `v${v}` },
    { title: '意见', dataIndex: 'reason', width: 240, render: renderEllipsis },
    dateTimeColumn('处理时间', 'createdAt'),
  ];

  return (
    <ConfigurableTable<WikiReviewRecord>
      columns={columns}
      empty="还没有处理过审核"
      {...listTableProps(listQuery, { pagination: buildPagination })}
    />
  );
}

export default function WikiApprovalsPage() {
  const [activeTab, setActiveTab] = useUrlTabState(['pending', 'mine', 'processed'] as const, 'pending');
  const { hasPermission } = usePermission();
  return (
    <div className="page-container page-tabs-page">
      {!hasPermission('wiki:doc:list') ? (
        <Banner
          type="warning"
          description="待审核与我提交的列表需要「文档查询」权限（wiki:doc:list），当前账号仅有审核菜单权限时列表将无法加载，请联系管理员补配；「已处理」Tab 不受影响。"
          style={{ marginBottom: 12 }}
        />
      ) : null}
      <Tabs type="line" collapsible="auto" activeKey={activeTab} onChange={(k) => setActiveTab(k as typeof activeTab)}>
        <Tabs.TabPane tab="待审核" itemKey="pending">
          <PendingPane activeTab={activeTab} />
        </Tabs.TabPane>
        <Tabs.TabPane tab="我提交的" itemKey="mine">
          <MySubmissionsPane activeTab={activeTab} />
        </Tabs.TabPane>
        <Tabs.TabPane tab="已处理" itemKey="processed">
          <ProcessedPane />
        </Tabs.TabPane>
      </Tabs>
    </div>
  );
}
