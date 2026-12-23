import type {
  ReportPrintCell,
  ReportPrintGrid,
  ReportPrintMerge,
  ReportPrintPageConfig,
  ReportPrintRowRange,
  ReportPrintSheet,
} from './contracts';
import {
  ReportPrintValidationError,
  buildCellsByRow,
  getValue,
  hasDetailField,
  normalizeDatasetKey,
  normalizeRange,
  rangeContains,
  rowHeight,
  rowsForDataset,
  substituteCell,
} from './print-internal';
import type { DatasetContext, RenderedGridState, Row, TokenContext } from './print-internal';

function findDetailRange(
  grid: ReportPrintGrid,
  cfg: ReportPrintPageConfig,
  paramNames: Set<string>,
): ReportPrintRowRange | null {
  if (cfg.detailDirection === 'horizontal') return null;
  const cellsByRow = buildCellsByRow(grid);
  const specialRanges = [
    normalizeRange(cfg.groupHeaderRows, grid.rows),
    normalizeRange(cfg.groupFooterRows, grid.rows),
    normalizeRange(cfg.pageSubtotalRows, grid.rows),
    normalizeRange(cfg.totalRows, grid.rows),
  ];
  const rows: number[] = [];
  for (let row = 0; row < grid.rows; row++) {
    if (specialRanges.some((range) => rangeContains(range, row))) continue;
    if ((cellsByRow.get(row) ?? []).some((cell) => hasDetailField(cell.v, paramNames))) rows.push(row);
  }
  if (!rows.length) return null;
  return { start: rows[0], end: rows[rows.length - 1] };
}

function groupRows(rows: Row[], fields: string[]): Array<{ rows: Row[] }> {
  if (!fields.length || rows.length === 0) return [{ rows }];
  const groups: Array<{ rows: Row[] }> = [];
  let currentKey = '';
  let bucket: Row[] = [];
  for (const row of rows) {
    const key = JSON.stringify(fields.map((field) => getValue(row, field) ?? null));
    if (!bucket.length) {
      currentKey = key;
      bucket = [row];
      continue;
    }
    if (key === currentKey) {
      bucket.push(row);
      continue;
    }
    groups.push({ rows: bucket });
    currentKey = key;
    bucket = [row];
  }
  if (bucket.length) groups.push({ rows: bucket });
  return groups;
}

function buildMerges(grid: ReportPrintGrid, templateRowToOutputRows: number[][]): ReportPrintMerge[] {
  const merges: ReportPrintMerge[] = [];
  for (const merge of grid.merges ?? []) {
    const endTemplateRow = merge.row + merge.rowSpan - 1;
    const counts: number[] = [];
    let valid = true;
    for (let row = merge.row; row <= endTemplateRow; row++) {
      const mapped = templateRowToOutputRows[row] ?? [];
      if (!mapped.length) {
        valid = false;
        break;
      }
      counts.push(mapped.length);
    }
    if (!valid) continue;
    const sameCount = counts.every((count) => count === counts[0]);
    if (sameCount && counts[0] > 1) {
      for (let index = 0; index < counts[0]; index++) {
        const start = templateRowToOutputRows[merge.row]?.[index];
        const end = templateRowToOutputRows[endTemplateRow]?.[index];
        if (start == null || end == null) continue;
        merges.push({ row: start, col: merge.col, rowSpan: end - start + 1, colSpan: merge.colSpan });
      }
      continue;
    }
    const start = templateRowToOutputRows[merge.row]?.[0];
    const end = templateRowToOutputRows[endTemplateRow]?.[0];
    if (start != null && end != null)
      merges.push({ row: start, col: merge.col, rowSpan: end - start + 1, colSpan: merge.colSpan });
  }
  return merges;
}

