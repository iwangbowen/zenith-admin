/** 列状态持久化（列宽/显隐）叶子模块：原 DataGrid.tsx 内嵌，localStorage 键前缀 dg: 不变。 */
export interface StoredColState {
  widths?: Record<string, number>;
  hidden?: string[];
}

export function loadStored(storageKey?: string): StoredColState | null {
  if (!storageKey) return null;
  try {
    const raw = localStorage.getItem(`dg:${storageKey}`);
    if (!raw) return null;
    return JSON.parse(raw) as StoredColState;
  } catch {
    return null;
  }
}

export function clearStored(storageKey?: string): void {
  if (!storageKey) return;
  try {
    localStorage.removeItem(`dg:${storageKey}`);
  } catch {
    // localStorage 不可用时静默忽略
  }
}

export function saveStored(storageKey: string | undefined, state: StoredColState): void {
  if (!storageKey) return;
  try {
    localStorage.setItem(`dg:${storageKey}`, JSON.stringify(state));
  } catch {
    // localStorage 不可用时静默忽略
  }
}
