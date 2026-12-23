import { useMemo } from 'react';
import { Dropdown, Toast } from '@douyinfe/semi-ui';
import { FileDown, FileSpreadsheet, FileText } from 'lucide-react';

import type { CellPos, DataGridColumn, SelectionSnapshot } from '@/components/data-grid';
import {
  columnKind,
  copyValue,
  previewColumnsOf,
  snapshotColumnNames,
  snapshotToCsv,
  snapshotToJson,
  snapshotToMarkdown,
  snapshotToTsv,
} from '@/components/data-grid';
import { buildXlsx, downloadBlob } from '@/components/data-grid/xlsx-write';
import { CursorContextDropdown } from '@/components/CursorContextDropdown';
import { copyText } from '@/utils/clipboard';
import { buildInsertSql, buildUpdateSql } from './sql-format';
import { buildLoadedRowsSnapshot, sanitizeSelectionSnapshot, snapshotHasPreviewColumns } from './TableExportMenu';

export interface GridMenuState {
  x: number;
  y: number;
  pos: CellPos;
  snapshot: SelectionSnapshot;
  /** 菜单打开时刻的可见列（与快照 col 下标对齐） */
  columns: DataGridColumn[];
}

interface GridContextMenuProps {
  menu: GridMenuState | null;
  onClose: () => void;
  rows: Array<Record<string, unknown>>;
  schema?: string;
  table?: string;
  primaryKey: string[];
  canEditRows: boolean;
  onFilterByValue: (column: string, encoded: string) => void;
  onOpenDetail: (pos: CellPos) => void;
  onEditRow: (rowIndex: number, focusField?: string) => void;
  onDeleteRows: (rowIndexes: number[]) => void;
  /** 克隆行为新增草稿 */
  onCloneRows?: (rowIndexes: number[]) => void;
  /** 暂存「设为 NULL」（内联编辑启用时提供） */
  onSetNull?: (rowIndex: number, columnName: string) => void;
  sourceRows: Array<Record<string, unknown>>;
  canExport: boolean;
  /** 是否存在未提交草稿：仅用于明确导出范围文案 */
  hasDrafts?: boolean;
}

async function copyAndToast(text: string, msg: string): Promise<void> {
  const ok = await copyText(text);
  if (ok) Toast.success(msg);
  else Toast.warning('复制失败');
}

