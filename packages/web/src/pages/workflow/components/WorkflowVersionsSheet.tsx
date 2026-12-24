/**
 * 历史版本抽屉：分页版本列表 + 两版本对比 / 对比草稿 + 恢复为草稿。
 * 版本列表走后端分页（版本数随发布次数线性增长，不再全量拉取）。
 */
import { useEffect, useState } from 'react';
import { Modal, Tag, Toast, Button } from '@douyinfe/semi-ui';
import PageLoading from '@/components/PageLoading';
import { GitCompare, ArrowLeft } from 'lucide-react';
import WorkflowSideSheet from '@/components/workflow/WorkflowSideSheet';
import { ConfigurableTable } from '@/components/ConfigurableTable';
import { listTableProps } from '@/components/list-page';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import type { WorkflowDefinition, WorkflowDefinitionVersion, WorkflowVersionDiff } from '@zenith/shared/workflow';
import WorkflowVersionDiffView from './WorkflowVersionDiffView';
import {
  useRestoreWorkflowDefinitionVersion,
  useWorkflowDefinitionDiff,
  useWorkflowDefinitionVersions,
} from '@/hooks/queries/workflow-definitions';
import { usePagination } from '@/hooks/usePagination';
import { EMPTY_PLACEHOLDER, dateTimeColumn } from '@/utils/table-columns';

interface Props {
  visible: boolean;
  definitionId: number;
  currentVersion?: number;
  currentStatus?: string;
  onCancel: () => void;
  onRestored?: (def: WorkflowDefinition) => void;
}

export default function WorkflowVersionsSheet({
  visible,
  definitionId,
  currentVersion,
  currentStatus,
  onCancel,
  onRestored,
}: Readonly<Props>) {
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [diff, setDiff] = useState<WorkflowVersionDiff | null>(null);
  const [diffParams, setDiffParams] = useState<{ left: number; right: number } | null>(null);
  const { page, pageSize, resetPage, buildPagination } = usePagination();
  const versionsQuery = useWorkflowDefinitionVersions(definitionId, { page, pageSize }, visible);
  const diffQuery = useWorkflowDefinitionDiff(
    { definitionId, left: diffParams?.left ?? 0, right: diffParams?.right ?? 0 },
    visible && !!diffParams,
  );
  const restoreMutation = useRestoreWorkflowDefinitionVersion();
  const diffLoading = diffQuery.isFetching;

  useEffect(() => {
    if (!visible) return;
    setDiff(null);
    setDiffParams(null);
    setSelectedIds([]);
    resetPage();
  }, [visible, definitionId, resetPage]);

  useEffect(() => {
    if (diffQuery.data) setDiff(diffQuery.data);
  }, [diffQuery.data]);

  const loadDiff = (left: number, right: number) => setDiffParams({ left, right });

  const handleRestore = (ver: WorkflowDefinitionVersion) => {
    Modal.confirm({
      title: `确认恢复到 v${ver.version}？`,
      content: '当前未保存的修改将被覆盖，流程将转为草稿状态，需要重新发布。',
      onOk: async () => {
        const res = await restoreMutation.mutateAsync({ params: { id: definitionId, versionId: ver.id } });
        Toast.success('已恢复为草稿');
        onCancel();
        onRestored?.(res);
      },
    });
  };

  const compareSelected = () => {
    if (selectedIds.length !== 2) {
      Toast.warning('请选择两个版本进行对比');
      return;
    }
    // 旧版本在左、新版本在右（版本行 id 越大越新）
    const [a, b] = selectedIds;
    void loadDiff(Math.min(a, b), Math.max(a, b));
  };

  const columns: ColumnProps<WorkflowDefinitionVersion>[] = [
    { title: '版本号', dataIndex: 'version', width: 90, render: (v: number) => <Tag color="blue">v{v}</Tag> },
    { title: '名称', dataIndex: 'name' },
    { title: '发布人', dataIndex: 'publishedByName', width: 120, render: (v?: string) => v || EMPTY_PLACEHOLDER },
    dateTimeColumn('发布时间', 'publishedAt'),
    createOperationColumn<WorkflowDefinitionVersion>({
      width: 180,
      desktopInlineKeys: ['diff', 'restore'],
      actions: (record) => [
        {
          key: 'diff',
          label: '对比草稿',
          onClick: () => void loadDiff(record.id, 0),
        },
        {
          key: 'restore',
          label: '恢复',
          disabled: record.version === currentVersion && currentStatus === 'published',
          disabledReason: '当前已发布版本无需恢复',
          onClick: () => handleRestore(record),
        },
      ],
    }),
  ];

  return (
    <WorkflowSideSheet title="历史版本" visible={visible} onCancel={onCancel} width={860}>
      {diff ? (
        <div>
          <Button
            size="small"
            theme="borderless"
            icon={<ArrowLeft size={14} />}
            onClick={() => setDiff(null)}
            style={{ marginBottom: 8 }}
          >
            返回版本列表
          </Button>
          <WorkflowVersionDiffView diff={diff} />
        </div>
      ) : diffLoading ? (
        <PageLoading inline />
      ) : (
        <>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
            <Button
              size="small"
              icon={<GitCompare size={14} />}
              disabled={selectedIds.length !== 2}
              onClick={compareSelected}
            >
              对比所选两个版本
            </Button>
          </div>
          <ConfigurableTable
            columnSettingsKey="workflow-definition-versions"
            columns={columns}
            {...listTableProps(versionsQuery, {
              pagination: buildPagination,
              rowSelection: {
                selectedRowKeys: selectedIds,
                onChange: (keys) => {
                  const ids = (keys ?? []).map(Number);
                  if (ids.length > 2) {
                    Toast.warning('最多选择两个版本对比');
                    setSelectedIds(ids.slice(-2));
                  } else {
                    setSelectedIds(ids);
                  }
                },
              },
            })}
          />
        </>
      )}
    </WorkflowSideSheet>
  );
}
