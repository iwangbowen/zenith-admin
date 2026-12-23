import { useCallback, useMemo } from 'react';
import { dbAdminContract } from '@zenith/shared/ops';
import { api, useApiQuery } from '@/lib/contract-query';
import { ApiError } from '@/lib/query';
import { pkOfRow } from '@/components/data-grid';
import { rowVersionOf } from '@/components/data-grid/row-version';

const getTableCell = dbAdminContract.getTableCell;

type Row = Record<string, unknown>;

/** 仅表（有主键且非 generated / 视图）的行才可按键读取完整单元格；版本缺失时后端会拒绝。 */
export function canReadDbAdminCell(input: {
  schema?: string | null;
  table?: string | null;
  pk?: Row | null;
  column?: string | null;
  version?: string | null;
}): boolean {
  if (!input.schema || !input.table || !input.column) return false;
  if (!input.pk) return false;
  const keys = Object.keys(input.pk);
  if (keys.length === 0) return false;
  if (
    !keys.every((key) => {
      const value = input.pk?.[key];
      return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
    })
  )
    return false;
  return typeof input.version === 'string' && input.version.length > 0;
}

/** 读取完整单元格时遇到 409：行版本已过期（记录被改 / 被删）。 */
export function isDbAdminCellStaleError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 409;
}

export interface DbAdminCellBodyInput {
  pk: Row;
  column: string;
  version?: string;
}

export function buildDbAdminCellBody(pk: Row, column: string, version?: string | null): DbAdminCellBodyInput {
  return {
    pk: { ...pk },
    column,
    ...(version ? { version } : {}),
  };
}

export interface FetchDbAdminCellArgs {
  schema: string;
  table: string;
  pk: Row;
  column: string;
  version?: string | null;
  signal?: AbortSignal;
}

/** 命令式只读按键读取完整单元格（静默错误由调用方处理；409 用 `isDbAdminCellStaleError` 识别）。 */
export async function fetchDbAdminCell({
  schema,
  table,
  pk,
  column,
  version,
  signal,
}: FetchDbAdminCellArgs): Promise<unknown> {
  const result = await api(
    getTableCell,
    {
      params: { schema, name: table },
      body: buildDbAdminCellBody(pk, column, version),
    },
    {
      silent: true,
      ...(signal ? { signal } : {}),
    },
  );
  return result.value;
}

export interface UseDbAdminCellParams {
  schema?: string;
  table?: string;
  /** 行对象（带 `DATA_GRID_ROW_VERSION` symbol）；同时传 `primaryKey` 时自动推导 pk / version */
  row?: Row | null;
  primaryKey?: readonly string[];
  /** 显式主键（优先于 row + primaryKey 推导） */
  pk?: Row | null;
  column?: string | null;
  /** 显式行版本（优先于 row 上的 symbol） */
  version?: string | null;
  enabled?: boolean;
}

export interface UseDbAdminCellResult {
  value: unknown;
  loading: boolean;
  /** 行版本已过期（409），需刷新表数据后重试 */
  stale: boolean;
  error: string | null;
  /** 参数齐备（含主键、非空版本）并已启用请求 */
  ready: boolean;
  reload: () => void;
}

/**
 * 读取被截断的单元格完整值（只读按键 + 行版本校验）。
 *
 * 不满足条件（无主键 / 无版本 / 未启用）时不发请求；切换行 / 列 / 版本由 query key 区分，
 * 旧请求结果不会落到新单元格。版本过期（409）单独标 `stale` 而不当作普通读取失败。
 */
export function useDbAdminCell({
  schema,
  table,
  row,
  primaryKey,
  pk,
  column,
  version,
  enabled = true,
}: UseDbAdminCellParams): UseDbAdminCellResult {
  const derivedPk = useMemo(() => {
    if (pk) return { ...pk };
    if (!row || !primaryKey || primaryKey.length === 0) return null;
    return pkOfRow(row, [...primaryKey]);
  }, [pk, row, primaryKey]);
  const derivedVersion = version !== undefined ? version : row ? (rowVersionOf(row) ?? null) : null;
  const columnName = column ?? null;
  const ready =
    enabled &&
    canReadDbAdminCell({
      schema,
      table,
      pk: derivedPk,
      column: columnName,
      version: derivedVersion,
    });
  const input = useMemo(
    () => ({
      params: { schema: schema ?? '', name: table ?? '' },
      body: buildDbAdminCellBody(derivedPk ?? {}, columnName ?? '', derivedVersion),
    }),
    [schema, table, derivedPk, columnName, derivedVersion],
  );
  const query = useApiQuery(getTableCell, input, {
    enabled: ready,
    staleTime: 60_000,
    requestOptions: { silent: true },
  });
  const stale = isDbAdminCellStaleError(query.error);
  const error = query.error instanceof Error ? query.error.message : query.error ? '读取完整单元格失败' : null;
  const { refetch } = query;
  const reload = useCallback(() => {
    void refetch();
  }, [refetch]);
  return {
    value: ready ? query.data?.value : undefined,
    loading: ready && (query.isPending || query.isFetching),
    stale,
    error,
    ready,
    reload,
  };
}