function renderRepeatBlockSheet(
  sheet: ReportPrintSheet,
  rows: Row[],
  params: Record<string, unknown>,
  datasetContext: DatasetContext,
): RenderedGridState {
  const grid = sheet.grid;
  const blocks = [...(sheet.repeatBlocks ?? [])].sort((left, right) => left.range.start - right.range.start);
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]!;
    if (block.range.start < 0 || block.range.end < block.range.start || block.range.end >= grid.rows) {
      throw new ReportPrintValidationError('PRINT_REPEAT_RANGE_INVALID', `重复块「${block.id}」行范围超出模板网格`);
    }
    const previous = blocks[index - 1];
    if (previous && block.range.start <= previous.range.end) {
      throw new ReportPrintValidationError(
        'PRINT_REPEAT_RANGE_OVERLAP',
        `重复块「${previous.id}」与「${block.id}」不能重叠`,
      );
    }
  }

  const cellsByRow = buildCellsByRow(grid);
  const paramNames = new Set(Object.keys(params ?? {}));
  const templateRowToOutputRows: number[][] = Array.from({ length: grid.rows }, () => []);
  const outCells: ReportPrintCell[] = [];
  const outRowHeights: number[] = [];
  const rowDetails: Row[][] = [];
  const sheetKey = normalizeDatasetKey(sheet.datasetKey);
  const baseCtx: TokenContext = {
    datasetKey: sheetKey,
    row: rows[0] ?? null,
    rows,
    groupRows: rows,
    pageRows: [],
    params,
    paramNames,
  };
  let outRow = 0;
  let blockIndex = 0;

  const emit = (templateRow: number, ctx: TokenContext, details: Row[]) => {
    for (const cell of cellsByRow.get(templateRow) ?? []) {
      outCells.push({ ...substituteCell(cell, ctx, datasetContext), row: outRow });
    }
    templateRowToOutputRows[templateRow].push(outRow);
    outRowHeights[outRow] = rowHeight(grid, templateRow);
    rowDetails[outRow] = details;
    outRow++;
  };

  for (let templateRow = 0; templateRow < grid.rows; templateRow++) {
    const block = blocks[blockIndex];
    if (!block || templateRow !== block.range.start) {
      emit(templateRow, baseCtx, []);
      continue;
    }
    const blockKey = normalizeDatasetKey(block.datasetKey);
    const blockRows = rowsForDataset(datasetContext, blockKey, baseCtx);
    const records: Array<Row | null> = blockRows.length ? blockRows : [null];
    for (const record of records) {
      const ctx: TokenContext = {
        ...baseCtx,
        datasetKey: blockKey,
        row: record,
        rows: blockRows,
        groupRows: blockRows,
      };
      for (let row = block.range.start; row <= block.range.end; row++) emit(row, ctx, record ? [record] : []);
    }
    templateRow = block.range.end;
    blockIndex++;
  }

  return {
    grid: {
      rows: outRow,
      cols: grid.cols,
      colWidths: grid.colWidths ? [...grid.colWidths] : undefined,
      rowHeights: outRowHeights,
      cells: outCells,
      merges: buildMerges(grid, templateRowToOutputRows),
    },
    rowDetails,
    templateRowToOutputRows,
  };
}

