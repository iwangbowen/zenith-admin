import { describe, expect, it } from 'vitest';
import { DATA_GRID_ROW_VERSION } from './row-version';
import {
  EMPTY_EDITOR_STATE,
  editorCounts,
  editorMutations,
  pendingCellCount,
  pendingToUpdates,
  pkKeyOf,
  pkOfRow,
  stagePendingCell,
  stateAddNewRow,
  stateDiscardMutation,
  stateRemoveNewRows,
  stateResolveDraftCell,
  stateStageCell,
  stateStageCellsBatch,
  stateToggleDeleteRows,
  stateUpdateNewRowCell,
  type EditorState,
  type PendingMap,
} from './useGridEditor';

const PK = ['id'];
const row1 = { id: 1, name: 'Alice', age: 30 };
const row2 = { id: 2, name: 'Bob', age: 25 };

function fresh(): EditorState {
  return { pending: new Map(), newRows: [], deletedRows: new Map() };
}

it('resolves a conflicting cell by primary key without touching other draft fields', () => {
  const draft = stateStageCellsBatch(
    fresh(),
    [
      { kind: 'existing', row: row1, columnName: 'name', value: 'draft' },
      { kind: 'existing', row: row1, columnName: 'age', value: 31 },
    ],
    PK,
  );
  const rebased = stateResolveDraftCell(draft, PK, { id: 1 }, 'name', 'current', true);
  expect(editorMutations(rebased, PK).updates).toEqual([
    { pk: { id: 1 }, changes: { name: 'draft', age: 31 }, originals: { name: 'current', age: 30 } },
  ]);
  const dropped = stateResolveDraftCell(rebased, PK, { id: 1 }, 'name', null, false);
  expect(editorMutations(dropped, PK).updates).toEqual([
    { pk: { id: 1 }, changes: { age: 31 }, originals: { age: 30 } },
  ]);
});

it('撤销审阅中的隐藏行草稿时按主键定位，并保留其它草稿', () => {
  const a = stateStageCell(fresh(), row1, PK, 'name', 'Alicia');
  const b = stateStageCell(a, row2, PK, 'name', 'Robert');
  const c = stateToggleDeleteRows(b, [row1], PK, true);
  const restored = stateDiscardMutation(c, { kind: 'delete', pk: { id: 1 } }, PK);
  const remaining = stateDiscardMutation(restored, { kind: 'update', pk: { id: 2 } }, PK);
  expect(editorMutations(remaining, PK)).toEqual({
    inserts: [],
    deletes: [],
    updates: [{ pk: { id: 1 }, changes: { name: 'Alicia' }, originals: { name: 'Alice' } }],
  });
});

describe('stagePendingCell', () => {
  it('暂存新值并记录原值', () => {
    const p = stagePendingCell(new Map(), row1, PK, 'name', 'Alicia');
    expect(pendingCellCount(p)).toBe(1);
    const entry = p.get(pkKeyOf(pkOfRow(row1, PK), PK))!;
    expect(entry.changes.get('name')).toBe('Alicia');
    expect(entry.originals.get('name')).toBe('Alice');
    expect(entry.pk).toEqual({ id: 1 });
  });

  it('同一格再次编辑回原值 → 撤销暂存', () => {
    let p: PendingMap = stagePendingCell(new Map(), row1, PK, 'name', 'Alicia');
    p = stagePendingCell(p, row1, PK, 'name', 'Alice');
    expect(pendingCellCount(p)).toBe(0);
    expect(p.size).toBe(0);
  });

  it('多行多列独立累积', () => {
    let p: PendingMap = new Map();
    p = stagePendingCell(p, row1, PK, 'name', 'X');
    p = stagePendingCell(p, row1, PK, 'age', 31);
    p = stagePendingCell(p, row2, PK, 'name', 'Y');
    expect(pendingCellCount(p)).toBe(3);
    expect(p.size).toBe(2);
  });

  it('行内一列回退仅移除该列，保留其他列', () => {
    let p: PendingMap = new Map();
    p = stagePendingCell(p, row1, PK, 'name', 'X');
    p = stagePendingCell(p, row1, PK, 'age', 31);
    p = stagePendingCell(p, row1, PK, 'name', 'Alice');
    expect(pendingCellCount(p)).toBe(1);
    const entry = p.get(pkKeyOf({ id: 1 }, PK))!;
    expect(entry.changes.has('name')).toBe(false);
    expect(entry.changes.get('age')).toBe(31);
  });

  it('二次编辑同格保留首个原值（与原值比较基于首次快照）', () => {
    let p: PendingMap = new Map();
    p = stagePendingCell(p, row1, PK, 'name', 'X');
    p = stagePendingCell(p, row1, PK, 'name', 'Y');
    const entry = p.get(pkKeyOf({ id: 1 }, PK))!;
    expect(entry.changes.get('name')).toBe('Y');
    expect(entry.originals.get('name')).toBe('Alice');
  });

  it('无主键列时不产生暂存', () => {
    const p = stagePendingCell(new Map(), row1, [], 'name', 'X');
    expect(p.size).toBe(0);
  });

  it('NULL 值暂存', () => {
    const p = stagePendingCell(new Map(), row1, PK, 'name', null);
    expect(p.get(pkKeyOf({ id: 1 }, PK))!.changes.get('name')).toBeNull();
  });
});

