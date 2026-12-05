import { useCallback, useMemo } from 'react';
import { dbAdminContract, type DbAdminTableRows as TableRowsResponse } from '@zenith/shared/ops';
import { api } from '@/lib/contract-query';
import { useInfiniteTableRows } from '@/components/table-data/useInfiniteTableRows';

const PAGE_SIZE = 200;
/** 与后端 db-admin.service 的 MAX_ROWS 对齐 */
const MAX_ROWS = 5000;

interface Params {
  schema?: string;
  table?: string;
  enabled: boolean;
  orderBy?: string;
  orderDir?: 'asc' | 'desc';
  filters: Record<string, string>;
  search: string;
  /** 原生 WHERE 片段（需 query 权限） */
  whereRaw?: string;
}

/**
 * 表数据无限滚动加载：复用通用 `useInfiniteTableRows`，这里只负责把
 * db-admin 契约的参数映射成单页请求。
 */
export function useTableRowsInfinite(params: Params) {
  const { schema, table, enabled, orderBy, orderDir, filters, search, whereRaw } = params;

  const filtersKey = useMemo(() => JSON.stringify(filters), [filters]);

  const fetchPage = useCallback(async (page: number): Promise<TableRowsResponse | null> => {
    if (!schema || !table) return null;
    const active = Object.fromEntries(Object.entries(filters).filter(([, value]) => value.length > 0));
    return api(dbAdminContract.tableRows, {
      params: { schema, name: table },
      query: {
        page,
        pageSize: PAGE_SIZE,
        ...(orderBy && orderDir ? { orderBy, orderDir } : {}),
        ...(Object.keys(active).length > 0 ? { filters: JSON.stringify(active) } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(whereRaw?.trim() ? { where: whereRaw.trim() } : {}),
      },
    });
    // filtersKey 代表 filters 的稳定序列化，避免对象引用抖动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schema, table, orderBy, orderDir, filtersKey, search, whereRaw]);

  return useInfiniteTableRows({
    enabled,
    identity: `${schema ?? ''}\u0001${table ?? ''}`,
    fetchPage,
    pageSize: PAGE_SIZE,
    maxRows: MAX_ROWS,
  });
}
