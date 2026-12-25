/* oxlint-disable react/only-export-components -- 导出纯函数供 GridContextMenu 与单测复用（无缓存副作用） */
import { useState } from 'react';
import { Button, Dropdown, Radio, RadioGroup, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import { Download } from 'lucide-react';
import {
  DB_ADMIN_CSV_MODE_DESCRIPTIONS,
  DB_ADMIN_CSV_MODE_LABELS,
  DB_ADMIN_CSV_MODES,
  dbAdminContract,
  encodeDbAdminCsv,
  type DbAdminBrowseCriteria,
  type DbAdminCsvColumn,
  type DbAdminCsvMode,
} from '@zenith/shared/ops';
import { exportJobContract } from '@zenith/shared/tasks';
import type { DataGridColumn, SelectionSnapshot } from '@/components/data-grid';
import { previewColumnsOf } from '@/components/data-grid';
import { api, urlOf } from '@/lib/contract-query';
import { downloadBlob } from '@/utils/download';
import { request } from '@/utils/request';

const { Text } = Typography;

export interface TableExportMenuProps {
  schema: string;
  table: string;
  criteria: DbAdminBrowseCriteria;
  rows: Record<string, unknown>[];
  visibleColumns: DataGridColumn[];
  getSelection: () => SelectionSnapshot;
  getSelectionRows: () => Record<string, unknown>[];
  hasMore: boolean;
  hasDrafts: boolean;
  canExport: boolean;
}

type ServerExportKind = 'filtered' | 'table' | 'background' | 'background-table';

function csvColumnsOf(columns: ReadonlyArray<DataGridColumn>): DbAdminCsvColumn[] {
  return columns.map((column) => ({
    name: column.name,
    dataType: column.dataType ?? 'text',
  }));
}

/** 构造已加载全量行的合成选区快照（仅可见列） */
export function buildLoadedRowsSnapshot(rowCount: number, columnCount: number): SelectionSnapshot {
  const rows = Math.max(0, Math.floor(rowCount));
  const columns = Math.max(0, Math.floor(columnCount));
  const rowIndexes = Array.from({ length: rows }, (_, row) => row);
  const matrix = rowIndexes.map((row) => Array.from({ length: columns }, (_, col) => ({ row, col })));
  return {
    mode: rows > 0 && columns > 0 ? 'cells' : 'none',
    rowIndexes,
    matrix,
    cellCount: rows * columns,
  };
}

/** 裁剪选区到当前已加载行与可见列范围，避免把越界下标 / 草稿行带进客户端导出 */
export function sanitizeSelectionSnapshot(
  snapshot: SelectionSnapshot,
  rowCount: number,
  columnCount: number,
): SelectionSnapshot {
  const rowIndexes = snapshot.rowIndexes.filter((row) => row >= 0 && row < rowCount);
  const matrix = snapshot.matrix
    .map((line) => line.filter((pos) => pos.row >= 0 && pos.row < rowCount && pos.col >= 0 && pos.col < columnCount))
    .filter((line) => line.length > 0);
  const cellCount = matrix.reduce((total, line) => total + line.length, 0);
  return {
    mode: cellCount > 0 ? snapshot.mode : 'none',
    rowIndexes,
    matrix,
    cellCount,
  };
}

/** 已加载行（可见列）→ CSV 文本；无行或无可见列时返回空串 */
export function buildLoadedRowsCsv(
  rows: ReadonlyArray<Record<string, unknown>>,
  columns: ReadonlyArray<DataGridColumn>,
  mode: DbAdminCsvMode = 'excel',
): string {
  if (rows.length === 0 || columns.length === 0) return '';
  return encodeDbAdminCsv(csvColumnsOf(columns), rows, mode);
}

/** 选区 → CSV 文本；自动裁剪越界单元格（如未提交的新增草稿行）；无有效选区返回空串 */
export function buildSelectionCsv(
  snapshot: SelectionSnapshot,
  rows: ReadonlyArray<Record<string, unknown>>,
  columns: ReadonlyArray<DataGridColumn>,
  mode: DbAdminCsvMode = 'excel',
): string {
  const safe = sanitizeSelectionSnapshot(snapshot, rows.length, columns.length);
  if (safe.cellCount === 0) return '';
  const selectionColumns = (safe.matrix[0] ?? []).map((pos) => {
    const column = columns[pos.col]!;
    return { name: column.name, dataType: column.dataType ?? 'text' };
  });
  if (selectionColumns.length === 0) return '';
  const selectedRows = safe.matrix.map((line) => {
    const record: Record<string, unknown> = {};
    line.forEach((pos, index) => {
      const target = selectionColumns[index];
      const sourceColumn = columns[pos.col];
      if (!target || !sourceColumn) return;
      record[target.name] = rows[pos.row]?.[sourceColumn.name];
    });
    return record;
  });
  return encodeDbAdminCsv(selectionColumns, selectedRows, mode);
}

/** 已加载行中是否存在被截断的长字段预览（客户端导出无法还原完整值） */
export function loadedRowsHavePreviewColumns(
  rows: ReadonlyArray<Record<string, unknown>>,
  columns: ReadonlyArray<DataGridColumn>,
): boolean {
  const names = new Set(columns.map((column) => column.name));
  return rows.some((row) => previewColumnsOf(row as Record<string, unknown>).some((name) => names.has(name)));
}

/** 选区内是否存在被截断的长字段预览（客户端导出无法还原完整值） */
export function snapshotHasPreviewColumns(
  snapshot: SelectionSnapshot,
  rows: ReadonlyArray<Record<string, unknown>>,
  columns: ReadonlyArray<DataGridColumn>,
): boolean {
  return snapshot.matrix.some((line) =>
    line.some((pos) => {
      const column = columns[pos.col];
      const row = rows[pos.row];
      if (!column || !row) return false;
      return previewColumnsOf(row as Record<string, unknown>).includes(column.name);
    }),
  );
}

/** 选区中是否存在被截断的长字段预览（客户端导出无法还原完整值） */
export function selectionHasPreviewColumns(
  snapshot: SelectionSnapshot,
  rows: ReadonlyArray<Record<string, unknown>>,
  columns: ReadonlyArray<DataGridColumn>,
): boolean {
  return snapshotHasPreviewColumns(snapshot, rows, columns);
}

function downloadClientCsv(content: string, filename: string): void {
  const blob = new Blob(['\ufeff' + content], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, filename);
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function MenuOption(props: Readonly<{ title: string; description: string }>) {
  const { title, description } = props;
  return (
    <div style={{ whiteSpace: 'normal', maxWidth: 380, lineHeight: 1.4 }}>
      <div>{title}</div>
      <Text size="small" type="tertiary">
        {description}
      </Text>
    </div>
  );
}

/** 表数据导出面板：明确区分服务端全部筛选结果 / 整表 / 已加载行 / 选区与两种 CSV 模式，且不导出未提交草稿 */
export function TableExportMenu(props: Readonly<TableExportMenuProps>) {
  const {
    schema,
    table,
    criteria,
    rows,
    visibleColumns,
    getSelection,
    getSelectionRows,
    hasMore,
    hasDrafts,
    canExport,
  } = props;
  const [busy, setBusy] = useState<ServerExportKind | null>(null);
  const [csvMode, setCsvMode] = useState<DbAdminCsvMode>('excel');
  const [open, setOpen] = useState(false);
  const demo = import.meta.env.VITE_DEMO_MODE === 'true';
  const hasLoadedRows = rows.length > 0 && visibleColumns.length > 0;
  const draftNote = ' · 不含未提交草稿';
  const baseName = `${schema}_${table}`;
  const modeLabel = DB_ADMIN_CSV_MODE_LABELS[csvMode];
  const modeDescription = DB_ADMIN_CSV_MODE_DESCRIPTIONS[csvMode];

  const downloadServerCsv = (blob: Blob, kind: 'filtered' | 'table', mode: DbAdminCsvMode) => {
    downloadBlob(blob, `${baseName}_${kind}_${mode}_${Date.now()}.csv`);
    const label = DB_ADMIN_CSV_MODE_LABELS[mode];
    Toast.success(kind === 'filtered' ? `已导出当前筛选条件下的全部结果（${label}）` : `已导出整表（${label}）`);
  };

  const exportBrowseCsv = async (kind: 'filtered' | 'table', body: Record<string, unknown>) => {
    if (!canExport || busy) return;
    setOpen(false);
    setBusy(kind);
    const mode = csvMode;
    try {
      const url = urlOf(dbAdminContract.exportBrowseCsv, { params: { schema, name: table } });
      const blob = await request.getBlob(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!blob) return;
      downloadServerCsv(blob, kind, mode);
    } catch (reason) {
      Toast.error(`导出失败：${errorMessage(reason)}`);
    } finally {
      setBusy(null);
    }
  };

  const exportFiltered = () => exportBrowseCsv('filtered', { ...criteria, mode: csvMode });

  const exportWholeTable = () => exportBrowseCsv('table', { mode: csvMode });

  const exportInBackground = async (scope: 'filtered' | 'table') => {
    if (!canExport || busy) return;
    setOpen(false);
    setBusy(scope === 'table' ? 'background-table' : 'background');
    try {
      const result = await api(exportJobContract.create, {
        headers: {},
        body: {
          entity: 'ops.db-admin-table',
          format: 'xlsx',
          executionMode: 'async',
          query: { schema, name: table, criteria: scope === 'table' ? {} : criteria },
        },
      });
      Toast.success(`后台导出任务 #${result.job.id} 已提交（Excel），请在导出中心查看`);
    } finally {
      setBusy(null);
    }
  };

  const exportLoadedRows = () => {
    if (!hasLoadedRows) {
      Toast.warning('当前没有可导出的已加载行');
      return;
    }
    if (loadedRowsHavePreviewColumns(rows, visibleColumns)) {
      Toast.warning('已加载行含长字段预览，请使用「导出全部筛选结果」获取完整值');
      return;
    }
    const csv = buildLoadedRowsCsv(rows, visibleColumns, csvMode);
    if (!csv) {
      Toast.warning('当前没有可导出的已加载行');
      return;
    }
    setOpen(false);
    downloadClientCsv(csv, `${baseName}_loaded_${csvMode}_${Date.now()}.csv`);
    Toast.success(`已导出已加载行（${modeLabel}，${rows.length} 行）`);
  };

  const exportSelection = () => {
    if (!hasLoadedRows) {
      Toast.warning('当前没有可导出的选区');
      return;
    }
    const snapshot = getSelection();
    const selectedRows = getSelectionRows();
    if (selectionHasPreviewColumns(snapshot, selectedRows, visibleColumns)) {
      Toast.warning('选区含长字段预览，请使用「导出全部筛选结果」获取完整值');
      return;
    }
    const csv = buildSelectionCsv(snapshot, selectedRows, visibleColumns, csvMode);
    if (!csv) {
      Toast.warning('请先选择要导出的单元格或行');
      return;
    }
    setOpen(false);
    downloadClientCsv(csv, `${baseName}_selection_${csvMode}_${Date.now()}.csv`);
    Toast.success(`已导出选区（${modeLabel}）`);
  };

  if (!canExport) {
    return (
      <Tooltip content="无导出权限">
        <Button size="small" icon={<Download size={14} />} disabled>
          导出
        </Button>
      </Tooltip>
    );
  }

  const selectionBusy = busy !== null;
  return (
    <Dropdown
      trigger="click"
      position="bottomRight"
      visible={open}
      onVisibleChange={setOpen}
      render={
        <Dropdown.Menu>
          <div
            style={{ padding: '6px 12px 8px', maxWidth: 380, whiteSpace: 'normal' }}
            onClick={(event) => event.stopPropagation()}
          >
            <Text strong size="small">
              CSV 导出模式
            </Text>
            <RadioGroup
              type="button"
              buttonSize="small"
              value={csvMode}
              disabled={selectionBusy}
              onChange={(event) => setCsvMode(event.target.value as DbAdminCsvMode)}
              style={{ marginTop: 6 }}
            >
              {DB_ADMIN_CSV_MODES.map((mode) => (
                <Radio key={mode} value={mode}>
                  {DB_ADMIN_CSV_MODE_LABELS[mode]}
                </Radio>
              ))}
            </RadioGroup>
            <div style={{ marginTop: 6 }}>
              <Text size="small" type="tertiary">
                {modeDescription}
              </Text>
            </div>
          </div>
          <Dropdown.Divider />
          <Dropdown.Item
            disabled={selectionBusy}
            onClick={() => {
              void exportFiltered();
            }}
          >
            <MenuOption
              title={`导出全部筛选结果（${modeLabel}）`}
              description={`服务端流式导出 · 当前筛选 / 排序 / 搜索 / WHERE 全部匹配行 · 不受分页与已加载行数限制 · ${modeDescription}${draftNote}`}
            />
          </Dropdown.Item>
          <Dropdown.Item
            disabled={selectionBusy}
            onClick={() => {
              void exportWholeTable();
            }}
          >
            <MenuOption
              title={`导出整表（${modeLabel}）`}
              description={`服务端流式导出 · 与全部筛选共用 POST 路由，无条件即整表 · 忽略当前筛选与分页 · ${modeDescription}${draftNote}`}
            />
          </Dropdown.Item>
          <Dropdown.Divider />
          {!demo && (
            <>
              <Dropdown.Item
                disabled={selectionBusy}
                onClick={() => {
                  void exportInBackground('filtered').catch(() => undefined);
                }}
              >
                <MenuOption
                  title="后台导出全部筛选结果（Excel）"
                  description="导出中心生成 XLSX · 办公防公式 · 后台仅支持 Excel，不提供可回导 CSV；需要可回导请使用上方直接流式导出"
                />
              </Dropdown.Item>
              <Dropdown.Item
                disabled={selectionBusy}
                onClick={() => {
                  void exportInBackground('table').catch(() => undefined);
                }}
              >
                <MenuOption
                  title="后台导出整表（Excel）"
                  description="导出中心生成 XLSX · 忽略当前筛选与分页 · 后台仅支持 Excel，不提供可回导 CSV；需要可回导请使用上方直接流式导出"
                />
              </Dropdown.Item>
            </>
          )}
          <Dropdown.Item disabled={selectionBusy || !hasLoadedRows} onClick={exportLoadedRows}>
            <MenuOption
              title={`导出已加载行（${modeLabel} · ${rows.length} 行）`}
              description={`浏览器端导出 · 仅当前已加载 ${rows.length} 行可见列${hasMore ? ' · 还有更多行未加载' : ''} · ${modeDescription} · 含长字段预览时请用服务端导出${draftNote}`}
            />
          </Dropdown.Item>
          <Dropdown.Item disabled={selectionBusy || !hasLoadedRows} onClick={exportSelection}>
            <MenuOption
              title={`导出选区（${modeLabel}）`}
              description={`浏览器端导出 · 仅当前选中的单元格 / 行（按可见列） · ${modeDescription}${draftNote}`}
            />
          </Dropdown.Item>
          {hasDrafts && (
            <>
              <Dropdown.Divider />
              <div style={{ padding: '4px 12px 8px', maxWidth: 380, whiteSpace: 'normal' }}>
                <Text size="small" type="warning">
                  存在未提交的暂存草稿：以上导出均不包含草稿修改，请先保存后再导出。
                </Text>
              </div>
            </>
          )}
        </Dropdown.Menu>
      }
    >
      <Button size="small" icon={<Download size={14} />} loading={busy !== null}>
        导出
      </Button>
    </Dropdown>
  );
}

TableExportMenu.displayName = 'TableExportMenu';
