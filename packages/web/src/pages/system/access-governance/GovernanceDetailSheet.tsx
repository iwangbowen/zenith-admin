import { type ReactNode } from 'react';
import { SideSheet } from '@douyinfe/semi-ui';

/** 只读详情抽屉壳：查看详情统一走它，避免每个 Tab 重复 SideSheet 样板 */
export function DetailSheet({
  title,
  visible,
  onClose,
  width,
  children,
}: {
  readonly title: string;
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly width: number;
  readonly children: ReactNode;
}) {
  return (
    <SideSheet title={title} visible={visible} onCancel={onClose} width={width} closeOnEsc footer={null}>
      {children}
    </SideSheet>
  );
}
