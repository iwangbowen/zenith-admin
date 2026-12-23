/**
 * 表单联动：共享派生值计算、select 级联收敛、联动赋值与远程数据源回填。
 */
import { useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Toast } from '@douyinfe/semi-ui';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form';
import type { WorkflowFormField } from '@zenith/shared/workflow';
import {
  createWorkflowDerivedValueComputer,
  initializeWorkflowFormValues,
  stripWorkflowSerialNumberValues,
} from '@zenith/shared/workflow';
import { fetchWorkflowDataSourceRecord } from '@/hooks/queries/workflow-designer';
import { getCascadeAllowedOptions } from './field-utils';
import { createFormValuesStore } from './contexts';

type Values = Record<string, unknown>;

/** 级联：父值变化后过滤已失效的子值 */
function syncCascadeFields(api: FormApi, cascadeFields: WorkflowFormField[], next: Values) {
  for (const f of cascadeFields) {
    if (!f.optionsFrom) continue;
    const allowed = getCascadeAllowedOptions(f, next);
    const cur = next[f.key];
    if (cur === undefined || cur === null || cur === '') continue;
    if (Array.isArray(cur)) {
      const filtered = cur.filter((v) => allowed.includes(String(v)));
      if (filtered.length !== cur.length) {
        api.setValue(f.key, filtered);
        Toast.info(`${f.label}已按父字段选项自动调整`);
      }
    } else if (typeof cur === 'string' && !allowed.includes(cur)) {
      api.setValue(f.key, undefined);
      Toast.info(`${f.label}已清空，当前父字段下该选项不可用`);
    }
  }
}

interface UseFormLinkageOptions {
  fields: WorkflowFormField[];
  /** 平铺后的全部字段（含容器内子字段） */
  all: WorkflowFormField[];
  initValues?: Values;
  readOnly?: boolean;
  formApiRef: RefObject<FormApi | null>;
  onValueChange?: (values: Values) => void;
}

export function useFormLinkage({
  fields,
  all,
  initValues,
  readOnly,
  formApiRef,
  onValueChange,
}: UseFormLinkageOptions) {
  const [enrichedInitValues] = useState<Values>(() =>
    stripWorkflowSerialNumberValues(
      fields,
      readOnly ? (initValues ?? {}) : initializeWorkflowFormValues(fields, initValues),
    ),
  );

  const [valuesStore] = useState(() => createFormValuesStore(enrichedInitValues));
  const applyingDerivedValues = useRef(false);

  const cascadeFields = useMemo(() => all.filter((f) => f.optionsFrom), [all]);
  const autoFillFields = useMemo(() => all.filter((f) => f.autoFill && f.autoFill.targets.length > 0), [all]);
  const computeDerivedValues = useMemo(() => createWorkflowDerivedValueComputer(fields), [fields]);
  const previousComputer = useRef(readOnly ? undefined : computeDerivedValues);

  // 数据源记录回填：选中值期间变化则丢弃结果，失败静默
  const fillFromDataSourceRecord = async (f: WorkflowFormField, value: string) => {
    const map = f.autoFill?.dataSourceFieldMap;
    if (!f.dataSourceId || !map) return;
    try {
      const record = await fetchWorkflowDataSourceRecord(f.dataSourceId, value);
      const api = formApiRef.current;
      if (!api || !record) return;
      if (String(valuesStore.getSnapshot()[f.key] ?? '') !== value) return;
      for (const targetKey of f.autoFill?.targets ?? []) {
        const sourceField = map[targetKey];
        if (!sourceField) continue;
        const raw = record[sourceField];
        if (raw === undefined) continue;
        const tf = all.find((x) => x.key === targetKey);
        let val: unknown = raw;
        if (tf && (tf.type === 'number' || tf.type === 'amount')) {
          val = raw === '' || raw === null ? undefined : Number(raw);
        } else if (raw !== null && typeof raw === 'object') {
          val = JSON.stringify(raw);
        } else if (raw === null) {
          val = undefined;
        }
        api.setValue(targetKey, val);
      }
    } catch {
      /* 数据源不可用时静默，不阻塞填写 */
    }
  };

  // 联动赋值：源字段选项变化时自动填充目标字段
  const syncAutoFillFields = (api: FormApi, next: Values, prev: Values) => {
    for (const f of autoFillFields) {
      if (!f.autoFill) continue;
      if (next[f.key] === prev[f.key]) continue;
      const optKey = next[f.key];
      if (optKey === undefined || optKey === null) continue;
      // 远程数据源模式：按选中记录回填映射字段（异步，含竞态防护）
      if (f.dataSourceId && f.autoFill.dataSourceFieldMap && Object.keys(f.autoFill.dataSourceFieldMap).length > 0) {
        void fillFromDataSourceRecord(f, String(optKey));
        continue;
      }
      const fillMap = f.autoFill.byOption[String(optKey)];
      if (!fillMap) continue;
      for (const targetKey of f.autoFill.targets) {
        const raw = fillMap[targetKey];
        if (raw === undefined) continue;
        const tf = all.find((x) => x.key === targetKey);
        const val = tf && (tf.type === 'number' || tf.type === 'amount') ? (raw === '' ? undefined : Number(raw)) : raw;
        api.setValue(targetKey, val);
      }
    }
  };

  const syncFormValues = (raw: Values, reset = false) => {
    // Semi Form synchronously calls onValueChange for each programmatic write.
    if (applyingDerivedValues.current) return;
    const prev = valuesStore.getSnapshot();
    const compute = readOnly ? undefined : computeDerivedValues;
    const next = stripWorkflowSerialNumberValues(
      fields,
      compute ? compute(raw, compute === previousComputer.current ? prev : undefined) : raw,
    );
    previousComputer.current = compute;
    valuesStore.update(next);
    const api = formApiRef.current;
    if (api && !readOnly) {
      applyingDerivedValues.current = true;
      try {
        const changed = Object.entries(next).filter(([key, value]) => !Object.is(raw[key], value));
        // Semi emits one update for setValues, but visits every mounted field. Use it for dense formula writes.
        if (changed.length >= 8 && changed.length * 4 >= all.length) api.setValues(next, { isOverride: true });
        else for (const [key, value] of changed) api.setValue(key, value);
      } finally {
        applyingDerivedValues.current = false;
      }
      if (!reset) {
        syncCascadeFields(api, cascadeFields, next);
        syncAutoFillFields(api, next, prev);
      }
    }
    onValueChange?.(next);
  };

  return {
    enrichedInitValues,
    valuesStore,
    handleValueChange: (raw: Values) => syncFormValues(raw),
    handleReset: () => {
      // Semi resets its registered fields before this callback. Refresh their derived results as well.
      const api = formApiRef.current;
      if (api) syncFormValues(api.getValues(), true);
    },
  };
}
