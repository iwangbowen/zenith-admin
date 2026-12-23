import { useId, type ReactNode } from 'react';
import { SideSheet } from '@douyinfe/semi-ui';
import type { SideSheetReactProps } from '@douyinfe/semi-ui/lib/es/sideSheet';
import { HotkeysProvider } from '@tanstack/react-hotkeys';

export interface AppSideSheetProps extends Omit<SideSheetReactProps, 'children'> {
  readonly children?: ReactNode;
  /**
   * 允许在抽屉独占作用域激活期间继续保持活动的命名 scope（如抽屉自身的页面级快捷键 scope）。
   * 未列出的 scope 仍会被独占作用域暂停。
   */
  readonly allowHotkeyScopes?: readonly string[];
}

/**
 * SideSheet 公共封装：与 AppModal 一致，在可见期间激活独占快捷键作用域，
 * 暂停背景快捷键并让抽屉内控件 / 弹层优先处理键盘输入。
 */
export function AppSideSheet({ visible, children, allowHotkeyScopes, ...rest }: Readonly<AppSideSheetProps>) {
  const id = useId();
  const exclusive = allowHotkeyScopes?.length ? { allow: allowHotkeyScopes } : true;
  return (
    <HotkeysProvider scope={`sidesheet:${id}`} exclusive={exclusive} enabled={Boolean(visible)}>
      <SideSheet visible={visible} {...rest}>
        {children}
      </SideSheet>
    </HotkeysProvider>
  );
}

export default AppSideSheet;