describe('pendingToUpdates', () => {
  it('导出 batch-mutate 结构', () => {
    let p: PendingMap = new Map();
    p = stagePendingCell(p, row1, PK, 'name', 'X');
    p = stagePendingCell(p, row1, PK, 'age', 31);
    const updates = pendingToUpdates(p);
    expect(updates).toEqual([
      { pk: { id: 1 }, changes: { name: 'X', age: 31 }, originals: { name: 'Alice', age: 30 } },
    ]);
  });
});

describe('pkKeyOf', () => {
  it('复合主键序列化稳定', () => {
    expect(pkKeyOf({ a: 1, b: 'x' }, ['a', 'b'])).toBe(pkKeyOf({ b: 'x', a: 1 }, ['a', 'b']));
    expect(pkKeyOf({ a: 1 }, ['a'])).not.toBe(pkKeyOf({ a: 2 }, ['a']));
  });
});

describe('删除标记（stateToggleDeleteRows）', () => {
  it('标记与取消删除', () => {
    let s = stateToggleDeleteRows(fresh(), [row1, row2], PK, true);
    expect(s.deletedRows.size).toBe(2);
    s = stateToggleDeleteRows(s, [row1], PK, false);
    expect(s.deletedRows.size).toBe(1);
    expect(s.deletedRows.has(pkKeyOf({ id: 2 }, PK))).toBe(true);
  });

  it('重复标记无变化（返回原引用）', () => {
    const s1 = stateToggleDeleteRows(fresh(), [row1], PK, true);
    const s2 = stateToggleDeleteRows(s1, [row1], PK, true);
    expect(s2).toBe(s1);
  });

  it('删除时从原始行 DATA_GRID_ROW_VERSION symbol 提取版本号并保存在草稿', () => {
    const versioned = Object.assign({ id: 2, name: 'Bob' }, { [DATA_GRID_ROW_VERSION]: 'v-2' });
    let s = stateToggleDeleteRows(fresh(), [versioned], PK, true);
    // 之后原始行对象被改动，不应影响已保存的删除草稿
    Object.assign(versioned, { [DATA_GRID_ROW_VERSION]: 'changed' });
    expect(editorMutations(s, PK).deletes).toEqual([{ pk: { id: 2 }, version: 'v-2' }]);
    s = stateToggleDeleteRows(s, [versioned], PK, false);
    expect(editorMutations(s, PK).deletes).toEqual([]);
  });

  it('无版本 symbol 的删除仍导出 pk（不带 version 字段）', () => {
    const s = stateToggleDeleteRows(fresh(), [row2], PK, true);
    const deletes = editorMutations(s, PK).deletes;
    expect(deletes).toEqual([{ pk: { id: 2 } }]);
    expect('version' in deletes[0]).toBe(false);
  });
});