/** 数据网格右键菜单：复制 / 按值筛选 / 详情 / 行操作 */
export function GridContextMenu(props: GridContextMenuProps) {
  const {
    menu,
    onClose,
    rows,
    schema,
    table,
    primaryKey,
    canEditRows,
    onFilterByValue,
    onOpenDetail,
    onEditRow,
    onDeleteRows,
    onCloneRows,
    onSetNull,
    sourceRows,
    canExport,
    hasDrafts,
  } = props;

  const menuContent = useMemo(() => {
    if (!menu) return null;
    const { pos, snapshot, columns } = menu;
    const column = columns[pos.col];
    const cellValue = column ? rows[pos.row]?.[column.name] : undefined;
    const cellIsNull = cellValue === null || cellValue === undefined;
    const kind = columnKind(column?.dataType);
    const serializeCtx = { snapshot, rows, columns };
    const multi = snapshot.cellCount > 1;
    const selRowIndexes = snapshot.rowIndexes;
    const isPreview = column ? previewColumnsOf(rows[pos.row]).includes(column.name) : false;
    const incompleteSelection = snapshotHasPreviewColumns(snapshot, rows, columns);
    const truncatedRowSelection = selRowIndexes.some((index) => previewColumnsOf(rows[index]).length > 0);
    const canSql = Boolean(schema && table) && !truncatedRowSelection;
    const exportRows = sourceRows;
    const draftNote = hasDrafts ? '（不含未提交草稿）' : '';

    const cleanRow = (r: Record<string, unknown>): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(r)) if (!k.startsWith('__')) out[k] = v;
      return out;
    };

    const copyInsert = () => {
      if (!schema || !table) return;
      const sqls = selRowIndexes
        .map((i) => rows[i])
        .filter(Boolean)
        .map((r) => buildInsertSql(schema, table, cleanRow(r)));
      void copyAndToast(sqls.join('\n'), `已复制 ${sqls.length} 条 INSERT SQL`);
    };

    const copyUpdate = () => {
      if (!schema || !table || primaryKey.length === 0) return;
      const sqls = selRowIndexes
        .map((i) => rows[i])
        .filter(Boolean)
        .map((r) => {
          const pk: Record<string, unknown> = {};
          for (const k of primaryKey) pk[k] = r[k];
          const changes: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(cleanRow(r))) {
            if (!primaryKey.includes(k)) changes[k] = v;
          }
          return buildUpdateSql(schema, table, pk, changes);
        });
      void copyAndToast(sqls.join('\n'), `已复制 ${sqls.length} 条 UPDATE SQL`);
    };

    const filterValue = cellIsNull ? '' : copyValue(cellValue, kind);

    const exportBase = `${schema ?? 'query'}_${table ?? 'result'}`;
    /** 导出目标：有多格选区导出选区（排除草稿行），否则导出已加载已提交行 */
    const exportCtx = () => {
      if (snapshot.cellCount > 1) {
        const safe = sanitizeSelectionSnapshot(snapshot, exportRows.length, columns.length);
        if (safe.cellCount > 0) {
          return { ctx: { snapshot: safe, rows: exportRows, columns }, label: `选区${draftNote}` };
        }
      }
      const loaded = buildLoadedRowsSnapshot(exportRows.length, columns.length);
      if (loaded.cellCount === 0) {
        return { ctx: { snapshot: loaded, rows: exportRows, columns }, label: '无数据' };
      }
      return {
        ctx: { snapshot: loaded, rows: exportRows, columns },
        label: `已加载行${draftNote}`,
      };
    };

    const previewBlocked = (ctx: {
      snapshot: SelectionSnapshot;
      rows: Array<Record<string, unknown>>;
      columns: DataGridColumn[];
    }): boolean => {
      if (!snapshotHasPreviewColumns(ctx.snapshot, ctx.rows, ctx.columns)) return false;
      Toast.warning('导出范围含长字段预览，请使用工具栏的「导出全部筛选结果」获取完整值');
      return true;
    };

    const exportXlsx = async () => {
      const { ctx, label } = exportCtx();
      if (ctx.snapshot.cellCount === 0) {
        Toast.warning('当前没有可导出的已提交数据');
        return;
      }
      if (previewBlocked(ctx)) return;
      const headers = snapshotColumnNames(ctx);
      const kinds = headers.map((h) => columnKind(columns.find((c) => c.name === h)?.dataType));
      const dataRows = ctx.snapshot.matrix.map((line) =>
        line.map((p, i) => {
          const raw = ctx.rows[p.row]?.[ctx.columns[p.col]?.name ?? ''];
          if (raw === null || raw === undefined) return null;
          if (typeof raw === 'number' || typeof raw === 'boolean') return raw;
          return copyValue(raw, kinds[i]);
        }),
      );
      const blob = await buildXlsx(table ?? 'data', headers, dataRows);
      downloadBlob(blob, `${exportBase}_${Date.now()}.xlsx`);
      Toast.success(`已导出${label} XLSX（${dataRows.length} 行）`);
    };

    const exportMarkdown = () => {
      const { ctx, label } = exportCtx();
      if (ctx.snapshot.cellCount === 0) {
        Toast.warning('当前没有可导出的已提交数据');
        return;
      }
      if (previewBlocked(ctx)) return;
      const blob = new Blob([snapshotToMarkdown(ctx)], { type: 'text/markdown;charset=utf-8' });
      downloadBlob(blob, `${exportBase}_${Date.now()}.md`);
      Toast.success(`已导出${label} Markdown`);
    };

    const exportCsvFile = () => {
      const { ctx, label } = exportCtx();
      if (ctx.snapshot.cellCount === 0) {
        Toast.warning('当前没有可导出的已提交数据');
        return;
      }
      if (previewBlocked(ctx)) return;
      const blob = new Blob(['\ufeff' + snapshotToCsv(ctx)], { type: 'text/csv;charset=utf-8' });
      downloadBlob(blob, `${exportBase}_${Date.now()}.csv`);
      Toast.success(`已导出${label} CSV`);
    };

    return (
      <Dropdown.Menu>
        <Dropdown.Item
          disabled={isPreview}
          onClick={() => {
            void copyAndToast(copyValue(cellValue, kind), '已复制值');
            onClose();
          }}
        >
          复制值
        </Dropdown.Item>
        <Dropdown.Item
          onClick={() => {
            if (column) void copyAndToast(column.name, '已复制列名');
            onClose();
          }}
        >
          复制列名
        </Dropdown.Item>
        <Dropdown.Item
          onClick={() => {
            onOpenDetail(pos);
            onClose();
          }}
        >
          查看详情
        </Dropdown.Item>
        {multi && !incompleteSelection && (
          <>
            <Dropdown.Divider />
            <Dropdown.Item
              onClick={() => {
                void copyAndToast(snapshotToTsv(serializeCtx), `已复制 ${snapshot.cellCount} 格 (TSV)`);
                onClose();
              }}
            >
              复制选区 (TSV)
            </Dropdown.Item>
            <Dropdown.Item
              onClick={() => {
                void copyAndToast(snapshotToCsv(serializeCtx), '已复制选区 (CSV)');
                onClose();
              }}
            >
              复制选区 (CSV)
            </Dropdown.Item>
            <Dropdown.Item
              onClick={() => {
                void copyAndToast(snapshotToJson(serializeCtx), '已复制选区 (JSON)');
                onClose();
              }}
            >
              复制选区 (JSON)
            </Dropdown.Item>
            <Dropdown.Item
              onClick={() => {
                void copyAndToast(snapshotToMarkdown(serializeCtx), '已复制选区 (Markdown)');
                onClose();
              }}
            >
              复制选区 (Markdown)
            </Dropdown.Item>
          </>
        )}
        {canExport && (
          <>
            <Dropdown.Divider />
            <Dropdown.Item
              icon={<FileSpreadsheet size={13} />}
              onClick={() => {
                void exportXlsx();
                onClose();
              }}
            >
              导出 XLSX（选区 / 已加载行{draftNote}）
            </Dropdown.Item>
            <Dropdown.Item
              icon={<FileDown size={13} />}
              onClick={() => {
                exportCsvFile();
                onClose();
              }}
            >
              导出 CSV（选区 / 已加载行{draftNote}）
            </Dropdown.Item>
            <Dropdown.Item
              icon={<FileText size={13} />}
              onClick={() => {
                exportMarkdown();
                onClose();
              }}
            >
              导出 Markdown（选区 / 已加载行{draftNote}）
            </Dropdown.Item>
          </>
        )}
        {canSql && selRowIndexes.length > 0 && (
          <>
            <Dropdown.Divider />
            <Dropdown.Item
              onClick={() => {
                copyInsert();
                onClose();
              }}
            >
              复制行为 INSERT SQL{selRowIndexes.length > 1 ? `（${selRowIndexes.length} 行）` : ''}
            </Dropdown.Item>
            {primaryKey.length > 0 && (
              <Dropdown.Item
                onClick={() => {
                  copyUpdate();
                  onClose();
                }}
              >
                复制行为 UPDATE SQL{selRowIndexes.length > 1 ? `（${selRowIndexes.length} 行）` : ''}
              </Dropdown.Item>
            )}
          </>
        )}
        {column && (
          <>
            <Dropdown.Divider />
            {!cellIsNull && !isPreview && (
              <>
                <Dropdown.Item
                  onClick={() => {
                    onFilterByValue(column.name, `eq|${filterValue}`);
                    onClose();
                  }}
                >
                  筛选：等于此值
                </Dropdown.Item>
                <Dropdown.Item
                  onClick={() => {
                    onFilterByValue(column.name, `neq|${filterValue}`);
                    onClose();
                  }}
                >
                  筛选：不等于此值
                </Dropdown.Item>
                <Dropdown.Item
                  onClick={() => {
                    onFilterByValue(column.name, `ilike|${filterValue}`);
                    onClose();
                  }}
                >
                  筛选：包含此值
                </Dropdown.Item>
              </>
            )}
            <Dropdown.Item
              onClick={() => {
                onFilterByValue(column.name, 'isnull|');
                onClose();
              }}
            >
              筛选：IS NULL
            </Dropdown.Item>
            {cellIsNull && (
              <Dropdown.Item
                onClick={() => {
                  onFilterByValue(column.name, 'notnull|');
                  onClose();
                }}
              >
                筛选：IS NOT NULL
              </Dropdown.Item>
            )}
          </>
        )}
        {canEditRows && (
          <>
            <Dropdown.Divider />
            {onSetNull && column && !column.isPrimaryKey && column.nullable !== false && (
              <Dropdown.Item
                disabled={cellIsNull || isPreview}
                onClick={() => {
                  onSetNull(pos.row, column.name);
                  onClose();
                }}
              >
                设为 NULL（暂存）
              </Dropdown.Item>
            )}
            <Dropdown.Item
              onClick={() => {
                onEditRow(pos.row, column?.name);
                onClose();
              }}
            >
              编辑行
            </Dropdown.Item>
            {onCloneRows && !truncatedRowSelection && (
              <Dropdown.Item
                onClick={() => {
                  onCloneRows(selRowIndexes.length > 0 ? selRowIndexes : [pos.row]);
                  onClose();
                }}
              >
                克隆为新行{selRowIndexes.length > 1 ? `（${selRowIndexes.length} 行）` : ''}
              </Dropdown.Item>
            )}
            <Dropdown.Item
              type="danger"
              onClick={() => {
                onDeleteRows(selRowIndexes.length > 0 ? selRowIndexes : [pos.row]);
                onClose();
              }}
            >
              标记删除{selRowIndexes.length > 1 ? `（${selRowIndexes.length} 行）` : ''}
            </Dropdown.Item>
          </>
        )}
      </Dropdown.Menu>
    );
  }, [
    menu,
    rows,
    schema,
    table,
    primaryKey,
    canEditRows,
    onFilterByValue,
    onOpenDetail,
    onEditRow,
    onDeleteRows,
    onCloneRows,
    onSetNull,
    onClose,
    sourceRows,
    canExport,
    hasDrafts,
  ]);

  if (!menu || !menuContent) return null;

  return (
    <CursorContextDropdown
      point={menu}
      contextKey={`${menu.pos.row}:${menu.pos.col}:${menu.snapshot.cellCount}`}
      render={menuContent}
      onClose={onClose}
    />
  );
}
