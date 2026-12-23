import type {
  ReportPrintCell,
  ReportPrintContent,
  ReportPrintGrid,
  ReportPrintMerge,
  ReportPrintPageConfig,
  ReportPrintRenderPage,
  ReportPrintRenderResult,
  ReportPrintRowRange,
  ReportPrintSheet,
  ReportPrintSheetRenderResult,
} from './contracts';
import type { ReportPrintRenderOptions } from './types';
import {
  DEFAULT_ROW_HEIGHT,
  MM_TO_PX,
  PAPER_SIZE_MM,
  ReportPrintValidationError,
  buildCellsByRow,
  buildDatasetContext,
  cloneCellStyle,
  findPrintMerge,
  normalizeRange,
  rowHeight,
  rowsForDataset,
  substituteCell,
} from './print-internal';
import type { DatasetContext, RenderedGridState, Row, TokenContext } from './print-internal';
import { renderHorizontalSheet, renderVerticalSheet } from './print-sheets';
import { renderCrosstabSheet } from './print-crosstab';

function renderTemplateRange(
  grid: ReportPrintGrid,
  range: ReportPrintRowRange,
  ctxFactory: (rowIndex: number) => TokenContext,
  datasetContext?: DatasetContext,
): ReportPrintGrid {
  const cellsByRow = buildCellsByRow(grid);
  const cells: ReportPrintCell[] = [];
  const rowHeights: number[] = [];
  let outRow = 0;
  for (let templateRow = range.start; templateRow <= range.end; templateRow++) {
    for (const cell of cellsByRow.get(templateRow) ?? []) {
      cells.push({ ...substituteCell(cell, ctxFactory(templateRow), datasetContext), row: outRow });
    }
    rowHeights[outRow] = rowHeight(grid, templateRow);
    outRow++;
  }
  const merges = (grid.merges ?? [])
    .filter((merge) => merge.row >= range.start && merge.row + merge.rowSpan - 1 <= range.end)
    .map((merge) => ({ ...merge, row: merge.row - range.start }));
  return {
    rows: outRow,
    cols: grid.cols,
    colWidths: grid.colWidths ? [...grid.colWidths] : undefined,
    rowHeights,
    cells,
    ...(merges.length ? { merges } : {}),
  };
}

function appendGridFragments(fragments: ReportPrintGrid[]): ReportPrintGrid {
  const rows = fragments.reduce((sum, fragment) => sum + fragment.rows, 0);
  const cols = fragments.reduce((max, fragment) => Math.max(max, fragment.cols), 0);
  const rowHeights: number[] = [];
  const colWidths: number[] = [];
  const cells: ReportPrintCell[] = [];
  const merges: ReportPrintMerge[] = [];
  let rowOffset = 0;

  for (const fragment of fragments) {
    fragment.colWidths?.forEach((width, index) => {
      if (typeof width === 'number') colWidths[index] = Math.max(colWidths[index] ?? 0, width);
    });
    fragment.rowHeights?.forEach((height, index) => {
      rowHeights[rowOffset + index] = height;
    });
    for (const cell of fragment.cells ?? []) cells.push({ ...cell, row: cell.row + rowOffset });
    for (const merge of fragment.merges ?? []) merges.push({ ...merge, row: merge.row + rowOffset });
    rowOffset += fragment.rows;
  }

  return {
    rows,
    cols,
    ...(colWidths.length ? { colWidths } : {}),
    ...(rowHeights.length ? { rowHeights } : {}),
    cells,
    ...(merges.length ? { merges } : {}),
  };
}