describe('新增行草稿', () => {
  it('添加 / 编辑 / 移除', () => {
    let s = stateAddNewRow(fresh(), 1, { name: 'init' });
    expect(s.newRows).toHaveLength(1);
    s = stateUpdateNewRowCell(s, 1, 'age', 20);
    expect(s.newRows[0].values).toEqual({ name: 'init', age: 20 });
    s = stateRemoveNewRows(s, [1]);
    expect(s.newRows).toHaveLength(0);
  });

  it('等值更新返回原引用', () => {
    const s1 = stateAddNewRow(fresh(), 1, { name: 'x' });
    const s2 = stateUpdateNewRowCell(s1, 1, 'name', 'x');
    expect(s2).toBe(s1);
  });

  it('未设置默认态（undefined）与显式 SQL null 不等价', () => {
    const s0 = stateAddNewRow(fresh(), 1, {});
    const s1 = stateUpdateNewRowCell(s0, 1, 'name', null);
    expect(s1).not.toBe(s0);
    expect(s1.newRows[0].values).toEqual({ name: null });
    // 再次写 null 才是等值
    expect(stateUpdateNewRowCell(s1, 1, 'name', null)).toBe(s1);
    // undefined 表示恢复默认态（移除键）
    const s2 = stateUpdateNewRowCell(s1, 1, 'name', undefined);
    expect(s2.newRows[0].values).toEqual({});
  });
});

describe('stateStageCellsBatch', () => {
  it('批量暂存已有行多列与新增草稿，不覆盖新增草稿未改字段', () => {
    let s = stateAddNewRow(fresh(), 1, { name: 'init', age: 1 });
    s = stateStageCellsBatch(
      s,
      [
        { kind: 'existing', row: row1, columnName: 'name', value: 'X' },
        { kind: 'existing', row: row1, columnName: 'age', value: 31 },
        { kind: 'new', clientId: 1, columnName: 'name', value: 'New' },
        { kind: 'new', clientId: 1, columnName: 'note', value: null },
      ],
      PK,
    );
    const updates = pendingToUpdates(s.pending);
    expect(updates).toEqual([
      { pk: { id: 1 }, changes: { name: 'X', age: 31 }, originals: { name: 'Alice', age: 30 } },
    ]);
    expect(s.newRows[0].values).toEqual({ name: 'New', age: 1, note: null });
  });
});

describe('editorMutations', () => {
  it('导出完整变更集：inserts + updates + deletes', () => {
    let s = fresh();
    s = stateStageCell(s, row1, PK, 'name', 'X');
    s = stateToggleDeleteRows(s, [row2], PK, true);
    s = stateAddNewRow(s, 1, {});
    s = stateUpdateNewRowCell(s, 1, 'name', 'New');
    const m = editorMutations(s, PK);
    expect(m.inserts).toEqual([{ name: 'New' }]);
    expect(m.updates).toHaveLength(1);
    expect(m.updates[0].changes).toEqual({ name: 'X' });
    expect(m.deletes).toEqual([{ pk: { id: 2 } }]);
  });

  it('已标记删除的行剔除其 update 暂存', () => {
    let s = fresh();
    s = stateStageCell(s, row1, PK, 'name', 'X');
    s = stateToggleDeleteRows(s, [row1], PK, true);
    const m = editorMutations(s, PK);
    expect(m.updates).toHaveLength(0);
    expect(m.deletes).toEqual([{ pk: { id: 1 } }]);
  });

  it('{} 全默认新增行进入 inserts；undefined 字段过滤但行保留', () => {
    let s = fresh();
    s = stateAddNewRow(s, 1, {});
    s = stateAddNewRow(s, 2, { name: undefined, age: 20 });
    const m = editorMutations(s, PK);
    expect(m.inserts).toEqual([{}, { age: 20 }]);
  });

  it('显式 SQL null 在 inserts 中保留为 null，与未设置区分', () => {
    let s = fresh();
    s = stateAddNewRow(s, 1, {});
    s = stateUpdateNewRowCell(s, 1, 'name', null);
    expect(editorMutations(s, PK).inserts).toEqual([{ name: null }]);
  });

  it('updates 保有 originals', () => {
    let s = fresh();
    s = stateStageCell(s, row1, PK, 'name', 'X');
    const m = editorMutations(s, PK);
    expect(m.updates).toEqual([{ pk: { id: 1 }, changes: { name: 'X' }, originals: { name: 'Alice' } }]);
  });
});

describe('editorCounts', () => {
  it('分类计数', () => {
    let s = fresh();
    s = stateStageCell(s, row1, PK, 'name', 'X');
    s = stateStageCell(s, row1, PK, 'age', 1);
    s = stateToggleDeleteRows(s, [row2], PK, true);
    s = stateAddNewRow(s, 1, {});
    expect(editorCounts(s)).toEqual({ modified: 2, added: 1, deleted: 1, total: 4 });
    expect(editorCounts(EMPTY_EDITOR_STATE).total).toBe(0);
  });
});
