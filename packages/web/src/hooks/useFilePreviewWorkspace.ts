import { useCallback, useEffect, useState } from 'react';
import { useEventCallback } from '@/hooks/useEventCallback';
import { usePreferences } from '@/hooks/usePreferences';
import { isSidebarPreviewFile } from '@/utils/file-utils';
import { closeTabs, reorderTabList, tabCloseTarget, type TabCloseAction } from '@/utils/tab-list';
import type { PreviewableFile } from '@/hooks/useFilePreview';
import type { FilePreviewMode } from '@/components/FilePreviewSplit';

interface UseFilePreviewWorkspaceOptions<T> {
  /** 未命中侧边栏时走页面原有预览逻辑（图集、音频/视频弹窗、未知类型提示等） */
  openDefault: (item: T) => void | Promise<void>;
  /** 将页面条目转换为通用预览目标 */
  toTarget: (item: T) => PreviewableFile;
  /** 自定义侧边栏命中规则；默认使用 isSidebarPreviewFile（排除图片/音频/视频） */
  shouldUseSidebar?: (item: T, target: PreviewableFile) => boolean;
  /** 切回侧边栏模式时关闭页面原有弹窗（可选） */
  closeDefault?: () => void;
}

/**
 * 文件浏览页侧边栏预览工作区：
 * - 读取全局 filesPreviewMode 偏好（默认 sidebar）
 * - 维护多个侧边栏预览页签与当前激活页签（复用 utils/tab-list 的关闭/排序算法）
 * - 提供稳定的 openPreview：命中侧边栏时新增/激活页签，否则回退原有预览逻辑
 * - 切换预览方式时关闭对应旧预览
 */
export function useFilePreviewWorkspace<T>({
  openDefault,
  toTarget,
  shouldUseSidebar,
  closeDefault,
}: UseFilePreviewWorkspaceOptions<T>) {
  const { preferences, setPreferences, canEditPreference } = usePreferences();
  const mode: FilePreviewMode = preferences.filesPreviewMode === 'modal' ? 'modal' : 'sidebar';
  const [previewTabs, setPreviewTabs] = useState<PreviewableFile[]>([]);
  const [activePreviewKey, setActivePreviewKey] = useState<string | null>(null);

  const openPreview = useEventCallback(async (item: T): Promise<void> => {
    const target = toTarget(item);
    const useSidebar =
      mode === 'sidebar' &&
      (shouldUseSidebar ? shouldUseSidebar(item, target) : isSidebarPreviewFile(target.mimeType, target.originalName));
    if (useSidebar) {
      setPreviewTabs((prev) =>
        prev.some((tab) => tab.id === target.id)
          ? prev.map((tab) => (tab.id === target.id ? target : tab))
          : [...prev, target],
      );
      setActivePreviewKey(target.id);
      return;
    }
    await openDefault(item);
  });

  const activatePreview = useCallback((key: string) => {
    setActivePreviewKey((prev) => (prev === key ? prev : key));
  }, []);

  const closePreviewTabAction = useEventCallback((action: TabCloseAction, key: string) => {
    const result = closeTabs(previewTabs, activePreviewKey, tabCloseTarget(action, key), {
      keyOf: (tab) => tab.id,
    });
    if (result.removed.length === 0) return;
    setPreviewTabs(result.tabs);
    setActivePreviewKey(result.activeKey);
  });

  const closePreviewTab = useCallback(
    (key: string) => {
      closePreviewTabAction('close', key);
    },
    [closePreviewTabAction],
  );
  const closeAllPreviews = useCallback(() => {
    setPreviewTabs([]);
    setActivePreviewKey(null);
  }, []);

  const reorderPreviews = useCallback((fromKey: string, toKey: string) => {
    setPreviewTabs((prev) =>
      reorderTabList(prev, fromKey, toKey, {
        keyOf: (tab) => tab.id,
      }),
    );
  }, []);

  const changeMode = useEventCallback((next: FilePreviewMode) => {
    if (!canEditPreference('filesPreviewMode')) return;
    setPreferences({ filesPreviewMode: next });
    if (next === 'modal') {
      setPreviewTabs([]);
      setActivePreviewKey(null);
      return;
    }
    closeDefault?.();
  });

  useEffect(() => {
    if (mode !== 'sidebar') {
      setPreviewTabs([]);
      setActivePreviewKey(null);
    }
  }, [mode]);

  return {
    mode,
    canEditMode: canEditPreference('filesPreviewMode'),
    previewTabs,
    activePreviewKey,
    openPreview,
    activatePreview,
    closePreviewTab,
    closePreviewTabAction,
    closeAllPreviews,
    reorderPreviews,
    changeMode,
  };
}
