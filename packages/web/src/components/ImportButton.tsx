/**
 * 通用导入按钮（与 ExportButton 对偶）。
 *
 * 交互：下载模板 / 选择 xlsx → 上传文件中心 → 提交导入任务 → 进度弹窗
 * （轮询任务 + 行级成败明细），全程不离开当前页面。
 * 完成后触发 onFinished（调用方失效列表查询）。
 *
 * ImportProgressModal 为独立受控组件，导入中心页复用它展示任意导入任务详情。
 */
import { useEffect, useRef, useState } from 'react';
import { Banner, Button, Dropdown, Modal, Select, Table, Tag, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { ChevronDown, Upload } from 'lucide-react';
import { isAsyncTaskTerminal, type AsyncTaskItem, type ImportDuplicateMode } from '@zenith/shared/tasks';
import { ImportDuplicateModeField } from './ImportDuplicateModeField';
import AsyncTaskProgress from '@/components/AsyncTaskProgress';
import PageLoading from '@/components/PageLoading';
import { useAllAsyncTaskItems } from '@/hooks/queries/async-tasks';
import {
  downloadImportErrorFile,
  downloadImportTemplate,
  useConfirmImportJob,
  useImportEntities,
  useInspectImportJob,
  useImportTaskPolling,
} from '@/hooks/queries/import-jobs';
import { useImportUpload } from '@/hooks/useImportUpload';

const { Text } = Typography;

const ITEM_STATUS_META = {
  success: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  skipped: { label: '跳过', color: 'grey' },
} as const;

interface ImportProgressModalProps {
  /** 导入任务 ID，null 时不显示 */
  taskId: number | null;
  /** 弹窗标题前缀（实体名） */
  title: string;
  onClose: () => void;
  /** 任务到达终态时回调一次（成功与否都触发，调用方刷新列表） */
  onFinished?: () => void;
}

/** 导入任务进度弹窗：轮询任务 + 行级明细 + 错误行文件下载 */
export function ImportProgressModal({ taskId, title, onClose, onFinished }: Readonly<ImportProgressModalProps>) {
  const [activeTaskId, setActiveTaskId] = useState<number | null>(taskId);
  const finishedNotified = useRef(false);

  const confirmMutation = useConfirmImportJob();
  useEffect(() => setActiveTaskId(taskId), [taskId]);
  const taskQuery = useImportTaskPolling(activeTaskId);
  const task = taskQuery.data ?? null;
  const isTerminal = task ? isAsyncTaskTerminal(task.status) : false;
  const itemsQuery = useAllAsyncTaskItems(activeTaskId, activeTaskId !== null);
  const items = itemsQuery.data ?? [];

  // 行级明细跟随任务进度刷新（items 查询本身无轮询）
  const processedCount = task?.processedCount ?? 0;
  const refetchItems = itemsQuery.refetch;
  useEffect(() => {
    if (activeTaskId !== null) void refetchItems();
  }, [activeTaskId, processedCount, refetchItems]);

  // 换任务时重置终态通知标记
  useEffect(() => {
    finishedNotified.current = false;
  }, [activeTaskId]);

  // 终态回调（一次性）：调用方借此刷新业务列表
  useEffect(() => {
    if (isTerminal && !finishedNotified.current) {
      finishedNotified.current = true;
      onFinished?.();
    }
  }, [isTerminal, onFinished]);

  /** 错误行文件下载（handler 生成，含错误原因列，修正后可回导） */
  async function downloadErrorFile() {
    const result = task?.result as { errorFileId?: string | null; errorFileName?: string | null } | null;
    if (!result?.errorFileId) return;
    await downloadImportErrorFile(activeTaskId!, String(result.errorFileName ?? '导入错误行.xlsx'));
  }

  /**
   * Semi Table 虚拟滚动下，表头 table 宽度取 scroll.x，而行内容表格宽度取各列宽之和；
   * 两者必须相等才能对齐（弹窗 width=760，减去左右边框与 24px 内边距后内容区宽 710 = 110 + 250 + 90 + 260）。
   */
  const itemColumns: ColumnProps<AsyncTaskItem>[] = [
    {
      title: 'Excel 行',
      dataIndex: 'itemKey',
      width: 110,
      render: (v: string) => {
        const match = /^row-(\d+)$/.exec(v);
        return match ? `第 ${match[1]} 行` : v;
      },
    },
    {
      title: '内容',
      dataIndex: 'label',
      width: 250,
      render: (v: string | null) =>
        v ? (
          <Text ellipsis={{ showTooltip: true }} style={{ maxWidth: '100%' }}>
            {v}
          </Text>
        ) : (
          '—'
        ),
    },
    {
      title: '结果',
      dataIndex: 'status',
      width: 90,
      render: (v: AsyncTaskItem['status']) => {
        const meta = ITEM_STATUS_META[v as keyof typeof ITEM_STATUS_META] ?? { label: v, color: 'grey' as const };
        return (
          <Tag size="small" color={meta.color}>
            {meta.label}
          </Tag>
        );
      },
    },
    {
      title: '说明',
      dataIndex: 'message',
      width: 260,
      render: (v: string | null) =>
        v ? (
          <Text ellipsis={{ showTooltip: true }} style={{ maxWidth: '100%' }} size="small">
            {v}
          </Text>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <Modal
      title={`${title}导入`}
      visible={activeTaskId !== null}
      onCancel={onClose}
      footer={
        <Button type="primary" onClick={onClose}>
          {isTerminal ? '完成' : '后台运行'}
        </Button>
      }
      width={760}
      maskClosable={false}
    >
      {task &&
        (() => {
          const result = task.result as {
            errorFileId?: string | null;
            errorFileName?: string | null;
            failed?: number;
          } | null;
          const isDryRun = Boolean((task.payload as { dryRun?: boolean } | null)?.dryRun);
          const canConfirm = isDryRun && task.status === 'success' && Number(result?.failed ?? 0) === 0;
          return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 8 }}>
              {isDryRun && (
                <Text type="warning" size="small">
                  预检模式：仅校验数据，不写入任何记录。
                </Text>
              )}
              <AsyncTaskProgress task={task} fluid />
              {task.errorMessage && (
                <Text type="danger" size="small">
                  {task.errorMessage}
                </Text>
              )}
              {isTerminal && result?.errorFileId && (
                <Button theme="light" type="danger" onClick={() => void downloadErrorFile()}>
                  下载错误行文件（修正后可重新上传）
                </Button>
              )}
              {canConfirm && (
                <Button
                  type="primary"
                  loading={confirmMutation.isPending}
                  onClick={() =>
                    void confirmMutation
                      .mutateAsync({ params: { id: task.id } })
                      .then((next) => setActiveTaskId(next.id))
                  }
                >
                  确认正式导入
                </Button>
              )}
              <Table
                bordered
                columns={itemColumns}
                dataSource={items}
                loading={itemsQuery.isFetching && !itemsQuery.data}
                rowKey="id"
                size="small"
                empty="暂无行级明细"
                pagination={false}
                virtualized={{ itemSize: 37 }}
                scroll={{ x: 710, y: 360 }}
              />
              <Text type="tertiary" size="small">
                可关闭本窗口后台运行，稍后在「任务中心」查看进度与全部明细。
              </Text>
            </div>
          );
        })()}
    </Modal>
  );
}