export function renderVerticalSheet(
  sheet: ReportPrintSheet,
  rows: Row[],
  params: Record<string, unknown>,
  datasetContext: DatasetContext,
): RenderedGridState {
  if (sheet.repeatBlocks?.length) return renderRepeatBlockSheet(sheet, rows, params, datasetContext);
  const grid = sheet.grid;
  const cfg = sheet.pageConfig ?? {};
  const cellsByRow = buildCellsByRow(grid);
  const paramNames = new Set(Object.keys(params ?? {}));
  const detailRange = findDetailRange(grid, cfg, paramNames);
  const templateRowToOutputRows: number[][] = Array.from({ length: grid.rows }, () => []);
  const outCells: ReportPrintCell[] = [];
  const outRowHeights: number[] = [];
  const rowDetails: Row[][] = [];
  let outRow = 0;

  const baseCtx = { rows, params: params ?? {}, paramNames, datasetKey: normalizeDatasetKey(sheet.datasetKey) };
  const emitTemplateRow = (templateRow: number, ctx: TokenContext, detailRows: Row[] = []) => {
    for (const cell of cellsByRow.get(templateRow) ?? [])
      outCells.push({ ...substituteCell(cell, ctx, datasetContext), row: outRow });
    templateRowToOutputRows[templateRow].push(outRow);
    outRowHeights[outRow] = rowHeight(grid, templateRow);
    rowDetails[outRow] = detailRows;
    outRow++;
  };

  const emitStaticRows = (
    start: number,
    end: number,
    excludes: Array<ReportPrintRowRange | null>,
    ctx: TokenContext,
  ) => {
    for (let templateRow = start; templateRow <= end; templateRow++) {
      if (excludes.some((range) => rangeContains(range, templateRow))) continue;
      emitTemplateRow(templateRow, ctx);
    }
  };

  const groupHeaderRows = normalizeRange(cfg.groupHeaderRows, grid.rows);
  const groupFooterRows = normalizeRange(cfg.groupFooterRows, grid.rows);
  const pageSubtotalRows = normalizeRange(cfg.pageSubtotalRows, grid.rows);
  const totalRows = normalizeRange(cfg.totalRows, grid.rows);
  const emptyCtx: TokenContext = { ...baseCtx, row: null, groupRows: [], pageRows: [] };

  if (!detailRange) {
    for (let templateRow = 0; templateRow < grid.rows; templateRow++) {
      if (rangeContains(pageSubtotalRows, templateRow)) continue;
      emitTemplateRow(templateRow, emptyCtx);
    }
  } else {
    emitStaticRows(0, detailRange.start - 1, [groupHeaderRows, groupFooterRows, pageSubtotalRows, totalRows], {
      ...baseCtx,
      row: rows[0] ?? null,
      groupRows: rows,
      pageRows: [],
    });

    if (cfg.groupByFields?.length && rows.length) {
      for (const group of groupRows(rows, cfg.groupByFields)) {
        const groupCtx: TokenContext = { ...baseCtx, row: group.rows[0] ?? null, groupRows: group.rows, pageRows: [] };
        if (groupHeaderRows) {
          for (let templateRow = groupHeaderRows.start; templateRow <= groupHeaderRows.end; templateRow++)
            emitTemplateRow(templateRow, groupCtx);
        }
        for (const record of group.rows) {
          const detailCtx: TokenContext = { ...baseCtx, row: record, groupRows: group.rows, pageRows: [] };
          for (let templateRow = detailRange.start; templateRow <= detailRange.end; templateRow++)
            emitTemplateRow(templateRow, detailCtx, [record]);
        }
        if (groupFooterRows) {
          for (let templateRow = groupFooterRows.start; templateRow <= groupFooterRows.end; templateRow++)
            emitTemplateRow(templateRow, groupCtx);
        }
      }
    } else {
      const records = rows.length > 0 ? rows : [null];
      for (const record of records) {
        const detailRows = record ? [record] : [];
        const detailCtx: TokenContext = { ...baseCtx, row: record, groupRows: rows, pageRows: [] };
        for (let templateRow = detailRange.start; templateRow <= detailRange.end; templateRow++)
          emitTemplateRow(templateRow, detailCtx, detailRows);
      }
    }

    emitStaticRows(
      detailRange.end + 1,
      grid.rows - 1,
      [groupHeaderRows, groupFooterRows, pageSubtotalRows, totalRows],
      { ...baseCtx, row: rows[0] ?? null, groupRows: rows, pageRows: [] },
    );
    if (totalRows) {
      const totalCtx: TokenContext = { ...baseCtx, row: rows[0] ?? null, groupRows: rows, pageRows: [] };
      for (let templateRow = totalRows.start; templateRow <= totalRows.end; templateRow++)
        emitTemplateRow(templateRow, totalCtx);
    }
  }

  return {
    grid: {
      rows: outRow,
      cols: grid.cols,
      colWidths: grid.colWidths ? [...grid.colWidths] : undefined,
      rowHeights: outRowHeights,
      cells: outCells,
      merges: buildMerges(grid, templateRowToOutputRows),
    },
    rowDetails,
    templateRowToOutputRows,
  };
}

