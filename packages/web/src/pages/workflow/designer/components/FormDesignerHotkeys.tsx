import { useAppHotkeys, useHotkeys } from '@tanstack/react-hotkeys';
import type { WorkflowFormField } from '@zenith/shared/workflow';

interface FormDesignerHotkeysProps {
  undo: () => void;
  redo: () => void;
  selectedKey: string | null;
  selectedKeys: string[];
  flatFields: WorkflowFormField[];
  hasClipboard: boolean;
  copyToClipboard: (key: string) => void;
  pasteFromClipboard: (afterKey?: string | null) => void;
  handleRemove: (key: string) => void;
  batchRemove: () => void;
  scrollToField: (key: string) => void;
  selectOnly: (key: string | null) => void;
  closeMenu: () => void;
}

/** 表单设计器键盘快捷键：在 form-designer 作用域内注册，输入态统一让行 */
export default function FormDesignerHotkeys({
  undo,
  redo,
  selectedKey,
  selectedKeys,
  flatFields,
  hasClipboard,
  copyToClipboard,
  pasteFromClipboard,
  handleRemove,
  batchRemove,
  scrollToField,
  selectOnly,
  closeMenu,
}: Readonly<FormDesignerHotkeysProps>) {
  const appHotkeys = useAppHotkeys();
  const moveSelection = (direction: -1 | 1) => {
    if (!selectedKey) return;
    const keys = flatFields.map((f) => f.key);
    const idx = keys.indexOf(selectedKey);
    if (idx < 0) return;
    const nextKey = keys[direction < 0 ? Math.max(0, idx - 1) : Math.min(keys.length - 1, idx + 1)];
    if (nextKey !== selectedKey) {
      selectOnly(nextKey);
      scrollToField(nextKey);
    }
  };

  useHotkeys(
    [
      { hotkey: appHotkeys['formDesigner.undo'], callback: undo },
      { hotkey: appHotkeys['formDesigner.redo'], callback: redo },
      {
        hotkey: appHotkeys['formDesigner.copy'],
        callback: (event) => {
          if (!selectedKey || window.getSelection()?.toString()) return;
          event.preventDefault();
          copyToClipboard(selectedKey);
        },
        // 有文本选区时不拦截浏览器复制，因此只在真正执行动作时手动 preventDefault
        options: { enabled: !!selectedKey, preventDefault: false, stopPropagation: false },
      },
      {
        hotkey: appHotkeys['formDesigner.paste'],
        callback: (event) => {
          if (!hasClipboard) return;
          event.preventDefault();
          pasteFromClipboard(selectedKey);
        },
        options: { enabled: hasClipboard, preventDefault: false, stopPropagation: false },
      },
      {
        hotkey: appHotkeys['formDesigner.delete'],
        callback: () => {
          if (!selectedKey) return;
          if (selectedKeys.length > 1) batchRemove();
          else handleRemove(selectedKey);
        },
        options: { enabled: !!selectedKey },
      },
      {
        hotkey: appHotkeys['formDesigner.prevField'],
        callback: () => moveSelection(-1),
        options: { enabled: !!selectedKey },
      },
      {
        hotkey: appHotkeys['formDesigner.nextField'],
        callback: () => moveSelection(1),
        options: { enabled: !!selectedKey },
      },
      {
        hotkey: appHotkeys['formDesigner.clearSelection'],
        callback: () => {
          closeMenu();
          selectOnly(null);
        },
        options: { preventDefault: false, stopPropagation: false },
      },
    ],
    { ignoreInputs: true },
  );
  return null;
}