function sliceGridRows(grid: ReportPrintGrid, startRow: number, endRow: number): ReportPrintGrid {
  if (endRow < startRow)
    return { rows: 0, cols: grid.cols, colWidths: grid.colWidths ? [...grid.colWidths] : undefined, cells: [] };
  const cells = grid.cells
    .filter((cell) => cell.row >= startRow && cell.row <= endRow)
    .map((cell) => ({ ...cell, row: cell.row - startRow }));
  const rowHeights = Array.from({ length: endRow - startRow + 1 }, (_v, index) => rowHeight(grid, startRow + index));
  const merges = (grid.merges ?? [])
    .filter((merge) => merge.row >= startRow && merge.row + merge.rowSpan - 1 <= endRow)
    .map((merge) => ({ ...merge, row: merge.row - startRow }));
  return {
    rows: endRow - startRow + 1,
    cols: grid.cols,
    colWidths: grid.colWidths ? [...grid.colWidths] : undefined,
    rowHeights,
    cells,
    ...(merges.length ? { merges } : {}),
  };
}

function pageContentHeightPx(config: ReportPrintPageConfig, headerRowsHeight = 0): number {
  const paper = config.paper ?? 'A4';
  const [paperWidth, paperHeight] = PAPER_SIZE_MM[paper] ?? PAPER_SIZE_MM.A4;
  const usableHeightMm =
    (config.orientation === 'landscape' ? paperWidth : paperHeight) -
    (config.margin?.top ?? 12) -
    (config.margin?.bottom ?? 12);
  const bandPaddingPx = (config.header ? 24 : 0) + (config.footer ? 24 : 0) + headerRowsHeight;
  return Math.max(0, usableHeightMm * MM_TO_PX - bandPaddingPx);
}

/**
 * 自动换行行高估算。单元格 fontSize 与 PDF / Excel 输出一致按 pt 解释（1pt = 96/72 px），
 * 字宽与行高都换算到 px 再与 px 单位的列宽 / 行高比较；按 px 解释会低估约 1/3，导出时末行被截断。
 */
const PT_TO_PX = 96 / 72;

function estimatedWrappedLineCount(value: string, width: number, fontSizePt: number): number {
  const fontPx = fontSizePt * PT_TO_PX;
  const availableWidth = Math.max(fontPx, width - 12);
  return value.split(/\r?\n/).reduce((total, line) => {
    let lineWidth = 0;
    for (const char of line) {
      lineWidth += /[\u2e80-\u9fff\uf900-\ufaff\uff01-\uff60]/u.test(char) ? fontPx : fontPx * 0.55;
    }
    return total + Math.max(1, Math.ceil(lineWidth / availableWidth));
  }, 0);
}

function adjustWrappedRowHeights(grid: ReportPrintGrid, config: ReportPrintPageConfig): void {
  const heights = Array.from({ length: grid.rows }, (_, row) => grid.rowHeights?.[row] ?? DEFAULT_ROW_HEIGHT);
  const widths = Array.from({ length: grid.cols }, (_, col) => grid.colWidths?.[col] ?? 96);
  const [paperWidth, paperHeight] = PAPER_SIZE_MM[config.paper ?? 'A4'] ?? PAPER_SIZE_MM.A4;
  const orientedWidth = config.orientation === 'landscape' ? paperHeight : paperWidth;
  const availableWidth = Math.max(
    1,
    (orientedWidth - (config.margin?.left ?? 12) - (config.margin?.right ?? 12)) * MM_TO_PX,
  );
  const gridWidth = widths.reduce((sum, width) => sum + width, 0);
  const widthScale = gridWidth > availableWidth ? availableWidth / gridWidth : 1;
  const merges = grid.merges ?? [];
  for (const cell of grid.cells) {
    if (!cell.s?.wrap || cell.v == null || cell.kind === 'image' || cell.kind === 'qrcode' || cell.kind === 'barcode')
      continue;
    const merge = findPrintMerge(cell.row, cell.col, merges);
    const colSpan = merge?.colSpan ?? 1;
    const rowSpan = merge?.rowSpan ?? 1;
    const width = widths.slice(cell.col, cell.col + colSpan).reduce((sum, value) => sum + value, 0) * widthScale;
    const fontSize = cell.s.fontSize ?? 12;
    // 行高 = 行数 × 字号 × 1.5（CJK 字体 ascender+descender ≈ 1.45em）+ 上下内边距；宁高勿截（导出端超高即省略号）
    const requiredHeight = Math.ceil(
      estimatedWrappedLineCount(String(cell.v), width, fontSize) * fontSize * PT_TO_PX * 1.5 + 12,
    );
    if (requiredHeight > 4096) {
      throw new ReportPrintValidationError(
        'PRINT_ROW_HEIGHT_LIMIT',
        `单元格 R${cell.row + 1}C${cell.col + 1} 自动换行后的高度超过 4096px`,
      );
    }
    const currentHeight = heights.slice(cell.row, cell.row + rowSpan).reduce((sum, value) => sum + value, 0);
    if (requiredHeight > currentHeight) heights[cell.row + rowSpan - 1] += requiredHeight - currentHeight;
  }
  grid.rowHeights = heights;
}