export function renderHorizontalSheet(
  sheet: ReportPrintSheet,
  rows: Row[],
  params: Record<string, unknown>,
  datasetContext: DatasetContext,
): RenderedGridState {
  const grid = sheet.grid;
  const paramNames = new Set(Object.keys(params ?? {}));
  const detailCells = grid.cells.filter((cell) => hasDetailField(cell.v, paramNames));
  if (!detailCells.length) {
    const ctx: TokenContext = {
      datasetKey: normalizeDatasetKey(sheet.datasetKey),
      row: rows[0] ?? null,
      rows,
      groupRows: rows,
      pageRows: [],
      params,
      paramNames,
    };
    return {
      grid: {
        ...grid,
        cells: grid.cells.map((cell) => substituteCell(cell, ctx, datasetContext)),
      },
      rowDetails: Array.from({ length: grid.rows }, () => []),
      templateRowToOutputRows: Array.from({ length: grid.rows }, (_v, index) => [index]),
    };
  }

  const bandStart = Math.min(...detailCells.map((cell) => cell.col));
  const bandEnd = Math.max(...detailCells.map((cell) => cell.col));
  const bandWidth = bandEnd - bandStart + 1;
  const records = rows.length > 0 ? rows : [null];
  const outCells: ReportPrintCell[] = [];
  const outColWidths: number[] = [];
  const outRowHeights = grid.rowHeights ? [...grid.rowHeights] : undefined;

  for (const cell of grid.cells) {
    if (cell.col >= bandStart && cell.col <= bandEnd) {
      for (let index = 0; index < records.length; index++) {
        const ctx: TokenContext = {
          datasetKey: normalizeDatasetKey(sheet.datasetKey),
          row: records[index],
          rows,
          groupRows: rows,
          pageRows: [],
          params,
          paramNames,
        };
        outCells.push({
          ...substituteCell(cell, ctx, datasetContext),
          col: bandStart + index * bandWidth + (cell.col - bandStart),
        });
      }
      continue;
    }
    const shift = cell.col > bandEnd ? (records.length - 1) * bandWidth : 0;
    outCells.push({
      ...substituteCell(
        cell,
        {
          datasetKey: normalizeDatasetKey(sheet.datasetKey),
          row: rows[0] ?? null,
          rows,
          groupRows: rows,
          pageRows: [],
          params,
          paramNames,
        },
        datasetContext,
      ),
      col: cell.col + shift,
    });
  }

  grid.colWidths?.forEach((width, col) => {
    if (col < bandStart) outColWidths[col] = width;
    else if (col <= bandEnd) {
      for (let index = 0; index < records.length; index++)
        outColWidths[bandStart + index * bandWidth + (col - bandStart)] = width;
    } else {
      outColWidths[col + (records.length - 1) * bandWidth] = width;
    }
  });

  const merges: ReportPrintMerge[] = [];
  for (const merge of grid.merges ?? []) {
    if (merge.col >= bandStart && merge.col + merge.colSpan - 1 <= bandEnd) {
      for (let index = 0; index < records.length; index++)
        merges.push({ ...merge, col: bandStart + index * bandWidth + (merge.col - bandStart) });
      continue;
    }
    const shift = merge.col > bandEnd ? (records.length - 1) * bandWidth : 0;
    merges.push({ ...merge, col: merge.col + shift });
  }

  return {
    grid: {
      rows: grid.rows,
      cols: grid.cols + Math.max(0, records.length - 1) * bandWidth,
      ...(outColWidths.length ? { colWidths: outColWidths } : {}),
      ...(outRowHeights ? { rowHeights: outRowHeights } : {}),
      cells: outCells,
      ...(merges.length ? { merges } : {}),
    },
    rowDetails: Array.from({ length: grid.rows }, () => []),
    templateRowToOutputRows: Array.from({ length: grid.rows }, (_v, index) => [index]),
  };
}
