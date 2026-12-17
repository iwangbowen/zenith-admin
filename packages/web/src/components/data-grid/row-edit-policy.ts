import type { DataGridColumn } from './types';

/** 生成列 / identity always / 显式只读列：任何行（含新增草稿）都禁止输入 */
export function isHardReadOnlyColumn(col: DataGridColumn): boolean {
  return Boolean(col.readOnly || col.generated || col.identity === 'always');
}

/** 新增行是否允许输入该列（主键在新增行可填，除非被标记为只读/生成/identity always） */
export function isNewRowColumnInputAllowed(col: DataGridColumn): boolean {
  return !isHardReadOnlyColumn(col);
}
