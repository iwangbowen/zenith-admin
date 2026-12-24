import { useState, type Dispatch, type SetStateAction } from 'react';

/** 详情归属于一个页面页签。离开时清空选中，返回时不会恢复旧抽屉。 */
export function useTabScopedSelection<T>(
  activeTab: string,
  ownerTab: string,
): [T | undefined, Dispatch<SetStateAction<T | undefined>>] {
  const isActive = activeTab === ownerTab;
  const [wasActive, setWasActive] = useState(isActive);
  const [selection, setSelection] = useState<T>();
  if (wasActive !== isActive) {
    setWasActive(isActive);
    if (!isActive) setSelection(undefined);
  }
  return [isActive ? selection : undefined, setSelection];
}
