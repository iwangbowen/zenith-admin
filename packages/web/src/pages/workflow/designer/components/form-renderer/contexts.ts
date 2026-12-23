import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';

type FormValues = Record<string, unknown>;

export function createFormValuesStore(initial: FormValues) {
  let values = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => values,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update: (next: FormValues) => {
      if (next === values) return;
      values = next;
      for (const listener of listeners) listener();
    },
  };
}

export const ValuesContext = createContext(createFormValuesStore({}));

export function useFormValue(key: string): unknown {
  const store = useContext(ValuesContext);
  const select = useCallback(() => store.getSnapshot()[key], [store, key]);
  return useSyncExternalStore(store.subscribe, select, select);
}

/** Preserve the previous snapshot when every field read by the caller is unchanged. */
export function useFormValues(keys?: readonly string[]): FormValues {
  const store = useContext(ValuesContext);
  const select = useMemo(() => {
    if (!keys) return store.getSnapshot;
    let source: FormValues | undefined;
    let selected: FormValues = {};
    return () => {
      const next = store.getSnapshot();
      if (source === next) return selected;
      source = next;
      if (keys.some((key) => !Object.is(selected[key], next[key]))) {
        selected = Object.fromEntries(keys.map((key) => [key, next[key]]));
      }
      return selected;
    };
  }, [keys, store]);
  return useSyncExternalStore(store.subscribe, select, select);
}
/** 真实流程实例的编号，不从可编辑表单值或默认值推导。 */
export const InstanceSerialNoContext = createContext<string | null | undefined>(undefined);
/** 查看态文本化开关（由 WorkflowFormRenderer 的 readOnlyAsText 提供，深层字段经 context 读取） */
export const ReadOnlyTextContext = createContext(false);
/** 工作流使用带证据的签名协议；报表填报使用其领域约定的 PNG 图片字符串。 */
export const SignatureModeContext = createContext<'workflow' | 'image'>('workflow');

/** Existing workflow uploads inherit the authorized instance tenant. */
export const AttachmentInstanceContext = createContext<number | undefined>(undefined);

export const AttachmentModeContext = createContext<'workflow' | 'public'>('workflow');
/** File preview presentation inherited by dynamic workflow form attachments. */
export const FilePreviewPresentationContext = createContext<'modal' | 'fullscreen'>('modal');
/** Mobile camera capture hint inherited by dynamic workflow form attachments. */
export const FileCaptureContext = createContext<'environment' | 'user' | undefined>(undefined);