function paginateSheet(
  sheet: ReportPrintSheet,
  rendered: RenderedGridState,
  rows: Row[],
  params: Record<string, unknown>,
  datasetContext: DatasetContext,
): ReportPrintSheetRenderResult {
  const grid = rendered.grid;
  const cfg = sheet.pageConfig ?? {};
  if (grid.rows === 0) {
    return { id: sheet.id, name: sheet.name, grid, pageConfig: cfg, pages: [], rowCount: 0 };
  }

  const headerRange = normalizeRange(cfg.repeatHeaderRows, sheet.grid.rows);
  const headerStart = headerRange ? (rendered.templateRowToOutputRows[headerRange.start]?.[0] ?? 0) : null;
  const headerEndRows = headerRange ? (rendered.templateRowToOutputRows[headerRange.end] ?? []) : [];
  const headerEnd = headerRange ? (headerEndRows[headerEndRows.length - 1] ?? headerStart ?? 0) : null;
  const headerFragment = headerStart != null && headerEnd != null ? sliceGridRows(grid, headerStart, headerEnd) : null;
  const bodyStart = headerEnd != null ? headerEnd + 1 : 0;
  const headerRowsHeight =
    headerFragment?.rowHeights?.reduce((sum, value) => sum + (value ?? DEFAULT_ROW_HEIGHT), 0) ?? 0;
  const heightLimit =
    cfg.calculateRowsPerPage || !cfg.rowsPerPage
      ? pageContentHeightPx(cfg, headerRowsHeight)
      : Number.POSITIVE_INFINITY;
  const rowLimit = cfg.rowsPerPage ?? Number.POSITIVE_INFINITY;
  const pageBreaks = new Set((cfg.pageBreaks ?? []).filter((value) => value > 0));
  const pages: ReportPrintRenderPage[] = [];
  let cursor = bodyStart;
  let logicalRows = 0;
  let pageNumber = 1;

  while (cursor < grid.rows || (cursor === bodyStart && bodyStart === grid.rows)) {
    const bodyRows: number[] = [];
    const pageRows: Row[] = [];
    let usedHeight = 0;

    while (cursor < grid.rows) {
      const nextHeight = rowHeight(grid, cursor);
      const exceedsRowLimit = bodyRows.length > 0 && bodyRows.length >= rowLimit;
      const exceedsHeight = bodyRows.length > 0 && usedHeight + nextHeight > heightLimit;
      if (exceedsRowLimit || exceedsHeight) break;
      bodyRows.push(cursor);
      usedHeight += nextHeight;
      for (const row of rendered.rowDetails[cursor] ?? []) pageRows.push(row);
      logicalRows++;
      cursor++;
      if (pageBreaks.has(logicalRows)) break;
    }

    if (!bodyRows.length && cursor < grid.rows) {
      bodyRows.push(cursor);
      for (const row of rendered.rowDetails[cursor] ?? []) pageRows.push(row);
      logicalRows++;
      cursor++;
    }

    const fragments: ReportPrintGrid[] = [];
    if (headerFragment)
      fragments.push(pageNumber === 1 ? sliceGridRows(grid, headerStart!, headerEnd!) : headerFragment);
    if (bodyRows.length) fragments.push(sliceGridRows(grid, bodyRows[0]!, bodyRows[bodyRows.length - 1]!));

    const pageSubtotalRows = normalizeRange(cfg.pageSubtotalRows, sheet.grid.rows);
    if (pageSubtotalRows && pageRows.length) {
      fragments.push(
        renderTemplateRange(
          sheet.grid,
          pageSubtotalRows,
          () => ({
            row: pageRows[0] ?? null,
            rows,
            groupRows: pageRows,
            pageRows,
            params,
            paramNames: new Set(Object.keys(params ?? {})),
          }),
          datasetContext,
        ),
      );
    }

    const pageGrid = appendGridFragments(
      fragments.length
        ? fragments
        : [{ rows: 1, cols: grid.cols, cells: [], colWidths: grid.colWidths, rowHeights: [DEFAULT_ROW_HEIGHT] }],
    );
    pages.push({
      sheetId: sheet.id,
      sheetName: sheet.name,
      pageNumber,
      totalPages: 0,
      grid: pageGrid,
      pageConfig: cfg,
    });

    if (cursor >= grid.rows) break;
    pageNumber++;
  }

  return {
    id: sheet.id,
    name: sheet.name,
    grid,
    pageConfig: cfg,
    pages,
    rowCount: grid.rows,
  };
}

