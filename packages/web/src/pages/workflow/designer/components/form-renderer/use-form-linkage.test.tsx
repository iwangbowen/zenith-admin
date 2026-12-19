import { act, renderHook } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form';
import type { WorkflowFormField } from '@zenith/shared/workflow';
import { useFormLinkage } from './use-form-linkage';
import { createFormValuesStore, useFormValues, ValuesContext } from './contexts';

vi.mock('@/hooks/queries/workflow-designer', () => ({ fetchWorkflowDataSourceRecord: vi.fn() }));
const fields: WorkflowFormField[] = [
  { key: 'amount', type: 'amount', label: '金额', defaultValue: 100 },
  { key: 'total', type: 'formula', label: '合计', formula: '{amount} * 2' },
];

describe('form linkage initialization and submitted snapshots', () => {
  it('reuses a field snapshot when unrelated values change', () => {
    const store = createFormValuesStore({ amount: 10, note: 'first' });
    const keys = ['amount'];
    const { result } = renderHook(() => useFormValues(keys), {
      wrapper: ({ children }: PropsWithChildren) => <ValuesContext.Provider value={store}>{children}</ValuesContext.Provider>,
    });
    const snapshot = result.current;
    act(() => store.update({ amount: 10, note: 'second' }));
    expect(result.current).toBe(snapshot);
    act(() => store.update({ amount: 12, note: 'second' }));
    expect(result.current).toEqual({ amount: 12 });
  });
  it('normalizes mounted values and sends the same derived value to the form and consumer', () => {
    const setValue = vi.fn();
    const onValueChange = vi.fn();
    const { result } = renderHook(() => useFormLinkage({ fields, all: fields,
      initValues: { amount: 80, total: 0 }, formApiRef: { current: { setValue } as unknown as FormApi }, onValueChange,
    }));
    expect(result.current.enrichedInitValues).toEqual({ amount: 80, total: 160 });
    act(() => result.current.handleValueChange({ amount: 90, total: 160 }));
    expect(setValue).toHaveBeenCalledWith('total', 180);
    expect(onValueChange).toHaveBeenLastCalledWith({ amount: 90, total: 180 });
  });

  it('recalculates the submitted formula value after the editable fields reset', () => {
    const setValue = vi.fn();
    const getValues = () => ({ amount: 100, total: 180 });
    const { result } = renderHook(() => useFormLinkage({ fields, all: fields,
      formApiRef: { current: { getValues, setValue } as unknown as FormApi },
    }));
    act(() => result.current.handleValueChange({ amount: 90, total: 200 }));
    setValue.mockClear();

    act(() => result.current.handleReset());

    expect(setValue).toHaveBeenCalledExactlyOnceWith('total', 200);
    expect(result.current.valuesStore.getSnapshot()).toEqual({ amount: 100, total: 200 });
  });

  it('does not recalculate or overwrite stored formula values in read-only views', () => {
    const setValue = vi.fn();
    const snapshot = { amount: 80, total: 123 };
    const { result } = renderHook(() => useFormLinkage({ fields, all: fields, initValues: snapshot,
      readOnly: true, formApiRef: { current: { setValue } as unknown as FormApi },
    }));
    expect(result.current.enrichedInitValues).toEqual({ amount: 80, total: 123 });
    act(() => result.current.handleValueChange(snapshot));
    expect(result.current.valuesStore.getSnapshot()).toEqual(snapshot);
    expect(snapshot).toEqual({ amount: 80, total: 123 });
    expect(setValue).not.toHaveBeenCalled();
  });

  it('recalculates a changed formula definition after an unrelated edit', () => {
    const setValue = vi.fn();
    const { result, rerender } = renderHook(({ definition }: { definition: WorkflowFormField[] }) => useFormLinkage({
      fields: definition, all: definition, formApiRef: { current: { setValue } as unknown as FormApi },
    }), { initialProps: { definition: fields } });
    rerender({ definition: [fields[0], { ...fields[1], formula: '{amount} * 3' }] });
    act(() => result.current.handleValueChange({ amount: 100, total: 200, note: 'unrelated' }));
    expect(setValue).toHaveBeenCalledExactlyOnceWith('total', 300);
  });

  it('writes each changed formula once when the form synchronously echoes writes', () => {
    const all: WorkflowFormField[] = [...fields, { key: 'third', type: 'formula', label: '三倍', formula: '{amount} * 3' }];
    const onValueChange = vi.fn();
    const setValue = vi.fn<(key: string, value: unknown) => void>();
    const { result } = renderHook(() => useFormLinkage({ fields: all, all,
      formApiRef: { current: { setValue } as unknown as FormApi }, onValueChange,
    }));
    let raw: Record<string, unknown> = { amount: 90, total: 200, third: 300 };
    setValue.mockImplementation((key, value) => {
      raw = { ...raw, [key]: value };
      result.current.handleValueChange(raw);
    });

    act(() => result.current.handleValueChange(raw));

    expect(setValue.mock.calls).toEqual([['total', 180], ['third', 270]]);
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith({ amount: 90, total: 180, third: 270 });
  });

  it('updates a dense group of formulas through one form write', () => {
    const formulas: WorkflowFormField[] = Array.from({ length: 10 }, (_, i) => ({ key: `result${i}`, type: 'formula', label: `结果 ${i}`, formula: `{amount} + ${i}` }));
    const all = [fields[0], ...formulas];
    const setValue = vi.fn();
    const setValues = vi.fn<(values: Record<string, unknown>) => void>();
    const onValueChange = vi.fn();
    const { result } = renderHook(() => useFormLinkage({ fields: all, all,
      formApiRef: { current: { setValue, setValues } as unknown as FormApi }, onValueChange,
    }));
    setValues.mockImplementation(values => result.current.handleValueChange(values));

    act(() => result.current.handleValueChange({ ...result.current.enrichedInitValues, amount: 1 }));

    expect(setValue).not.toHaveBeenCalled();
    expect(setValues).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ amount: 1, result0: 1, result9: 10 }), { isOverride: true });
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith(result.current.valuesStore.getSnapshot());
  });

  it('preserves the identity of rows without serial values during linkage', () => {
    const all: WorkflowFormField[] = [{ key: 'lines', type: 'detail', label: '明细', children: [
      { key: 'serial', type: 'serialNumber', label: '编号' },
      { key: 'amount', type: 'amount', label: '金额' },
    ] }];
    const setValue = vi.fn();
    const { result } = renderHook(() => useFormLinkage({ fields: all, all,
      formApiRef: { current: { setValue } as unknown as FormApi },
    }));

    const lines = [{ amount: 10 }];
    act(() => result.current.handleValueChange({ lines }));
    expect(setValue).not.toHaveBeenCalled();
    expect(result.current.valuesStore.getSnapshot().lines).toBe(lines);
    const linesWithSerial = [{ amount: 10, serial: 'SERIAL' }];
    act(() => result.current.handleValueChange({ lines: linesWithSerial }));
    expect(setValue).toHaveBeenCalledExactlyOnceWith('lines', lines);
    expect(linesWithSerial[0].serial).toBe('SERIAL');
  });
});
