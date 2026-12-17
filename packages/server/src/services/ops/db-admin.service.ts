// 门面：实现已拆分至同目录 schema-browse.ts / table-crud.ts / console.ts / history.ts，此处仅再导出以保持既有导入路径不变。
export { assertIdent, getErSchema, getOverview, getTableStructure, listAllForeignKeys, listTables, quoteIdent, type ColumnInfo, type DbOverview, type ErDiagramColumn, type ErDiagramFk, type ErDiagramSchema, type ErDiagramTable, type ForeignKeyInfo, type IndexInfo, type OverviewTopTable, type QueryResult, type TableItem, type TableStructure } from './schema-browse';
export { getTableBrowseRows, getTableBrowseSql, getTableRows, sanitizeWhereFragment } from './table-crud';
export { batchMutateTableRows, importTableData, previewBatchTableRows } from './table-write';
export { assertConsoleReadOnlySql, cancelQuery, executeReadonlyQuery, explainQuery, exportQueryCsv, exportQueryJson, exportTableDataCsv, exportTableSql, truncateTable, type QueryOptions, type SqlExportMode } from './console';
export { clearQueryHistory, createQueryFavorite, deleteQueryFavorite, deleteQueryHistory, getQueryFavoriteBeforeAudit, getQueryHistoryBeforeAudit, getQueryHistoryClearBeforeAudit, listQueryFavorites, listQueryHistory, mapDbQueryFavorite, updateQueryFavorite } from './history';
