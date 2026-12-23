import { useCallback, useEffect, useState } from 'react';
import { Toast } from '@douyinfe/semi-ui';
import type { PreferencePath } from '@zenith/shared/preferences';
import { copyTextWithToast } from '@/utils/clipboard';
import { downloadBlob } from '@/utils/download';
import { sanitizeImportedPreferences, usePreferences } from '@/hooks/usePreferences';
import { preferenceSearchMatches } from './preference-search';

// 偏好设置面板：搜索过滤、分区标题、复制 / 导入 / 导出偏好
export function usePreferencesPanel() {
  const { overrides, setPreferences } = usePreferences();
  const [prefsVisible, setPrefsVisible] = useState(false);
  const [prefsSearch, setPrefsSearch] = useState('');
  const [prefsBodyEl, setPrefsBodyEl] = useState<HTMLDivElement | null>(null);

  // 滚动偏好抽屉期间给内容容器标 data-scrolling：
  // 1) 暂停加载动画预览（避免 120Hz 掉到 60Hz 与滚入视口时的帧尖峰）；
  // 2) 跳过 60+ Tooltip/Popover 与 190+ 悬浮监听的命中测试，防止滚轮经过控件时反复重算样式；
  // 鼠标主动移动（非拖拽滚动条）或停止滚动 120ms 后立即恢复，不吞点击。
  useEffect(() => {
    if (!prefsBodyEl) return;
    const scroller = prefsBodyEl.closest<HTMLElement>('.semi-sidesheet-body');
    if (!scroller) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let hasPointer = false;
    let lastX = 0;
    let lastY = 0;
    const clear = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      delete prefsBodyEl.dataset.scrolling;
    };
    const onScroll = () => {
      if (!prefsBodyEl.dataset.scrolling) prefsBodyEl.dataset.scrolling = 'true';
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(clear, 120);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!hasPointer) {
        hasPointer = true;
        lastX = e.clientX;
        lastY = e.clientY;
        return;
      }
      if (!prefsBodyEl.dataset.scrolling) {
        lastX = e.clientX;
        lastY = e.clientY;
        return;
      }
      // 拖拽滚动条期间按着鼠标键移动，不提前退出静默滚动态
      if (e.buttons !== 0) return;
      if (Math.hypot(e.clientX - lastX, e.clientY - lastY) > 4) {
        lastX = e.clientX;
        lastY = e.clientY;
        clear();
      }
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    scroller.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      clear();
      scroller.removeEventListener('scroll', onScroll);
      scroller.removeEventListener('pointermove', onPointerMove);
    };
  }, [prefsBodyEl]);

  // 关键词只补充别名；名称 / 说明 / 选项名由偏好目录按 path 自动参与匹配，避免手写关键词漏词
  const matchesPref = useCallback(
    (keywords: string[], paths?: PreferencePath | readonly PreferencePath[]): boolean =>
      preferenceSearchMatches(keywords, prefsSearch, paths),
    [prefsSearch],
  );

  // 偏好面板分区标题：搜索时隐藏（搜索结果为扁平列表）
  const prefSection = useCallback(
    (label: string) => (prefsSearch.trim() ? null : <div className="prefs-section-title">{label}</div>),
    [prefsSearch],
  );

  const handleCopyPreferences = useCallback(() => {
    void copyTextWithToast(JSON.stringify({ overrides }, null, 2), {
      success: '偏好设置已复制到剪贴板',
      error: '复制失败，请重试',
    });
  }, [overrides]);

  const handleExportPreferences = useCallback(() => {
    downloadBlob(
      new Blob([JSON.stringify({ overrides }, null, 2)], { type: 'application/json' }),
      'zenith-preferences.json',
    );
    Toast.success('偏好配置已导出为文件');
  }, [overrides]);

  // ─── 导入偏好 ─────────────────────────────────────────────────────────────
  const [importPrefsVisible, setImportPrefsVisible] = useState(false);
  const [importPrefsText, setImportPrefsText] = useState('');
  const handleImportPreferences = useCallback(() => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(importPrefsText);
    } catch {
      Toast.error('JSON 解析失败，请检查格式');
      return;
    }
    const sanitized = sanitizeImportedPreferences(
      parsed && typeof parsed === 'object' && 'overrides' in parsed ? parsed.overrides : null,
    );
    if (!sanitized) {
      Toast.error('未识别到有效的偏好设置字段');
      return;
    }
    const result = setPreferences(sanitized);
    setImportPrefsVisible(false);
    setImportPrefsText('');
    if (result.applied > 0)
      Toast.success(
        `已导入 ${result.applied} 项设置${result.skipped ? `，跳过 ${result.skipped} 项系统管理设置` : ''}`,
      );
    else Toast.info('所选设置由系统管理，未导入任何修改');
  }, [importPrefsText, setPreferences]);

  return {
    prefsVisible,
    setPrefsVisible,
    prefsSearch,
    setPrefsSearch,
    prefsBodyRef: setPrefsBodyEl,
    matchesPref,
    prefSection,
    handleCopyPreferences,
    handleExportPreferences,
    importPrefsVisible,
    setImportPrefsVisible,
    importPrefsText,
    setImportPrefsText,
    handleImportPreferences,
  };
}
