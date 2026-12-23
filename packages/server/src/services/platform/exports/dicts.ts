import { dictListQuery } from '@zenith/shared/platform';
import { db } from '../../../db';
import { buildDictsWhere } from '../dicts.service';
import { desc } from 'drizzle-orm';
import { dicts } from '../../../db/schema';
import { defineExport } from '../../../lib/export-center/registry';
import { RETENTION_7_DAYS, STATUS_ENUM_MAP } from '../../../lib/export-center/presets';
import type { ExportColumn } from '../../../lib/export-center/types';

const columns: ExportColumn[] = [
  { key: 'id', header: 'ID', width: 8, type: 'number' },
  { key: 'name', header: '字典名称', width: 20 },
  { key: 'code', header: '字典编码', width: 20 },
  { key: 'remark', header: '备注', width: 30 },
  { key: 'status', header: '状态', width: 10, enumMap: STATUS_ENUM_MAP },
  { key: 'createdAt', header: '创建时间', width: 22, type: 'datetime' },
];

export const dictsExportDefinition = defineExport({
  entity: 'system.dicts',
  moduleName: '字典管理',
  filenamePrefix: '字典列表',
  sourcePath: '/system/dicts',
  sheetName: '字典列表',
  permissions: { export: 'system:dict:list' },
  execution: { mode: 'sync', syncModeOverridesAsyncPolicies: true },
  retention: RETENTION_7_DAYS,
  columns,
  prepareQuery: async (query) => dictListQuery.omit({ page: true, pageSize: true }).parse(query),
  countRows: async (query) => db.$count(dicts, buildDictsWhere(query)),
  streamRows: async (query) =>
    db.select().from(dicts).where(buildDictsWhere(query)).orderBy(desc(dicts.createdAt), desc(dicts.id)),
});
