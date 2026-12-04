import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { usePreferences } from './usePreferences';

interface UseHeaderPopupTriggerOptions {
  visible: boolean;
  setVisible: Dispatch<SetStateAction<boolean>>;
  onOpen?: () => void;
  hoverDelays?: { enter: number; leave: number };
}

/**
 * 顶栏右上角 Dropdown / Popover 触发桥接：
 * - Semi Tooltip 仅在挂载时按 trigger 绑定事件，切换触发偏好时通过 popupKey 重挂实例；
 * - Semi 的 trigger="click" 再次点击触发器不会收起，点击模式走 trigger="custom" 自行切换显隐。
 */
export function useHeaderPopupTrigger({
  visible,
  setVisible,
  onOpen,
  hoverDelays,
}: Readonly<UseHeaderPopupTriggerOptions>) {
  const { preferences } = usePreferences();
  const mode = preferences.headerDropdownTrigger ?? 'click';
  const isClick = mode === 'click';

  useEffect(() => {
    setVisible(false);
  }, [mode, setVisible]);

  const popupProps = isClick
    ? {
        trigger: 'custom' as const,
        visible,
        onVisibleChange: (next: boolean) => {
          if (!next) setVisible(false);
        },
        onClickOutSide: () => setVisible(false),
        onEscKeyDown: () => setVisible(false),
      }
    : {
        trigger: 'hover' as const,
        visible,
        onVisibleChange: (next: boolean) => {
          setVisible(next);
          if (next) onOpen?.();
        },
        ...(hoverDelays ? { mouseEnterDelay: hoverDelays.enter, mouseLeaveDelay: hoverDelays.leave } : {}),
      };

  const triggerProps = isClick
    ? {
        onClick: () => {
          const next = !visible;
          setVisible(next);
          if (next) onOpen?.();
        },
      }
    : {};

  return { popupKey: mode, popupProps, triggerProps, tooltipEnabled: isClick && !visible };
}