function embedSubreportGrid(
  grid: ReportPrintGrid,
  anchorRow: number,
  anchorCol: number,
  subGrid: ReportPrintGrid,
): ReportPrintGrid {
  const extraRows = Math.max(0, subGrid.rows - 1);
  for (const merge of grid.merges ?? []) {
    const mergeEnd = merge.row + merge.rowSpan - 1;
    if (merge.row < anchorRow && mergeEnd >= anchorRow) {
      throw new ReportPrintValidationError(
        'PRINT_SUBREPORT_MERGE_CONFLICT',
        `子报表单元格第 ${anchorRow + 1} 行与跨行合并区域冲突`,
      );
    }
  }
  const conflictingCell = grid.cells.find(
    (cell) => cell.row === anchorRow && cell.col > anchorCol && cell.col < anchorCol + subGrid.cols,
  );
  if (conflictingCell) {
    throw new ReportPrintValidationError(
      'PRINT_SUBREPORT_CELL_CONFLICT',
      `子报表区域与单元格 R${conflictingCell.row + 1}C${conflictingCell.col + 1} 冲突，请先合并或清空目标区域`,
    );
  }
  const cells = grid.cells
    .filter((cell) => !(cell.row === anchorRow && cell.col === anchorCol))
    .map((cell) => (cell.row > anchorRow ? { ...cell, row: cell.row + extraRows } : { ...cell }));
  for (const cell of subGrid.cells) {
    cells.push({
      ...cell,
      row: anchorRow + cell.row,
      col: anchorCol + cell.col,
      ...(cell.s ? { s: cloneCellStyle(cell) } : {}),
      ...(cell.image ? { image: { ...cell.image } } : {}),
      subreport: undefined,
    });
  }
  const merges: ReportPrintMerge[] = [];
  for (const merge of grid.merges ?? []) {
    if (merge.row === anchorRow && merge.col === anchorCol) continue;
    merges.push(merge.row > anchorRow ? { ...merge, row: merge.row + extraRows } : { ...merge });
  }
  for (const merge of subGrid.merges ?? []) {
    merges.push({ ...merge, row: anchorRow + merge.row, col: anchorCol + merge.col });
  }
  const rowHeights = [...(grid.rowHeights ?? [])];
  if (extraRows > 0)
    rowHeights.splice(anchorRow + 1, 0, ...Array.from({ length: extraRows }, () => DEFAULT_ROW_HEIGHT));
  subGrid.rowHeights?.forEach((height, index) => {
    if (typeof height === 'number') rowHeights[anchorRow + index] = height;
  });
  const colWidths = [...(grid.colWidths ?? [])];
  subGrid.colWidths?.forEach((width, index) => {
    const col = anchorCol + index;
    if (typeof width === 'number') colWidths[col] = Math.max(colWidths[col] ?? 0, width);
  });
  return {
    rows: grid.rows + extraRows,
    cols: Math.max(grid.cols, anchorCol + subGrid.cols),
    ...(colWidths.length ? { colWidths } : {}),
    ...(rowHeights.length ? { rowHeights } : {}),
    cells,
    ...(merges.length ? { merges } : {}),
  };
}