interface ImportButtonProps {
  /** 导入实体标识（服务端 Definition 的 entity），如 'member.members' */
  entity: string;
  /** 实体名（按钮文案与模板文件名） */
  title: string;
  label?: string;
  /** 实体上下文参数（如 CMS 内容导入的 siteId/channelId），随任务提交 */
  context?: Record<string, unknown>;
  /** 提交前校验（如未选栏目时阻止），返回 false 取消 */
  beforeSubmit?: () => boolean;
  /** 导入任务终态后回调（成功与否都触发，调用方刷新列表） */
  onFinished?: () => void;
}

export function ImportButton({
  entity,
  title,
  label = '导入',
  context,
  beforeSubmit,
  onFinished,
}: Readonly<ImportButtonProps>) {
  const [taskId, setTaskId] = useState<number | null>(null);
  const [prepared, setPrepared] = useState<{
    fileId: string;
    dryRun: boolean;
    fileName: string;
    entity: string;
    context?: Record<string, unknown>;
  } | null>(null);
  const [mapping, setMapping] = useState<Record<string, string | null>>({});
  const [duplicateMode, setDuplicateMode] = useState<ImportDuplicateMode>('error');
  const entitiesQuery = useImportEntities();
  const inspectMutation = useInspectImportJob();
  const entityMeta = entitiesQuery.data?.find((item) => item.entity === entity);
  const { fileInput, pickFile, submitting, submitPrepared } = useImportUpload({
    resolveTarget: () => (beforeSubmit && !beforeSubmit() ? null : { entity, context }),
    onSubmitted: (task) => setTaskId(task.id),
    inspectBeforeSubmit: true,
    onPrepared: (value) => {
      inspectMutation.reset();
      setPrepared(value);
      void inspectMutation
        .mutateAsync({
          body: { entity: value.entity, fileId: value.fileId, ...(value.context ? { context: value.context } : {}) },
        })
        .then((result) => {
          setMapping(
            Object.fromEntries(
              Object.entries(result.suggestedMapping).flatMap(([key, header]) => (header ? [[key, header]] : [])),
            ),
          );
        })
        .catch(() => undefined);
    },
  });

  return (
    <>
      {fileInput}
      <Dropdown
        trigger="click"
        position="bottomLeft"
        clickToHide
        render={
          <Dropdown.Menu>
            <Dropdown.Item onClick={() => pickFile(false)}>上传文件导入</Dropdown.Item>
            <Dropdown.Item onClick={() => pickFile(true)}>预检文件（仅校验不落库）</Dropdown.Item>
            <Dropdown.Item onClick={() => void downloadImportTemplate(entity, title)}>下载导入模板</Dropdown.Item>
          </Dropdown.Menu>
        }
      >
        <Button icon={<Upload size={14} />} iconPosition="left" loading={submitting}>
          {label} <ChevronDown size={12} style={{ verticalAlign: 'middle' }} />
        </Button>
      </Dropdown>

      <Modal
        title={`${title}导入配置`}
        visible={prepared !== null}
        footer={null}
        width={620}
        closeOnEsc
        onCancel={() => {
          setPrepared(null);
          inspectMutation.reset();
        }}
      >
        {prepared && (
          <>
            <Banner
              type={inspectMutation.isError ? 'danger' : 'info'}
              closeIcon={null}
              description={
                inspectMutation.isPending
                  ? `正在读取「${prepared.fileName}」的表头和样例…`
                  : inspectMutation.isError
                    ? `读取失败：${inspectMutation.error instanceof Error ? inspectMutation.error.message : '接口暂不可用'}`
                    : inspectMutation.data
                      ? `已读取「${prepared.fileName}」，共 ${inspectMutation.data.rowCount} 行。`
                      : '等待读取文件…'
              }
            />
            {inspectMutation.isPending && <PageLoading inline />}
            {inspectMutation.isError && (
              <Button
                onClick={() =>
                  void inspectMutation
                    .mutateAsync({ body: { entity, fileId: prepared.fileId, ...(context ? { context } : {}) } })
                    .then((result) =>
                      setMapping(
                        Object.fromEntries(
                          Object.entries(result.suggestedMapping).flatMap(([key, header]) =>
                            header ? [[key, header]] : [],
                          ),
                        ),
                      ),
                    )
                }
              >
                重试读取
              </Button>
            )}
            {inspectMutation.data && entityMeta && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }}>
                {entityMeta.columns.map((column) => (
                  <div key={column.key} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Typography.Text strong style={{ width: 120 }}>
                      {column.header}
                      {column.required ? '*' : ''}
                    </Typography.Text>
                    <Select
                      value={mapping[column.key] || undefined}
                      placeholder="选择文件列"
                      style={{ flex: 1 }}
                      onChange={(value) =>
                        setMapping((old) => ({
                          ...old,
                          [column.key]: value == null || value === '' ? null : String(value),
                        }))
                      }
                    >
                      {inspectMutation.data.headers.map((header) => (
                        <Select.Option
                          key={header}
                          value={header}
                          disabled={Object.values(mapping).includes(header) && mapping[column.key] !== header}
                        >
                          {header}
                        </Select.Option>
                      ))}
                    </Select>
                  </div>
                ))}
                <ImportDuplicateModeField value={duplicateMode} onChange={setDuplicateMode} />
                <Button
                  type="primary"
                  loading={submitting}
                  disabled={
                    inspectMutation.isPending ||
                    inspectMutation.data.rowCount === 0 ||
                    entityMeta.columns.some((column) => column.required && !mapping[column.key])
                  }
                  onClick={() =>
                    void submitPrepared(prepared, { fieldMapping: mapping, duplicateMode })
                      .then(() => setPrepared(null))
                      .catch(() => undefined)
                  }
                >
                  {prepared.dryRun ? '提交预检' : '提交导入'}
                </Button>
              </div>
            )}
          </>
        )}
      </Modal>

      <ImportProgressModal taskId={taskId} title={title} onClose={() => setTaskId(null)} onFinished={onFinished} />
    </>
  );
}

export default ImportButton;
