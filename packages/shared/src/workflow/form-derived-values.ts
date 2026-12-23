import dayjs from 'dayjs';
import { evalFormula, workflowFormulaUsesClock } from './formula';
import type { WorkflowFormField } from './types';

type Values = Record<string, unknown>;

/** 布局容器共享父级值空间；明细行保留独立值空间。 */
function fieldsInScope(fields: WorkflowFormField[]): WorkflowFormField[] {
  const out: WorkflowFormField[] = [];
  for (const field of fields) {
    out.push(field);
    if (field.type === 'row') {
      for (const column of field.columns ?? []) out.push(...fieldsInScope(column.fields));
    } else if (field.type === 'tabs' || field.type === 'steps') {
      for (const pane of field.panes ?? []) out.push(...fieldsInScope(pane.fields));
    } else if (field.type === 'group') {
      out.push(...fieldsInScope(field.children ?? []));
    }
  }
  return out;
}

function derivedDayValue(range: unknown): number | undefined {
  if (!Array.isArray(range) || range.length !== 2 || !range[0] || !range[1]) return undefined;
  const start = dayjs(range[0] as string | Date);
  const end = dayjs(range[1] as string | Date);
  if (!start.isValid() || !end.isValid() || end.isBefore(start, 'day')) return undefined;
  return end.diff(start, 'day') + 1;
}

/** 公式引用的字段 key（只取根 key，忽略明细列后缀） */
function formulaRefKeys(formula: string): string[] {
  return [...formula.matchAll(/\{([^}]+)\}/g)].map((m) => m[1].trim().split('.', 1)[0].split('[', 1)[0]);
}

interface DerivedScope {
  byKey: Map<string, WorkflowFormField>;
  formulas: Map<string, string[]>;
  details: Map<string, DerivedScope>;
  targets: string[];
  dependents: Map<string, Set<string>>;
  clockTargets: Set<string>;
  cyclic: boolean;
}

function compileScope(fields: WorkflowFormField[], detailRow: boolean, trackChanges = false): DerivedScope {
  const scope: DerivedScope = {
    byKey: new Map(),
    formulas: new Map(),
    details: new Map(),
    targets: [],
    dependents: new Map(),
    clockTargets: new Set(),
    cyclic: false,
  };
  const dependencies = new Map<string, string[]>();
  for (const field of fieldsInScope(fields)) scope.byKey.set(field.key, field);
  for (const field of scope.byKey.values()) {
    if (field.type === 'detail') scope.details.set(field.key, compileScope(field.children ?? [], true, trackChanges));
    if ((field.type === 'formula' || detailRow) && field.formula?.trim())
      scope.formulas.set(field.key, formulaRefKeys(field.formula));
    if (!scope.details.has(field.key) && !scope.formulas.has(field.key) && !field.daysFromKey) continue;
    scope.targets.push(field.key);
    if (!trackChanges) continue;
    if (
      scope.details.get(field.key)?.clockTargets.size ||
      (field.formula && scope.formulas.has(field.key) && workflowFormulaUsesClock(field.formula))
    ) {
      scope.clockTargets.add(field.key);
    }
    const refs = [...(scope.formulas.get(field.key) ?? [])];
    if (field.daysFromKey) refs.push(field.daysFromKey);
    dependencies.set(field.key, refs);
    for (const key of [field.key, ...refs]) {
      let targets = scope.dependents.get(key);
      if (!targets) scope.dependents.set(key, (targets = new Set()));
      targets.add(field.key);
    }
  }
  const active = new Set<string>();
  const visited = new Set<string>();
  const hasCycle = (key: string): boolean => {
    if (active.has(key)) return true;
    if (visited.has(key)) return false;
    const refs = dependencies.get(key);
    if (!refs) return false;
    active.add(key);
    const cyclic = refs.some(hasCycle);
    active.delete(key);
    visited.add(key);
    return cyclic;
  };
  scope.cyclic = trackChanges && scope.targets.some(hasCycle);
  return scope;
}

/** Reuse the dependency graph and optionally evaluate changes against a previously normalized value snapshot. */
export function createWorkflowDerivedValueComputer(
  fields: WorkflowFormField[],
): (values: Values, previous?: Values) => Values {
  const scope = compileScope(fields, false, true);
  return (values, previous) => computeScope(scope, values, previous);
}

const NUMERIC_FIELD_TYPES = new Set(['number', 'amount', 'formula']);

/**
 * 把「公式引用的数值型字段」里的空白值视为 0（Excel 语义）的副本。
 *
 * 必要性：`{交通费}+{住宿费}+{补贴}` 中任一可选金额留空会让整个和式变成空值，
 * 依赖它的分级条件静默不成立（漏审批）。只替换数值型引用，日期 / 文本字段的空白
 * 保持原样，避免 `DATEDIF(空白, ...)` 之类被误算成 1970 年。
 * 无需替换时返回 null，让调用方跳过第二次求值。
 */