function shiftRowRangeAfterInsertions(
  range: ReportPrintRowRange,
  insertions: Array<{ row: number; count: number }>,
): ReportPrintRowRange {
  return {
    start: range.start + insertions.filter((item) => item.row < range.start).reduce((sum, item) => sum + item.count, 0),
    end: range.end + insertions.filter((item) => item.row <= range.end).reduce((sum, item) => sum + item.count, 0),
  };
}

function shiftRowIndexAfterInsertions(
  row: number | undefined,
  insertions: Array<{ row: number; count: number }>,
): number | undefined {
  if (row == null) return undefined;
  return row + insertions.filter((item) => item.row < row).reduce((sum, item) => sum + item.count, 0);
}

function applyResolvedSubreports(sheet: ReportPrintSheet, options?: ReportPrintRenderOptions): ReportPrintSheet {
  const matches = (options?.subreports ?? [])
    .filter((item) => item.sheetId === sheet.id)
    .sort((left, right) => left.row - right.row || left.col - right.col);
  if (!matches.length) return sheet;
  let grid = sheet.grid;
  const insertedRows: Array<{ row: number; count: number }> = [];
  for (const match of matches) {
    if (match.result.sheets.length !== 1) {
      throw new ReportPrintValidationError(
        'PRINT_SUBREPORT_MULTISHEET_UNSUPPORTED',
        '单元格子报表必须只包含一个 Sheet',
      );
    }
    const anchorRow =
      match.row + insertedRows.filter((item) => item.row < match.row).reduce((sum, item) => sum + item.count, 0);
    const anchor = grid.cells.find(
      (cell) => cell.row === anchorRow && cell.col === match.col && cell.subreport?.templateId === match.templateId,
    );
    if (!anchor) {
      throw new ReportPrintValidationError(
        'PRINT_SUBREPORT_ANCHOR_MISSING',
        `找不到子报表模板 ${match.templateId} 的锚点单元格`,
      );
    }
    const subGrid = match.result.sheets[0]?.grid;
    if (!subGrid) continue;
    grid = embedSubreportGrid(grid, anchorRow, match.col, subGrid);
    insertedRows.push({ row: match.row, count: Math.max(0, subGrid.rows - 1) });
  }
  const shiftRange = (range: ReportPrintRowRange | null | undefined) =>
    range ? shiftRowRangeAfterInsertions(range, insertedRows) : range;
  const pageConfig = sheet.pageConfig
    ? {
        ...sheet.pageConfig,
        repeatHeaderRows: shiftRange(sheet.pageConfig.repeatHeaderRows),
        groupHeaderRows: shiftRange(sheet.pageConfig.groupHeaderRows),
        groupFooterRows: shiftRange(sheet.pageConfig.groupFooterRows),
        pageSubtotalRows: shiftRange(sheet.pageConfig.pageSubtotalRows),
        totalRows: shiftRange(sheet.pageConfig.totalRows),
        ...(sheet.pageConfig.crosstab
          ? {
              crosstab: {
                ...sheet.pageConfig.crosstab,
                headerRow: shiftRowIndexAfterInsertions(sheet.pageConfig.crosstab.headerRow, insertedRows),
                dataRow: shiftRowIndexAfterInsertions(sheet.pageConfig.crosstab.dataRow, insertedRows),
                totalRow: shiftRowIndexAfterInsertions(sheet.pageConfig.crosstab.totalRow, insertedRows),
              },
            }
          : {}),
      }
    : undefined;
  const repeatBlocks = sheet.repeatBlocks?.map((block) => ({
    ...block,
    range: shiftRowRangeAfterInsertions(block.range, insertedRows),
  }));
  return {
    ...sheet,
    grid,
    ...(pageConfig ? { pageConfig } : {}),
    ...(repeatBlocks?.length ? { repeatBlocks } : {}),
  };
}

