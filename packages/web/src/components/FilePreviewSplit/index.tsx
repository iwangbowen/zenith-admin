import type { CSSProperties, ReactNode } from 'react';
import { Radio, RadioGroup } from '@douyinfe/semi-ui';
import { MasterDetailLayout } from '@/components/MasterDetailLayout';
import { FilePreviewSidebar } from '@/components/FilePreviewModal/FilePreviewSidebar';
import type { PreviewableFile } from '@/hooks/useFilePreview';
import './FilePreviewSplit.css';

export type FilePreviewMode = 'sidebar' | 'modal';

interface FilePreviewSplitProps {
  /** 预览方式：侧边栏或弹窗（弹窗由页面原有 FilePreviewLayer / FilePreviewModal 负责） */
  readonly mode: FilePreviewMode;
  /** 当前侧边栏预览目标；为空或非 sidebar 模式时主区占满 */
  readonly preview: PreviewableFile | null;
  readonly onClosePreview: () => void;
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
  preview,
  onClosePreview,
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
  const sidebarVisible = mode === 'sidebar' && !!preview;
  return (
    <MasterDetailLayout
      master={(
        <FilePreviewSidebar
          target={sidebarVisible ? preview : null}
          onClose={onClosePreview}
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
      onMasterBack={onClosePreview}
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
