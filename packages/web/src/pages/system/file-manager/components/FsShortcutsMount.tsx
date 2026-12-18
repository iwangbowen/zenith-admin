import { useFsShortcuts, type ShortcutContext, type ShortcutHandlers } from '../hooks/useFsShortcuts';

/** 在 file-manager scope 内挂载文件管理快捷键（供 FileManagerPage 的 Provider 内渲染）。 */
export function FsShortcutsMount({ ctx, handlers }: Readonly<{ ctx: ShortcutContext; handlers: ShortcutHandlers }>) {
  useFsShortcuts(ctx, handlers);
  return null;
}

export default FsShortcutsMount;
