import { useEffect, useRef, useState } from 'react';
import { createUniver, LocaleType, mergeLocales } from '@univerjs/presets';
import type { IWorkbookData } from '@univerjs/presets';
import { UniverSheetsCorePreset } from '@univerjs/preset-sheets-core';
import sheetsCoreZhCN from '@univerjs/preset-sheets-core/locales/zh-CN';
import '@univerjs/preset-sheets-core/lib/index.css';
import type { UniverBundle } from './print-designer-helpers';

interface PrintDesignerCanvasProps {
  readonly seed: Partial<IWorkbookData>;
  readonly isDark: boolean;
  readonly onReady: (api: UniverBundle['univerAPI'], activeSheetId: string | null) => void;
  readonly onDispose: () => void;
}

/**
 * Univer 画布延迟加载边界：页面壳、数据查询与非表格配置面板先渲染，
 * 工作簿快照就绪后才下载并初始化 @univerjs 运行时，避免进入设计器首帧等待数 MB 引擎。
 */
export default function PrintDesignerCanvas({ seed, isDark, onReady, onDispose }: PrintDesignerCanvasProps) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const callbacksRef = useRef({ onReady, onDispose });
  callbacksRef.current = { onReady, onDispose };

  useEffect(() => {
    if (!container) return;
    const bundle = createUniver({
      locale: LocaleType.ZH_CN,
      darkMode: isDark,
      locales: { [LocaleType.ZH_CN]: mergeLocales(sheetsCoreZhCN) },
      presets: [
        UniverSheetsCorePreset({
          container,
          header: true,
          toolbar: true,
          formulaBar: true,
          contextMenu: true,
          footer: { sheetBar: true, statisticBar: true, zoomSlider: true },
        }),
      ],
    });
    const workbook = bundle.univerAPI.createWorkbook(seed);
    workbook.setEditable(true);
    callbacksRef.current.onReady(bundle.univerAPI, workbook.getActiveSheet()?.getSheetId() ?? null);
    let disposed = false;
    return () => {
      callbacksRef.current.onDispose();
      // Univer owns an internal React root; dispose after the parent commit finishes.
      queueMicrotask(() => {
        if (disposed) return;
        disposed = true;
        bundle.univer.dispose();
      });
    };
  }, [container, seed, isDark]);

  return <div ref={setContainer} style={{ width: '100%', height: '100%', minHeight: 560 }} />;
}
