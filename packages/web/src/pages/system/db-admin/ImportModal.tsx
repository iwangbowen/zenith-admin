import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import {
  Banner,
  Button,
  Radio,
  RadioGroup,
  Select,
  Space,
  Spin,
  Table,
  Tabs,
  TabPane,
  Toast,
  Typography,
  Upload,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { ShieldCheck, Upload as UploadIcon } from 'lucide-react';
import {
  DB_ADMIN_IMPORT_CSV_MODE_LABELS,
  DB_ADMIN_IMPORT_CSV_MODES,
  dbAdminContract,
  type DbAdminImportCsvMode,
} from '@zenith/shared/ops';
import { FileTypeIcon } from '@/components/FileTypeIcon';
import { getFileIcon } from '@/utils/fileIcons';
import { AppModal } from '@/components/AppModal';
import { useDbAdminImportRows } from '@/hooks/queries/db-admin';
import { useApiMutation } from '@/lib/contract-query';
import {
  buildImportRows,
  canSubmitImportPreview,
  importPreviewText,
  isDuplicateImportError,
  parseCsv,
  parseJsonRows,
  planImportExecution,
  SKIP_IMPORT_COLUMN,
  summarizeImportPreview,
  SYNC_IMPORT_MAX_ROWS,
  type ImportDuplicateMode,
  type ImportPreviewError,
  type ImportPreviewResult,
} from './csv-parse';

// Univer 体积大，仅在切到「从 Excel 粘贴」页签时按需加载
const SpreadsheetPasteTab = lazy(() =>
  import('./SpreadsheetPasteTab').then((m) => ({ default: m.SpreadsheetPasteTab })),
);

const { Text } = Typography;

interface ColumnInfo {
  name: string;
  dataType: string;
  isNullable: boolean;
  isPrimaryKey: boolean;
  identity?: 'always' | 'by_default' | null;
  generated?: boolean;
}

interface Props {
  open: boolean;
  schema: string;
  table: string;
  columns: ColumnInfo[];
  onClose: () => void;
  onSuccess: () => void;
}

type PreviewErrorRow = ImportPreviewError & { __key: number };

export function ImportModal(props: Readonly<Props>) {
  const { open, schema, table, columns, onClose, onSuccess } = props;
  const [sourceTab, setSourceTab] = useState<string>('file');
  const [fileName, setFileName] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<Array<Record<string, unknown>>>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [parseError, setParseError] = useState<string | null>(null);
  const [csvMode, setCsvMode] = useState<DbAdminImportCsvMode>('standard');
  const loadedCsvRef = useRef<{ label: string; text: string } | null>(null);
  const [duplicateMode, setDuplicateMode] = useState<ImportDuplicateMode>('error');
  const [preview, setPreview] = useState<ImportPreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const previewVersionRef = useRef(0);
  const resetRef = useRef<(() => void) | null>(null);
  const importRowsMutation = useDbAdminImportRows();
  const previewMutation = useApiMutation(dbAdminContract.previewImportRows, {
    requestOptions: { silent: true },
  });
  const submitImportMutation = useApiMutation(dbAdminContract.submitImportRows, {
    requestOptions: { silent: true },
  });

  const invalidatePreview = () => {
    previewVersionRef.current += 1;
    setPreview(null);
    setPreviewError(null);
    setPreviewing(false);
  };

  const reset = () => {
    invalidatePreview();
    loadedCsvRef.current = null;
    setFileName('');
    setHeaders([]);
    setRawRows([]);
    setMapping({});
    setParseError(null);
    setDuplicateMode('error');
    resetRef.current?.();
  };

  const mappedCount = useMemo(
    () => Object.values(mapping).filter((value) => value !== SKIP_IMPORT_COLUMN).length,
    [mapping],
  );

  const importableColumns = useMemo(
    () => columns.filter((column) => !column.generated && column.identity !== 'always'),
    [columns],
  );

  const mappedRows = useMemo(() => buildImportRows(rawRows, mapping, columns), [rawRows, mapping, columns]);

  const previewSummary = useMemo(() => summarizeImportPreview(preview), [preview]);
  const canSubmit = useMemo(
    () => canSubmitImportPreview(preview, mappedRows.length, duplicateMode),
    [preview, mappedRows.length, duplicateMode],
  );
  const skipReady = preview !== null && duplicateMode === 'skip' && canSubmit && !previewSummary.strictPassed;

  const executionMode = planImportExecution(mappedRows.length, duplicateMode);
  const importing = importRowsMutation.isPending || submitImportMutation.isPending;
  const busy = previewing || importing;
  const hasData = rawRows.length > 0;

  /** 数据就绪（文件解析 / 表格粘贴共用）：自动按同名映射列，并让旧预检失效 */
  const acceptData = (label: string, hdrs: string[], rows: Array<Record<string, unknown>>) => {
    invalidatePreview();
    setHeaders(hdrs);
    setRawRows(rows);
    setFileName(label);
    setParseError(null);
    setDuplicateMode('error');
    const colNames = new Set(importableColumns.map((column) => column.name));
    const auto: Record<string, string> = {};
    for (const header of hdrs) auto[header] = colNames.has(header) ? header : SKIP_IMPORT_COLUMN;
    setMapping(auto);
  };

  const parseLoadedFile = (label: string, text: string, isJson: boolean, mode: DbAdminImportCsvMode) => {
    try {
      const parsed = isJson ? parseJsonRows(text) : parseCsv(text, mode);
      if (parsed.rows.length === 0) {
        reset();
        setParseError('文件中没有可导入的数据行');
        return;
      }
      acceptData(label, parsed.headers, parsed.rows);
    } catch (e) {
      reset();
      setParseError(e instanceof Error ? e.message : '解析失败');
    }
  };

  const handleFile = (file: File) => {
    reset();
    const version = previewVersionRef.current;
    const reader = new FileReader();
    reader.onload = () => {
      if (previewVersionRef.current !== version) return;
      const text = String(reader.result ?? '');
      const isJson = file.name.toLowerCase().endsWith('.json');
      loadedCsvRef.current = isJson ? null : { label: file.name, text };
      parseLoadedFile(file.name, text, isJson, csvMode);
    };
    reader.onerror = () => {
      if (previewVersionRef.current === version) setParseError('无法读取文件，请重新选择');
    };
    reader.readAsText(file);
  };

  const handleCsvModeChange = (nextMode: DbAdminImportCsvMode) => {
    if (nextMode === csvMode) return;
    setCsvMode(nextMode);
    invalidatePreview();
    const loaded = loadedCsvRef.current;
    if (loaded) parseLoadedFile(loaded.label, loaded.text, false, nextMode);
  };

  const handlePreview = async () => {
    if (mappedCount === 0) {
      Toast.warning('请至少映射一列');
      return;
    }
    if (mappedRows.length === 0) {
      Toast.warning('没有可预检的数据行');
      return;
    }
    const version = previewVersionRef.current + 1;
    previewVersionRef.current = version;
    setPreviewing(true);
    setPreview(null);
    setPreviewError(null);
    try {
      const result = await previewMutation.mutateAsync({
        params: { schema, name: table },
        body: { rows: mappedRows },
      });
      if (previewVersionRef.current !== version) return;
      setPreview(result);
    } catch (err) {
      if (previewVersionRef.current !== version) return;
      setPreviewError(err instanceof Error ? err.message : '预检失败');
    } finally {
      if (previewVersionRef.current === version) setPreviewing(false);
    }
  };

  const handleImport = async () => {
    if (busy) return;
    if (mappedCount === 0) {
      Toast.warning('请至少映射一列');
      return;
    }
    if (!canSubmit) {
      Toast.warning('请先预检当前映射数据，并修正错误或切换匹配的重复策略后再导入');
      return;
    }
    const rows = mappedRows;
    try {
      if (executionMode === 'sync') {
        const res = await importRowsMutation.mutateAsync({
          params: { schema, name: table },
          body: { rows },
        });
        Toast.success(`成功导入 ${res.inserted} 行`);
        reset();
        onSuccess();
        return;
      }
      const res = await submitImportMutation.mutateAsync({
        params: { schema, name: table },
        body: { rows, duplicateMode },
      });
      Toast.success(
        duplicateMode === 'skip'
          ? `已提交异步导入任务 #${res.taskId}（跳过重复行），请在任务中心查看最终结果`
          : `已提交异步导入任务 #${res.taskId}，请在任务中心查看最终结果`,
      );
      reset();
      onSuccess();
    } catch (err) {
      Toast.error(err instanceof Error ? err.message : '导入失败');
    }
  };

  const previewColumns: ColumnProps<Record<string, unknown>>[] = headers.map((header) => ({
    title: (
      <Space vertical spacing={2} align="start">
        <Text size="small" type="tertiary">
          {header}
        </Text>
        <Select
          size="small"
          value={mapping[header] ?? SKIP_IMPORT_COLUMN}
          disabled={importing}
          onChange={(value) => {
            invalidatePreview();
            setMapping((current) => ({ ...current, [header]: value as string }));
          }}
          style={{ width: 130 }}
          optionList={[
            { label: '— 不导入 —', value: SKIP_IMPORT_COLUMN },
            ...importableColumns.map((column) => ({
              label: `${column.name}${column.isPrimaryKey ? ' (PK)' : ''}`,
              value: column.name,
            })),
          ]}
        />
      </Space>
    ),
    dataIndex: header,
    width: 150,
    render: (value: unknown) => {
      if (value === undefined) return <Text type="quaternary">（省略）</Text>;
      if (value === null) return <Text type="quaternary">NULL</Text>;
      if (value === '') return <Text type="tertiary">（空串）</Text>;
      return (
        <Text ellipsis={{ showTooltip: true }} style={{ maxWidth: 130 }}>
          {importPreviewText(value)}
        </Text>
      );
    },
  }));

  const errorRows = useMemo<PreviewErrorRow[]>(
    () => (preview?.errors ?? []).map((item, index) => ({ ...item, __key: index })),
    [preview],
  );

  const errorColumns: ColumnProps<PreviewErrorRow>[] = [
    {
      title: '行号',
      dataIndex: 'row',
      width: 90,
      render: (value: number) => `第 ${value} 行`,
    },
    {
      title: '列',
      dataIndex: 'column',
      width: 150,
      render: (value: string | null) => value ?? '整行',
    },
    {
      title: '错误',
      dataIndex: 'message',
      render: (value: string, record: PreviewErrorRow) => (
        <Text type={isDuplicateImportError(record) ? 'warning' : 'danger'}>{value}</Text>
      ),
    },
  ];

  const previewFailedCount = preview ? Math.max(0, preview.total - preview.valid) : 0;
  const previewFailureText = preview
    ? [
        `预检未通过：共 ${preview.total} 行，通过 ${preview.valid} 行，失败 ${previewFailedCount} 行。`,
        preview.truncated ? '错误条目较多，仅展示部分错误，请缩小数据范围后重新预检。' : '',
        previewSummary.duplicateRowCount > 0 && duplicateMode === 'error'
          ? `其中 ${previewSummary.duplicateRowCount} 行是重复键冲突：可改用「跳过重复行」策略走异步任务，或修正重复数据后再同步导入。`
          : '',
        previewSummary.blockingRowCount > 0
          ? `存在 ${previewSummary.blockingRowCount} 行非重复错误，需修正后才能提交。`
          : '',
        previewSummary.truncated && duplicateMode === 'skip'
          ? '错误明细已截断，无法确认剩余错误是否仅为重复键，暂不能按跳过策略提交。'
          : '',
        '失败数据不能直接提交。',
      ]
        .filter(Boolean)
        .join('')
    : '';

  const executionBanner = !hasData ? null : executionMode === 'sync' ? (
    <Banner
      type="info"
      fullMode={false}
      closeIcon={null}
      style={{ width: '100%' }}
      description={
        <span>
          当前路径：<Text strong>同步原子导入</Text>（{mappedRows.length} 行 · 重复策略：遇重复报错）。
          全部行在同一事务中写入，任一行失败或唯一键冲突都会整体回滚，不会部分写入；
          验收以接口返回实际写入行数、且表格刷新后数据可见为准。
        </span>
      }
    />
  ) : (
    <Banner
      type="warning"
      fullMode={false}
      closeIcon={null}
      style={{ width: '100%' }}
      description={
        <span>
          当前路径：<Text strong>异步任务导入</Text>（{mappedRows.length} 行 · 重复策略：
          {duplicateMode === 'skip'
            ? '跳过重复行'
            : `遇重复报错${mappedRows.length > SYNC_IMPORT_MAX_ROWS ? `，超过同步上限 ${SYNC_IMPORT_MAX_ROWS} 行` : ''}`}
          ）。
          {duplicateMode === 'skip'
            ? '与现有数据重复的行会被跳过，其余行继续写入；'
            : '任一错误或重复键 / 唯一约束冲突都会导致整批回滚，不会部分写入；'}
          验收以返回的任务编号在任务中心查看最终成功 / 失败 / 跳过明细为准，关闭弹窗不代表数据已写入。
        </span>
      }
    />
  );

  return (
    <AppModal
      title={`导入数据 · ${schema}.${table}`}
      visible={open}
      onCancel={() => {
        if (importing) return;
        reset();
        onClose();
      }}
      onOk={() => void handleImport()}
      okText={
        !hasData
          ? '导入'
          : executionMode === 'sync'
            ? `同步导入 ${mappedRows.length} 行`
            : `提交异步任务（${mappedRows.length} 行）`
      }
      cancelText="取消"
      cancelButtonProps={{ disabled: importing }}
      okButtonProps={{
        loading: importing,
        disabled: busy || mappedCount === 0 || mappedRows.length === 0 || !canSubmit,
      }}
      width={860}
    >
      <Space vertical align="start" style={{ width: '100%' }} spacing={12}>
        <Tabs
          collapsible="auto"
          type="line"
          size="small"
          activeKey={sourceTab}
          onChange={(key) => {
            if (importing) return;
            setSourceTab(key);
            reset();
          }}
          style={{ width: '100%' }}
        >
          <TabPane tab="文件上传 (CSV / JSON)" itemKey="file">
            <Space vertical align="start" spacing={4} style={{ width: '100%', marginTop: 8 }}>
              <Text strong>CSV 导入模式</Text>
              <RadioGroup
                type="button"
                buttonSize="small"
                value={csvMode}
                disabled={importing}
                onChange={(event) => handleCsvModeChange(event.target.value as DbAdminImportCsvMode)}
              >
                {DB_ADMIN_IMPORT_CSV_MODES.map((mode) => (
                  <Radio key={mode} value={mode}>
                    {DB_ADMIN_IMPORT_CSV_MODE_LABELS[mode]}
                  </Radio>
                ))}
              </RadioGroup>
              <Text type="tertiary" size="small">
                {csvMode === 'reimport'
                  ? '可回导模式：未加引号的空字段为 NULL，带引号的空串 "" 为空字符串；保留原始字符串、精确负小数、文本 NULL，短行缺失列按省略处理。'
                  : '普通模式：空字段按空字符串处理，不区分 NULL；用于 Excel 或其他工具导出的普通 CSV。本工具导出的可回导 CSV 请切换为「可回导 CSV」。'}
              </Text>
            </Space>
            <Upload
              accept=".csv,.json"
              limit={1}
              draggable
              action=""
              uploadTrigger="custom"
              onChange={({ fileList }) => {
                const selected = fileList.at(-1)?.fileInstance;
                if (selected) handleFile(selected);
              }}
              onRemove={() => reset()}
              style={{ width: '100%', marginTop: 8 }}
            >
              <div
                style={{
                  padding: '20px 16px',
                  textAlign: 'center',
                  border: '1px dashed var(--semi-color-border)',
                  borderRadius: 'var(--semi-border-radius-medium)',
                  width: '100%',
                }}
              >
                <UploadIcon size={24} style={{ color: 'var(--semi-color-text-2)' }} />
                <div style={{ marginTop: 6 }}>
                  <Text>点击或拖拽上传 CSV / JSON 文件</Text>
                </div>
                <Text type="tertiary" size="small">
                  CSV 首行须为列名（模式语义见上方，短行缺失列省略，数字精度不经过 JS Number）；JSON
                  须为对象数组，数字与嵌套 JSON 无损解析
                </Text>
              </div>
            </Upload>
          </TabPane>
          <TabPane tab="从 Excel 粘贴" itemKey="paste">
            <div style={{ marginTop: 8 }}>
              {sourceTab === 'paste' && (
                <Suspense
                  fallback={
                    <div style={{ padding: 48, textAlign: 'center' }}>
                      <Spin />
                    </div>
                  }
                >
                  <SpreadsheetPasteTab
                    onData={(hdrs, rows) => acceptData(`表格粘贴（${rows.length} 行）`, hdrs, rows)}
                  />
                </Suspense>
              )}
            </div>
          </TabPane>
        </Tabs>

        {parseError && (
          <Banner type="danger" fullMode={false} closeIcon={null} description={parseError} style={{ width: '100%' }} />
        )}

        {fileName && rawRows.length > 0 && (
          <>
            <Space>
              <FileTypeIcon icon={getFileIcon(fileName)} size={14} />
              <Text strong>{fileName}</Text>
              <Text type="tertiary" size="small">
                {rawRows.length} 行 · 已映射 {mappedCount} / {headers.length} 列
              </Text>
            </Space>

            <Space vertical align="start" spacing={4}>
              <Text strong>重复数据处理</Text>
              <RadioGroup
                type="button"
                buttonSize="small"
                value={duplicateMode}
                disabled={importing}
                onChange={(event) => setDuplicateMode(event.target.value as ImportDuplicateMode)}
              >
                <Radio value="error">遇重复报错</Radio>
                <Radio value="skip">跳过重复行</Radio>
              </RadioGroup>
              <Text type="tertiary" size="small">
                {duplicateMode === 'skip'
                  ? '跳过已存在的重复行，其余行继续导入；该策略始终走异步任务，可在任务中心查看跳过明细。若预检仅有重复键错误，可直接提交异步任务。'
                  : `遇到主键 / 唯一键冲突时按失败处理；${mappedRows.length <= SYNC_IMPORT_MAX_ROWS ? '当前小批量会走同步原子导入，任一行失败整批回滚。' : `超过同步上限 ${SYNC_IMPORT_MAX_ROWS} 行，将走异步任务，任一错误仍整批回滚。`}`}
              </Text>
            </Space>

            {executionBanner}

            <div style={{ width: '100%' }}>
              <Space align="center" spacing={8} wrap>
                <Button
                  size="small"
                  icon={<ShieldCheck size={14} />}
                  loading={previewing}
                  disabled={busy || mappedCount === 0 || mappedRows.length === 0}
                  onClick={() => void handlePreview()}
                >
                  预检数据（{mappedRows.length} 行）
                </Button>
                {!preview && !previewing && !previewError && (
                  <Text type="tertiary" size="small">
                    导入前必须预检当前映射数据；修改文件或列映射后预检结果会失效，需重新预检。
                  </Text>
                )}
                {preview && canSubmit && (
                  <Text type={previewSummary.strictPassed ? 'success' : 'warning'} size="small">
                    {previewSummary.strictPassed
                      ? '预检通过，可提交导入'
                      : `预检通过：${previewSummary.duplicateRowCount} 行重复将按策略跳过，可提交异步任务`}
                  </Text>
                )}
                {preview && !canSubmit && (
                  <Text type="danger" size="small">
                    预检未通过，修正前无法提交
                  </Text>
                )}
              </Space>
            </div>

            {previewError && (
              <Banner
                type="danger"
                fullMode={false}
                closeIcon={null}
                style={{ width: '100%' }}
                description={`预检失败：${previewError}`}
              />
            )}

            {preview &&
              (previewSummary.strictPassed ? (
                <Banner
                  type="success"
                  fullMode={false}
                  closeIcon={null}
                  style={{ width: '100%' }}
                  description={`预检通过：共 ${preview.total} 行，全部可导入。`}
                />
              ) : skipReady ? (
                <Banner
                  type="warning"
                  fullMode={false}
                  closeIcon={null}
                  style={{ width: '100%' }}
                  description={`预检完成：共 ${preview.total} 行，其中 ${previewSummary.duplicateRowCount} 行与已有数据或批内记录重复。按当前「跳过重复行」策略，这些行将在异步任务中被跳过，其余行可提交异步任务；跳过 / 失败明细以任务中心为准。`}
                />
              ) : (
                <Banner
                  type="danger"
                  fullMode={false}
                  closeIcon={null}
                  style={{ width: '100%' }}
                  description={previewFailureText}
                />
              ))}
            {preview && errorRows.length > 0 && (
              <div style={{ width: '100%', maxHeight: 220, overflow: 'auto' }}>
                <Table
                  columns={errorColumns}
                  dataSource={errorRows}
                  rowKey="__key"
                  size="small"
                  pagination={false}
                  bordered
                />
              </div>
            )}

            <div style={{ width: '100%', overflow: 'auto' }}>
              <Table
                columns={previewColumns}
                dataSource={rawRows.slice(0, 8).map((row, index) => ({ ...row, __k: index }))}
                rowKey="__k"
                size="small"
                pagination={false}
                bordered
                scroll={{ x: 'max-content' }}
              />
            </div>
            {rawRows.length > 8 && (
              <Text type="tertiary" size="small">
                仅预览前 8 行
              </Text>
            )}
          </>
        )}
      </Space>
    </AppModal>
  );
}

ImportModal.displayName = 'ImportModal';
