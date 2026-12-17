import { describe, expect, it } from 'vitest';
import {
  DATA_GRID_PREVIEW_COLUMNS,
  type DataGridColumn,
  type SelectionSnapshot,
} from '@/components/data-grid';
import {
  buildLoadedRowsCsv,
  buildLoadedRowsSnapshot,
  buildSelectionCsv,
  loadedRowsHavePreviewColumns,
  sanitizeSelectionSnapshot,
  snapshotHasPreviewColumns,
} from './TableExportMenu';

const columns: DataGridColumn[] = [
  { name: 'id', dataType: 'integer' },
  { name: 'name', dataType: 'text' },
  { name: 'payload', dataType: 'jsonb' },
];

const rows: Array<Record<string, unknown>> = [
  { id: 1, name: 'a,b"c', payload: { n: 1 }, __ignored: 'x' },
  { id: 2, name: null, payload: [1, 2] },
];

describe('TableExportMenu 客户端导出工具', () => {
  it('已加载行按可见列导出 CSV，NULL 与对象按网格工具格式序列化', () => {
    const csv = buildLoadedRowsCsv(rows, [columns[0]!, columns[1]!, columns[2]!]);
    expect(csv).toBe([
      'id,name,payload',
      '1,"a,b""c","{""n"":1}"',
      '2,,"[1,2]"',
    ].join('\n'));
  });

  it('无可见列或无已加载行时返回空串', () => {
    expect(buildLoadedRowsCsv([], columns)).toBe('');
    expect(buildLoadedRowsCsv(rows, [])).toBe('');
  });

  it('选区裁剪会把越界行（如未提交草稿）与越界列排除', () => {
    const snapshot: SelectionSnapshot = {
      mode: 'cells',
      rowIndexes: [0, 99],
      matrix: [
        [{ row: 0, col: 1 }],
        [{ row: 99, col: 0 }],
        [{ row: 1, col: 9 }],
      ],
      cellCount: 3,
    };
    const safe = sanitizeSelectionSnapshot(snapshot, rows.length, columns.length);
    expect(safe.matrix).toEqual([[{ row: 0, col: 1 }]]);
    expect(safe.rowIndexes).toEqual([0]);
    expect(safe.cellCount).toBe(1);
    expect(buildSelectionCsv(snapshot, rows, columns)).toBe('name\n"a,b""c"');
  });

  it('无有效选区返回空串；整行选区导出选中行', () => {
    const empty: SelectionSnapshot = { mode: 'none', rowIndexes: [], matrix: [], cellCount: 0 };
    expect(buildSelectionCsv(empty, rows, columns)).toBe('');

    const rowSnapshot: SelectionSnapshot = {
      mode: 'rows',
      rowIndexes: [1],
      matrix: [columns.map((_, col) => ({ row: 1, col }))],
      cellCount: columns.length,
    };
    expect(buildSelectionCsv(rowSnapshot, rows, columns)).toBe('id,name,payload\n2,,"[1,2]"');
  });

  it('合成已加载快照覆盖全部可见列与行', () => {
    const snapshot = buildLoadedRowsSnapshot(2, 3);
    expect(snapshot.mode).toBe('cells');
    expect(snapshot.rowIndexes).toEqual([0, 1]);
    expect(snapshot.cellCount).toBe(6);
    expect(snapshot.matrix[1]!.map((pos) => pos.col)).toEqual([0, 1, 2]);
    expect(buildLoadedRowsSnapshot(0, 3).cellCount).toBe(0);
  });

  it('识别含长字段预览的行与选区，客户端导出据此拒绝不完整数据', () => {
    const previewRows: Array<Record<string, unknown>> = [
      { ...rows[0], [DATA_GRID_PREVIEW_COLUMNS]: ['payload'] },
    ];
    expect(loadedRowsHavePreviewColumns(rows, columns)).toBe(false);
    expect(loadedRowsHavePreviewColumns(previewRows, [columns[0]!, columns[1]!])).toBe(false);
    expect(loadedRowsHavePreviewColumns(previewRows, columns)).toBe(true);

    const payloadSnapshot: SelectionSnapshot = {
      mode: 'cells',
      rowIndexes: [0],
      matrix: [[{ row: 0, col: 2 }]],
      cellCount: 1,
    };
    expect(snapshotHasPreviewColumns(payloadSnapshot, rows, columns)).toBe(false);
    expect(snapshotHasPreviewColumns(payloadSnapshot, previewRows, columns)).toBe(true);
  });
});