function normalizeSheets(
  content: ReportPrintContent | undefined,
  pageConfig: ReportPrintPageConfig,
  options?: ReportPrintRenderOptions,
): ReportPrintSheet[] {
  if (content?.sheets?.length) {
    return content.sheets.map((rawSheet, index) => {
      const sheet = applyResolvedSubreports(rawSheet, options);
      return {
        id: sheet.id || `sheet-${String(index + 1).padStart(2, '0')}`,
        name: sheet.name || `Sheet${index + 1}`,
        ...(sheet.datasetKey ? { datasetKey: sheet.datasetKey } : {}),
        grid: sheet.grid,
        pageConfig: { ...pageConfig, ...(sheet.pageConfig ?? {}) },
        ...(sheet.repeatBlocks?.length ? { repeatBlocks: sheet.repeatBlocks } : {}),
      };
    });
  }
  if (content?.grid) {
    return [
      applyResolvedSubreports(
        {
          id: 'sheet-01',
          name: 'Sheet1',
          grid: content.grid,
          pageConfig: { ...pageConfig },
        },
        options,
      ),
    ];
  }
  return [
    {
      id: 'sheet-01',
      name: 'Sheet1',
      grid: { rows: 1, cols: 1, cells: [] },
      pageConfig: { ...pageConfig },
    },
  ];
}

export function renderPrintContent(
  name: string,
  content: ReportPrintContent | undefined,
  rows: Row[],
  params: Record<string, unknown> = {},
  pageConfig: ReportPrintPageConfig = {},
  options?: ReportPrintRenderOptions,
): ReportPrintRenderResult {
  const data = Array.isArray(rows) ? rows : [];
  const datasetContext = buildDatasetContext(data, options);
  const sheets = normalizeSheets(content, pageConfig, options).map((sheet) => {
    const sheetRows = rowsForDataset(datasetContext, sheet.datasetKey);
    let rendered: RenderedGridState;
    if (sheet.pageConfig?.detailDirection === 'horizontal') {
      rendered = renderHorizontalSheet(sheet, sheetRows, params, datasetContext);
    } else if (sheet.pageConfig?.detailDirection === 'crosstab') {
      rendered = renderCrosstabSheet(sheet, sheetRows, params, datasetContext, options?.crosstabBudget);
    } else {
      rendered = renderVerticalSheet(sheet, sheetRows, params, datasetContext);
    }
    adjustWrappedRowHeights(rendered.grid, sheet.pageConfig ?? {});
    return paginateSheet(sheet, rendered, sheetRows, params, datasetContext);
  });

  const flatPages = sheets.flatMap((sheet) => sheet.pages);
  const totalPages = flatPages.length;
  const date = options?.renderedAt ?? '';
  flatPages.forEach((page, index) => {
    page.pageNumber = index + 1;
    page.totalPages = totalPages;
    page.headerText = resolvePrintBandText(page.pageConfig.header, params, {
      page: page.pageNumber,
      pages: totalPages,
      date,
    });
    page.footerText = resolvePrintBandText(page.pageConfig.footer, params, {
      page: page.pageNumber,
      pages: totalPages,
      date,
    });
  });

  const firstSheet = sheets[0] ?? {
    id: 'sheet-01',
    name: 'Sheet1',
    grid: { rows: 1, cols: 1, cells: [] },
    pageConfig: pageConfig ?? {},
    pages: [],
    rowCount: 0,
  };

  return {
    name,
    grid: firstSheet.grid,
    pageConfig: firstSheet.pageConfig,
    pages: flatPages,
    sheets,
  };
}

/** 解析页眉/页脚占位符：${param} 与 {page}/{pages}/{date} */
export function resolvePrintBandText(
  text: string | undefined,
  params: Record<string, unknown>,
  ctx: { page?: number; pages?: number; date?: string } = {},
): string {
  if (!text) return '';
  return text
    .replace(/\$\{(\w+)\}/g, (_m, key: string) => String(params?.[key] ?? ''))
    .replace(/\{page\}/g, String(ctx.page ?? ''))
    .replace(/\{pages\}/g, String(ctx.pages ?? ''))
    .replace(/\{date\}/g, ctx.date ?? '');
}
