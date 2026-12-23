import type { DataGridMutations } from '@/components/data-grid';

export interface ReviewUpdateItem {
  pk: Record<string, unknown>;
  changes: Record<string, unknown>;
  originals: Record<string, unknown>;
}

export interface ReviewDeleteItem {
  pk: Record<string, unknown>;
  version: string | null;
}

/** 审阅面板使用的固定快照：打开面板 / 提交时不再回读网格 */
export interface ReviewSnapshot {
  inserts: Array<Record<string, unknown>>;
  updates: ReviewUpdateItem[];
  deletes: ReviewDeleteItem[];
}

export interface BatchMutateBody {
  inserts?: Array<Record<string, unknown>>;
  updates?: Array<{
    pk: Record<string, unknown>;
    changes: Record<string, unknown>;
    originals: Record<string, unknown>;
  }>;
  deletes?: Array<{ pk: Record<string, unknown>; version: string }>;
}

export type BatchPayloadResult = { ok: true; body: BatchMutateBody } | { ok: false; error: string };

/** 主键比较键：列顺序固定，undefined 与 null 都视作缺失（服务端会拒绝空主键） */
export function pkKeyOf(pkColumns: string[], values: Record<string, unknown>): string {
  return JSON.stringify(pkColumns.map((column) => (values[column] === undefined ? null : values[column])));
}

export function formatPkLabel(pk: Record<string, unknown>, pkColumns: string[]): string {
  if (pkColumns.length === 0) return '无主键';
  return pkColumns
    .map((column) => {
      const value = pk[column];
      if (value === null || value === undefined) return `${column}=NULL`;
      if (typeof value === 'object') return `${column}=${JSON.stringify(value)}`;
      return `${column}=${String(value)}`;
    })
    .join(', ');
}

export function findExistingRowIndex(
  rows: Array<Record<string, unknown>>,
  pkColumns: string[],
  pk: Record<string, unknown>,
): number {
  if (pkColumns.length === 0) return -1;
  const target = pkKeyOf(pkColumns, pk);
  return rows.findIndex((row) => pkKeyOf(pkColumns, row) === target);
}

/** 只使用标记删除时捕获的版本，刷新后的版本属于另一条变更。 */
export function createReviewSnapshot(mutations: DataGridMutations): ReviewSnapshot {
  const inserts = mutations.inserts.map((values) => ({ ...values }));
  const updates = mutations.updates.map((update) => ({
    pk: { ...update.pk },
    changes: { ...update.changes },
    originals: { ...update.originals },
  }));
  const deletes = mutations.deletes.map((deletion) => ({ pk: { ...deletion.pk }, version: deletion.version ?? null }));
  return { inserts, updates, deletes };
}

export function snapshotCounts(snapshot: ReviewSnapshot): {
  inserted: number;
  updated: number;
  deleted: number;
  total: number;
} {
  const inserted = snapshot.inserts.length;
  const updated = snapshot.updates.length;
  const deleted = snapshot.deletes.length;
  return { inserted, updated, deleted, total: inserted + updated + deleted };
}

/**
 * 快照 → batchMutate / previewBatchMutate 请求体。
 * 删除必须带行版本；缺失时明确阻止提交，避免误删或提交无法校验的删除。
 */
export function buildBatchMutateBody(snapshot: ReviewSnapshot, pkColumns: string[]): BatchPayloadResult {
  const inserts = snapshot.inserts;
  const updates = snapshot.updates
    .map((update) => ({
      pk: update.pk,
      changes: update.changes,
      originals: update.originals,
    }))
    .filter((update) => Object.keys(update.changes).length > 0);
  const deletes: Array<{ pk: Record<string, unknown>; version: string }> = [];
  for (const deletion of snapshot.deletes) {
    if (typeof deletion.version !== 'string' || deletion.version.length === 0) {
      return {
        ok: false,
        error: `无法删除记录（${formatPkLabel(deletion.pk, pkColumns)}）：缺少行版本信息，请刷新表数据后重试`,
      };
    }
    deletes.push({ pk: deletion.pk, version: deletion.version });
  }
  if (inserts.length + updates.length + deletes.length === 0) {
    return { ok: false, error: '没有需要提交的变更' };
  }
  const body: BatchMutateBody = {};
  if (inserts.length > 0) body.inserts = inserts;
  if (updates.length > 0) body.updates = updates;
  if (deletes.length > 0) body.deletes = deletes;
  return { ok: true, body };
}

function stableStringify(value: unknown): string {
  if (value === undefined) return '"__undefined__"';
  if (typeof value === 'bigint') return JSON.stringify(`${value.toString()}n`);
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? String(value);
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`);
  return `{${entries.join(',')}}`;
}

export function snapshotKey(snapshot: ReviewSnapshot): string {
  return stableStringify(snapshot);
}
