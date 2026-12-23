/* oxlint-disable react/only-export-components -- 懒加载面板/常量与类型别名同文件（无缓存副作用） */
import { lazy } from 'react';
import { Spin } from '@douyinfe/semi-ui';
import type {
  DbAdminQueryHistoryItem,
  DbAdminTableItem,
  DbAdminTableStructure,
  DbAdminColumn as DbAdminColumnInfo,
  DbAdminForeignKey as DbAdminForeignKeyInfo,
  DbAdminIndex as DbAdminIndexInfo,
} from '@zenith/shared/ops';
import { DB_ADMIN_PROTECTED_TABLES, isDbAdminProtectedSchema } from '@zenith/shared/ops';

/** 数据库管理页的懒加载面板、类型别名与系统表常量（原 DbAdminPage.tsx 内嵌）。 */
export const ErDiagram = lazy(() =>
  import('./ErDiagram').then((module) => ({
    default: module.ErDiagram,
  })),
);
export const MonacoEditor = lazy(() => import('@/lib/monaco-editor'));
export const lazyPanelFallback = (
  <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
    <Spin />
  </div>
);

export type TableItem = DbAdminTableItem;
export type ColumnInfo = DbAdminColumnInfo;
export type IndexInfo = DbAdminIndexInfo;
export type ForeignKeyInfo = DbAdminForeignKeyInfo;
export type TableStructure = DbAdminTableStructure;
export type HistoryItem = DbAdminQueryHistoryItem;

export function isWritableTable(table: TableItem): boolean {
  return (
    table.kind === 'table' &&
    !isDbAdminProtectedSchema(table.schema) &&
    !DB_ADMIN_PROTECTED_TABLES.has(`${table.schema}.${table.name}`)
  );
}

export const EMPTY_TABLES: TableItem[] = [];

export const DB_ADMIN_TABS = ['overview', 'browse', 'objects', 'console', 'ops', 'backups', 'history', 'er'] as const;
export const VALID_TABS = new Set<string>(DB_ADMIN_TABS);

/** 侧边栏表条目的行数文案：视图没有可用的统计值，不展示 */
export function tableRowText(t: TableItem): string | null {
  if (t.kind === 'view') return null;
  if (t.kind === 'matview' && t.rowEstimate <= 0) return null;
  return `约 ${t.rowEstimate.toLocaleString()} 行`;
}

/** 侧边栏表条目的副标题：schema / 类型 / 行数估算 / 体积 */
export function tableSecondary(t: TableItem, includeSchema = false): string {
  const kindLabel = t.kind === 'view' ? '视图' : t.kind === 'matview' ? '物化视图' : null;
  return [includeSchema ? t.schema : null, kindLabel, tableRowText(t), t.sizeText].filter(Boolean).join(' · ');
}
