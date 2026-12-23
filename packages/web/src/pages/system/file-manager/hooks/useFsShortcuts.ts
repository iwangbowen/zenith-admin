/**
 * 文件管理快捷键：全选 / 复制 / 剪切 / 粘贴 / 删除 / 重命名 / 打开预览 /
 * 返回上级 / 路径直达 / 清除选择。
 *
 * 统一由 TanStack Hotkeys 注册：输入态统一让行（`ignoreInputs: true`）、
 * 浮层打开时整体停用，跨平台 `Mod` 与非拉丁键盘布局由库处理。
 */
import { useAppHotkeys, useHotkeys } from '@tanstack/react-hotkeys';
import { Toast } from '@douyinfe/semi-ui';
import { confirmDelete } from '@/utils/confirm';
import type { ClipOp, FmDialogState, FsEntry } from '../types';

export interface ShortcutContext {
  selectedPaths: Set<string>;
  filteredEntries: FsEntry[];
  clipboard: { paths: string[]; op: ClipOp } | null;
  anyOverlayOpen: boolean;
  currentPath: string;
}

export interface ShortcutHandlers {
  setSelectedPaths: (paths: Set<string>) => void;
  setClipboard: (clip: { paths: string[]; op: ClipOp } | null) => void;
  setDialog: (dialog: FmDialogState) => void;
  handlePaste: () => Promise<void>;
  handleDelete: (paths: string[]) => Promise<void>;
  handlePreview: (entry: FsEntry) => Promise<void>;
  navigateTo: (path: string) => Promise<void>;
  goUp: () => void;
  startPathEdit: () => void;
}

export function useFsShortcuts(ctx: ShortcutContext, handlers: ShortcutHandlers) {
  const appHotkeys = useAppHotkeys();
  const selEntries = ctx.filteredEntries.filter((en) => ctx.selectedPaths.has(en.path));
  const active = !ctx.anyOverlayOpen;

  useHotkeys(
    [
      {
        hotkey: appHotkeys['fileManager.selectAll'],
        callback: () => handlers.setSelectedPaths(new Set(ctx.filteredEntries.map((en) => en.path))),
        options: { enabled: active },
      },
      {
        hotkey: appHotkeys['fileManager.copy'],
        callback: () => {
          handlers.setClipboard({ paths: selEntries.map((en) => en.path), op: 'copy' });
          Toast.info({ content: `已复制 ${selEntries.length} 项`, duration: 1 });
        },
        options: { enabled: active && selEntries.length > 0 },
      },
      {
        hotkey: appHotkeys['fileManager.cut'],
        callback: () => {
          handlers.setClipboard({ paths: selEntries.map((en) => en.path), op: 'cut' });
          Toast.info({ content: `已剪切 ${selEntries.length} 项`, duration: 1 });
        },
        options: { enabled: active && selEntries.length > 0 },
      },
      {
        hotkey: appHotkeys['fileManager.paste'],
        callback: () => {
          void handlers.handlePaste();
        },
        options: { enabled: active && ctx.clipboard != null },
      },
      {
        hotkey: appHotkeys['fileManager.delete'],
        callback: () => {
          confirmDelete({
            title: `确定删除选中的 ${selEntries.length} 项吗？`,
            content:
              selEntries
                .slice(0, 5)
                .map((en) => en.name)
                .join('、') + (selEntries.length > 5 ? ` 等 ${selEntries.length} 项` : ''),
            onOk: () => handlers.handleDelete(selEntries.map((en) => en.path)),
          });
        },
        options: { enabled: active && selEntries.length > 0 },
      },
      {
        hotkey: appHotkeys['fileManager.rename'],
        callback: () => handlers.setDialog({ mode: 'rename', entry: selEntries[0], value: selEntries[0].name }),
        options: { enabled: active && selEntries.length === 1 },
      },
      {
        hotkey: appHotkeys['fileManager.open'],
        callback: () => {
          const en = selEntries[0];
          if (en.type === 'dir') void handlers.navigateTo(en.path);
          else void handlers.handlePreview(en);
        },
        options: { enabled: active && selEntries.length === 1 },
      },
      {
        hotkey: appHotkeys['fileManager.goUp'],
        callback: () => handlers.goUp(),
        options: { enabled: active },
      },
      {
        hotkey: appHotkeys['fileManager.pathEdit'],
        callback: () => handlers.startPathEdit(),
        options: { enabled: active },
      },
      {
        hotkey: appHotkeys['fileManager.clearSelection'],
        callback: () => handlers.setSelectedPaths(new Set()),
        options: { enabled: active },
      },
    ],
    { ignoreInputs: true },
  );
}
