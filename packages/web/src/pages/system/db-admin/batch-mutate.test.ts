import { describe, expect, it } from 'vitest';
import {
  buildBatchMutateBody,
  createReviewSnapshot,
  findExistingRowIndex,
  snapshotKey,
  type ReviewSnapshot,
} from './batch-mutate';

describe('batch-mutate 快照与载荷', () => {
  const pkColumns = ['id'];
  it('保留暂存时的删除版本，不补写后续查询的版本', () => {
    const snapshot = createReviewSnapshot({
      inserts: [{ name: 'new' }],
      updates: [{ pk: { id: 1 }, changes: { name: 'b' }, originals: { name: 'a' } }],
      deletes: [{ pk: { id: 1 } }, { pk: { id: 2 }, version: 'row-v2' }],
    });
    expect(snapshot.deletes).toEqual([
      { pk: { id: 1 }, version: null },
      { pk: { id: 2 }, version: 'row-v2' },
    ]);
  });

  it('删除版本缺失时阻止提交，保留 updates originals', () => {
    const valid: ReviewSnapshot = {
      inserts: [{ name: 'x' }],
      updates: [{ pk: { id: 1 }, changes: { name: 'b' }, originals: { name: 'a' } }],
      deletes: [{ pk: { id: 1 }, version: 'v1' }],
    };
    expect(buildBatchMutateBody(valid, pkColumns)).toEqual({
      ok: true,
      body: {
        inserts: [{ name: 'x' }],
        updates: [{ pk: { id: 1 }, changes: { name: 'b' }, originals: { name: 'a' } }],
        deletes: [{ pk: { id: 1 }, version: 'v1' }],
      },
    });

    const missing: ReviewSnapshot = {
      inserts: [],
      updates: [],
      deletes: [{ pk: { id: 9 }, version: null }],
    };
    const result = buildBatchMutateBody(missing, pkColumns);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('id=9');
      expect(result.error).toContain('缺少行版本');
    }
  });

  it('空变更与空数组处理', () => {
    const empty: ReviewSnapshot = { inserts: [], updates: [], deletes: [] };
    expect(buildBatchMutateBody(empty, pkColumns).ok).toBe(false);
    const onlyInsert: ReviewSnapshot = { inserts: [{}, { a: 1 }], updates: [], deletes: [] };
    const body = buildBatchMutateBody(onlyInsert, pkColumns);
    expect(body.ok && body.body).toEqual({ inserts: [{}, { a: 1 }] });
  });

  it('定位当前视图中的已有行', () => {
    const rows = [{ id: 1 }, { id: 2 }];
    expect(findExistingRowIndex(rows, pkColumns, { id: 2 })).toBe(1);
    expect(findExistingRowIndex(rows, pkColumns, { id: 3 })).toBe(-1);

  });

  it('固定快照 key 对对象键顺序稳定', () => {
    const a: ReviewSnapshot = {
      inserts: [{ b: 2, a: 1 }],
      updates: [{ pk: { id: 1 }, changes: { x: 1, y: 2 }, originals: { x: 0, y: 0 } }],
      deletes: [],
    };
    const b: ReviewSnapshot = {
      inserts: [{ a: 1, b: 2 }],
      updates: [{ pk: { id: 1 }, changes: { y: 2, x: 1 }, originals: { y: 0, x: 0 } }],
      deletes: [],
    };
    expect(snapshotKey(a)).toBe(snapshotKey(b));
  });
});
