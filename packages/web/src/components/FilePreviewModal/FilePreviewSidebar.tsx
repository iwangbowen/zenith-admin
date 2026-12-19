import FilePreviewModal from './index';
import { PreviewWatermark } from '@/components/PreviewWatermark';
import type { PreviewableFile } from '@/hooks/useFilePreview';

interface FilePreviewSidebarProps {
  readonly target: PreviewableFile | null;
  readonly onClose: () => void;
  /** 侧边栏模式下的水印：限制在预览窗格内，不覆盖文件列表 */
  readonly watermark?: string | string[] | null;
}

/** 侧边栏预览容器：复用 FilePreviewModal 的 sidebar 展示壳与各类型预览面板 */
export function FilePreviewSidebar({ target, onClose, watermark }: FilePreviewSidebarProps) {
  return (
    <div className="file-preview-pane">
      {target && (
        <FilePreviewModal
          key={target.id}
          fileUrl={target.url}
          fileName={target.originalName}
          mimeType={target.mimeType ?? undefined}
          visible
          onClose={onClose}
          presentation="sidebar"
        />
      )}
      <PreviewWatermark content={watermark} visible={!!target && !!watermark} contained />
    </div>
  );
}
