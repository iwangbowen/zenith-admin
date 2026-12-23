/**
 * 工作流触发器执行记录
 * 列表 + 详情抽屉，支持按状态 / 实例 ID / 节点 key 过滤
 */
import { useState } from 'react';
import { InputNumber, SideSheet, Tag, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import DateTimeText from '@/components/DateTimeText';
import {
  EMPTY_PLACEHOLDER,
  createdAtColumn,
  renderCodeEllipsis,
  renderEllipsis,
  useServerTableSort,
} from '@/utils/table-columns';
import { ConfigurableTable } from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import WorkflowInstanceCell from '@/components/workflow/WorkflowInstanceCell';
import WorkflowInstanceDetailSheet from '@/components/workflow/WorkflowInstanceDetailSheet';
import {
  WORKFLOW_TRIGGER_EXECUTION_STATUS_LABELS,
  WORKFLOW_TRIGGER_EXECUTION_STATUS_OPTIONS,
  WORKFLOW_TRIGGER_TYPE_LABELS,
  workflowTriggerExecutionSortFields,
  type WorkflowTriggerExecution,
  type WorkflowTriggerExecutionStatus,
  type WorkflowTriggerType,
} from '@zenith/shared/workflow';
import {
  useWorkflowTriggerExecutionDetail,
  useWorkflowTriggerExecutionList,
  workflowTriggerExecutionKeys,
} from '@/hooks/queries/workflow-trigger-executions';

import { KeywordInput, StatusSelect } from '@/components/search-filters';
import { ListSearchToolbar } from '@/components/list-page';
import { JsonBlock } from '@/components/JsonBlock';
import { TextBlock } from '@/components/TextBlock';
import { useListPage } from '@/hooks/useListPage';

const STATUS_COLORS: Record<WorkflowTriggerExecutionStatus, 'grey' | 'blue' | 'green' | 'red' | 'orange'> = {
  pending: 'grey',
  running: 'blue',
  success: 'green',
  failed: 'red',
  retrying: 'orange',
};

export default function WorkflowTriggerExecutionsPage() {
  interface SearchParams {
    status?: WorkflowTriggerExecutionStatus;
    instanceId: number | undefined;
    nodeKey: string;
  }
  const defaultSearchParams: SearchParams = { status: undefined, instanceId: undefined, nodeKey: '' };
  const { sort, sortColumn, changeSort } = useServerTableSort(workflowTriggerExecutionSortFields, { urlKey: 'list' });
  const { bind, handleSearch, handleReset, resetPage, tableProps } = useListPage({
    urlKey: 'list',
    defaults: defaultSearchParams,
    listKey: workflowTriggerExecutionKeys.lists,
    useList: useWorkflowTriggerExecutionList,
    toQuery: (s) => ({ status: s.status, instanceId: s.instanceId, nodeKey: s.nodeKey }),
    extraQuery: sort,
  });

  const [detailId, setDetailId] = useState<number | null>(null);
  const detailQuery = useWorkflowTriggerExecutionDetail(detailId, detailId !== null);
  const detail = detailQuery.data ?? null;
  const [detailInstanceId, setDetailInstanceId] = useState<number | null>(null);

  const openDetail = (row: WorkflowTriggerExecution) => {
    setDetailId(row.id);
  };

  const columns: ColumnProps<WorkflowTriggerExecution>[] = [
    { title: 'ID', dataIndex: 'id', width: 70 },
    {
      title: '实例',
      dataIndex: 'instanceId',
      width: 200,
      render: (v: number, r) => (
        <WorkflowInstanceCell
          size="small"
          instanceId={v}
          title={r.instanceTitle}
          showSub={false}
          onOpen={(id) => setDetailInstanceId(id)}
        />
      ),
    },
    {
      title: '节点',
      dataIndex: 'nodeName',
      width: 140,
      render: (_: unknown, r) => renderEllipsis(r.nodeName || r.nodeKey),
    },
    {
      title: '节点 Key',
      dataIndex: 'nodeKey',
      // 生成串（如 trigger_1787286640649_116）单行展示，超长省略并出 tooltip
      width: 200,
      render: renderCodeEllipsis,
    },
    {
      title: '触发类型',
      dataIndex: 'triggerType',
      width: 110,
      render: (v: WorkflowTriggerType) => WORKFLOW_TRIGGER_TYPE_LABELS[v] ?? v,
    },
    { title: '尝试次数', dataIndex: 'attempt', width: 90, align: 'right' },
    {
      title: '响应码',
      dataIndex: 'responseStatus',
      width: 90,
      render: (v: number | null) => v ?? EMPTY_PLACEHOLDER,
    },
    {
      title: '耗时',
      align: 'right',
      dataIndex: 'durationMs',
      width: 90,
      ...sortColumn('durationMs'),
      render: (v: number | null) => (v == null ? EMPTY_PLACEHOLDER : `${v} ms`),
    },
    {
      title: '错误',
      dataIndex: 'errorMessage',
      ellipsis: { showTitle: true },
      render: (v: string | null) =>
        v ? (
          <Typography.Text type="danger" ellipsis={{ rows: 1, showTooltip: true }}>
            {v}
          </Typography.Text>
        ) : (
          EMPTY_PLACEHOLDER
        ),
    },
    { ...createdAtColumn, ...sortColumn('createdAt') },
    // 固定列必须连续贴在两端：状态若夹在中间，会被抽到右侧固定层，原位留下空洞，表头表体错位
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      fixed: 'right',
      render: (v: WorkflowTriggerExecutionStatus) => {
        return (
          <Tag color={STATUS_COLORS[v] ?? 'grey'} size="small">
            {WORKFLOW_TRIGGER_EXECUTION_STATUS_LABELS[v] ?? v}
          </Tag>
        );
      },
    },
    createOperationColumn<WorkflowTriggerExecution>({
      width: 100,
      desktopInlineKeys: ['detail'],
      actions: (record) => [{ key: 'detail', label: '详情', onClick: () => openDetail(record) }],
    }),
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="节点 key" {...bind('nodeKey')} width={180} />}
        filters={
          <>
            <StatusSelect items={WORKFLOW_TRIGGER_EXECUTION_STATUS_OPTIONS} {...bind('status')} />
            <InputNumber
              {...bind('instanceId', (v) => (typeof v === 'number' ? v : undefined))}
              placeholder="实例 ID"
              min={1}
              style={{ width: 140 }}
            />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        filterTitle="执行记录筛选"
      />

      <ConfigurableTable<WorkflowTriggerExecution>
        columns={columns}
        onChange={(change) => changeSort(change, resetPage)}
        {...tableProps}
      />

      <SideSheet
        title={`执行记录详情 #${detail?.id ?? ''}`}
        visible={detailId !== null}
        onCancel={() => setDetailId(null)}
        width={720}
      >
        {detail && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <Row label="实例">
              {detail.instanceTitle ? `#${detail.instanceId} · ${detail.instanceTitle}` : `#${detail.instanceId}`}
            </Row>
            <Row label="任务 ID">{detail.taskId ?? EMPTY_PLACEHOLDER}</Row>
            <Row label="节点">
              {detail.nodeName}（{detail.nodeKey}）
            </Row>
            <Row label="触发类型">{WORKFLOW_TRIGGER_TYPE_LABELS[detail.triggerType] ?? detail.triggerType}</Row>
            <Row label="状态">
              <Tag color={STATUS_COLORS[detail.status] ?? 'grey'} size="small">
                {WORKFLOW_TRIGGER_EXECUTION_STATUS_LABELS[detail.status] ?? detail.status}
              </Tag>
            </Row>
            <Row label="尝试次数">{detail.attempt}</Row>
            <Row label="请求 URL">{detail.requestUrl ?? EMPTY_PLACEHOLDER}</Row>
            <Row label="请求方法">{detail.requestMethod ?? EMPTY_PLACEHOLDER}</Row>
            <Row label="响应码">{detail.responseStatus ?? EMPTY_PLACEHOLDER}</Row>
            <Row label="耗时">{detail.durationMs == null ? EMPTY_PLACEHOLDER : `${detail.durationMs} ms`}</Row>
            <Row label="创建时间">
              <DateTimeText value={detail.createdAt} mode="absolute" />
            </Row>
            <CodeBlock label="请求体" content={detail.requestBody} />
            <CodeBlock label="响应体" content={detail.responseBody} />
            {detail.errorMessage && (
              <div>
                <Typography.Text type="tertiary" size="small">
                  错误信息
                </Typography.Text>
                <TextBlock style={{ marginTop: 4, color: 'var(--semi-color-danger)' }}>{detail.errorMessage}</TextBlock>
              </div>
            )}
          </div>
        )}
      </SideSheet>

      <WorkflowInstanceDetailSheet
        instanceId={detailInstanceId}
        visible={detailInstanceId != null}
        onClose={() => setDetailInstanceId(null)}
      />
    </div>
  );
}

function Row({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <div style={{ display: 'flex', gap: 12 }}>
      <Typography.Text type="tertiary" size="small" style={{ width: 80, flexShrink: 0 }}>
        {label}
      </Typography.Text>
      <Typography.Text>{children}</Typography.Text>
    </div>
  );
}

function CodeBlock({ label, content }: Readonly<{ label: string; content: string | null }>) {
  if (!content) return null;
  let pretty = content;
  try {
    pretty = JSON.stringify(JSON.parse(content), null, 2);
  } catch {
    /* keep raw */
  }
  return (
    <div>
      <Typography.Text type="tertiary" size="small">
        {label}
      </Typography.Text>
      <JsonBlock value={pretty} maxHeight={320} style={{ marginTop: 4 }} />
    </div>
  );
}
