import { useId, type ReactNode } from 'react';
import { HotkeysProvider } from '@tanstack/react-hotkeys';

interface ExclusiveHotkeyScopeProps {
  readonly enabled?: boolean;
  /** 允许在独占作用域激活期间继续保持活动的其他 scope 名称 */
  readonly allow?: readonly string[];
  readonly children: ReactNode;
}

/**
 * 为直接使用 Semi Modal / confirm 等浮层提供独占快捷键作用域：
 * 挂载且启用时暂停背景快捷键，卸载或关闭后自动恢复。
 */
export function ExclusiveHotkeyScope({ enabled = true, allow, children }: Readonly<ExclusiveHotkeyScopeProps>) {
  const id = useId();
  const scope = `overlay:${id}`;
  return (
    <HotkeysProvider
      scope={scope}
      enabled={enabled}
      exclusive={allow ? { allow } : true}
    >
      {children}
    </HotkeysProvider>
  );
}

export default ExclusiveHotkeyScope;