function withNumericBlanksAsZero(values: Values, keys: string[], byKey: Map<string, WorkflowFormField>): Values | null {
  let next: Values | null = null;
  for (const key of keys) {
    const field = byKey.get(key);
    if (!field || !NUMERIC_FIELD_TYPES.has(field.type)) continue;
    const value = values[key];
    if (value === undefined || value === null || value === '') {
      if (!next) next = { ...values };
      next[key] = 0;
    }
  }
  return next;
}

/**
 * 归一可编辑表单的派生值。按依赖计算日期天数、行内公式、明细聚合与公式链，
 * 不依赖字段排列或 Form 的事件时序；循环依赖和无效表达式清空旧结果。
 * 引用到留空的数值字段时按 0 参与运算（Excel 语义），避免部分留空使整式失效。
 * 查看已提交快照时不得调用，避免改写历史展示值。
 */
export function computeWorkflowDerivedValues(fields: WorkflowFormField[], values: Values): Values {
  return computeScope(compileScope(fields, false), values);
}

function changedTargets(scope: DerivedScope, values: Values, previous: Values): Set<string> {
  const affected = new Set(scope.clockTargets);
  for (const key of scope.dependents.keys()) {
    if (!Object.is(values[key], previous[key])) affected.add(key);
  }
  for (const key of affected) {
    for (const target of scope.dependents.get(key) ?? []) affected.add(target);
  }
  return affected;
}

function computeScope(scope: DerivedScope, values: Values, previous?: Values): Values {
  const { byKey, formulas, details, targets } = scope;
  const affected = previous && !scope.cyclic ? changedTargets(scope, values, previous) : undefined;
  if (affected?.size === 0) return values;
  let next = values;
  const write = (key: string, value: unknown) => {
    if (Object.is(next[key], value)) return;
    if (next === values) next = { ...values };
    next[key] = value;
  };
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const cyclic = new Set<string>();
  const compute = (key: string): void => {
    if (affected && !affected.has(key)) return;
    if (visited.has(key)) return;
    const field = byKey.get(key);
    if (!field) return;
    if (visiting.has(key)) {
      for (const pending of visiting) cyclic.add(pending);
      return;
    }
    visiting.add(key);
    const detail = details.get(key);
    const refKeys = formulas.get(key);
    if (detail && Array.isArray(next[key])) {
      const rows = next[key] as unknown[];
      const previousRows = previous?.[key];
      const computed = rows.map((row, index) => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
        const oldRow: unknown = Array.isArray(previousRows) ? previousRows[index] : undefined;
        if (row === oldRow && detail.clockTargets.size === 0) return row;
        const oldValues =
          oldRow && typeof oldRow === 'object' && !Array.isArray(oldRow) ? (oldRow as Values) : undefined;
        return computeScope(detail, row as Values, oldValues);
      });
      if (computed.some((row, index) => row !== rows[index])) write(key, computed);
    } else if (field.daysFromKey && (field.type === 'number' || field.type === 'amount')) {
      compute(field.daysFromKey);
      write(key, derivedDayValue(next[field.daysFromKey]));
    } else if (field.formula && refKeys) {
      for (const refKey of refKeys) compute(refKey);
      let value = cyclic.has(key) ? null : evalFormula(field.formula, next, field.precision ?? 2);
      if (value === null && !cyclic.has(key)) {
        // 整式因留空的数值字段变成空值时按 0 重算一次（只补引用的数值字段）
        const filled = withNumericBlanksAsZero(next, refKeys, byKey);
        if (filled) value = evalFormula(field.formula, filled, field.precision ?? 2);
      }
      write(key, value ?? undefined);
    }
    visiting.delete(key);
    visited.add(key);
  };
  for (const key of targets) compute(key);
  return next;
}

/** 静态默认值与外部初值合并后计算；默认值公式只填空字段，派生字段总是重算。 */
export function initializeWorkflowFormValues(fields: WorkflowFormField[], values: Values = {}): Values {
  const scoped = fieldsInScope(fields);
  const next: Values = {};
  for (const field of scoped) {
    if (field.defaultValue !== undefined) next[field.key] = field.defaultValue;
    else if (field.type === 'switch') next[field.key] = false;
    else if (field.type === 'rate') next[field.key] = 0;
  }
  Object.assign(next, values);
  for (const field of scoped) {
    if (
      !field.defaultFormula?.trim() ||
      (next[field.key] !== undefined && next[field.key] !== null && next[field.key] !== '')
    )
      continue;
    const value = evalFormula(field.defaultFormula, next, field.precision ?? 2);
    if (value !== null) next[field.key] = value;
  }
  return computeWorkflowDerivedValues(fields, next);
}
