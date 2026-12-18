import { useId, type ReactNode } from 'react';
import { SideSheet } from '@douyinfe/semi-ui';
import type { SideSheetReactProps } from '@douyinfe/semi-ui/lib/es/sideSheet';
import { HotkeysProvider } from '@tanstack/react-hotkeys';

export interface AppSideSheetProps extends Omit<SideSheetReactProps, 'children'> {
  readonly children?: ReactNode;
}

/**
 * SideSheet 公共封装：与 AppModal 一致，在可见期间激活独占快捷键作用域，
 * 暂停背景快捷键并让抽屉内控件 / 弹层优先处理键盘输入。
 */
export function AppSideSheet({ visible, children, ...rest }: Readonly<AppSideSheetProps>) {
  const id = useId();
  return (
    <HotkeysProvider scope={`sidesheet:${id}`} exclusive enabled={Boolean(visible)}>
      <SideSheet visible={visible} {...rest}>{children}</SideSheet>
    </HotkeysProvider>
  );
}

export default AppSideSheet;
