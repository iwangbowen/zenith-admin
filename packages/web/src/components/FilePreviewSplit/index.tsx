import type { CSSProperties, ReactNode } from 'react';
import { Radio, RadioGroup } from '@douyinfe/semi-ui';
import { MasterDetailLayout } from '@/components/MasterDetailLayout';
import { FilePreviewSidebar } from '@/components/FilePreviewModal/FilePreviewSidebar';
import type { PreviewableFile } from '@/hooks/useFilePreview';
import type { TabCloseAction } from '@/utils/tab-list';
import './FilePreviewSplit.css';

export type FilePreviewMode = 'sidebar' | 'modal';

interface FilePreviewSplitProps {
  /** 预览方式：侧边栏或弹窗（弹窗由页面原有 FilePreviewLayer / FilePreviewModal 负责） */
  readonly mode: FilePreviewMode;
  /** 侧边栏已打开的预览文件页签；为空或非 sidebar 模式时主区占满 */
  readonly previewTabs: readonly PreviewableFile[];
  /** 当前激活的预览页签 key（PreviewableFile.id） */
  readonly activePreviewKey: string | null;
  readonly onActivatePreview: (key: string) => void;
  readonly onClosePreviewTab: (key: string) => void;
  readonly onPreviewTabAction: (action: TabCloseAction, key: string) => void;
  readonly onCloseAllPreviews: () => void;
  readonly onReorderPreviews?: (fromKey: string, toKey: string) => void;
  readonly watermark?: string | string[] | null;
  /** 宽度持久化 key（MasterDetailLayout 会写入 mdLayout.${persistKey}） */
  readonly persistKey: string;
  readonly defaultSize?: number;
  readonly minSize?: number;
  readonly maxSize?: number;
  readonly responsiveBreakpoint?: number;
  /** 左侧列表区域滚动方式：auto 由外壳滚动；hidden 由内容自己管理滚动 */
  readonly detailScroll?: 'auto' | 'hidden';
  readonly detailClassName?: string;
  readonly detailStyle?: CSSProperties;
  readonly children: ReactNode;
}

/**
 * 文件浏览页通用「列表 + 可拖拽侧边预览」布局：
 * - 内部复用 MasterDetailLayout（side="right"）与 FilePreviewSidebar
 * - 预览未打开时自动隐藏右侧窗格，列表保持挂载不重排
 * - 窄屏自动切单栏并显示「返回文件列表」
 */
export function FilePreviewSplit({
  mode,
  previewTabs,
  activePreviewKey,
  onActivatePreview,
  onClosePreviewTab,
  onPreviewTabAction,
  onCloseAllPreviews,
  onReorderPreviews,
  watermark,
  persistKey,
  defaultSize = 480,
  minSize = 360,
  maxSize = 960,
  responsiveBreakpoint,
  detailScroll = 'auto',
  detailClassName,
  detailStyle,
  children,
}: FilePreviewSplitProps) {
  const sidebarVisible = mode === 'sidebar' && previewTabs.length > 0;
  return (
    <MasterDetailLayout
      master={(
        <FilePreviewSidebar
          targets={sidebarVisible ? previewTabs : []}
          activeKey={activePreviewKey}
          onActivate={onActivatePreview}
          onCloseTab={onClosePreviewTab}
          onTabAction={onPreviewTabAction}
          onCloseAll={onCloseAllPreviews}
          onReorder={onReorderPreviews}
          watermark={watermark}
        />
      )}
      detail={(
        <div
          className={detailClassName ? `file-preview-split__content ${detailClassName}` : 'file-preview-split__content'}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            /* 横向不滚动：Semi List 网格负边距等微小溢出不应出现横向滚动条，表格自身负责横向滚动 */
            overflowY: detailScroll === 'auto' ? 'auto' : 'hidden',
            overflowX: 'hidden',
            ...detailStyle,
          }}
        >
          {children}
        </div>
      )}
      side="right"
      sideSwitchable={false}
      collapsible={false}
      collapsed={!sidebarVisible}
      showDetail={!sidebarVisible}
      onMasterBack={onCloseAllPreviews}
      masterBackLabel="返回文件列表"
      defaultSize={defaultSize}
      minSize={minSize}
      maxSize={maxSize}
      persistKey={persistKey}
      responsiveBreakpoint={responsiveBreakpoint}
      style={{ height: '100%', minHeight: 0 }}
    />
  );
}

interface FilePreviewModeToggleProps {
  readonly value: FilePreviewMode;
  readonly onChange: (mode: FilePreviewMode) => void;
  readonly disabled?: boolean;
}

/** 文件预览方式切换：文件列表 / 文件管理 / 企业网盘共用 */
export function FilePreviewModeToggle({ value, onChange, disabled }: FilePreviewModeToggleProps) {
  return (
    <RadioGroup
      type="button"
      buttonSize="small"
      aria-label="文件预览方式"
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as FilePreviewMode)}
    >
      <Radio value="sidebar">侧边栏预览</Radio>
      <Radio value="modal">弹窗预览</Radio>
    </RadioGroup>
  );
}
