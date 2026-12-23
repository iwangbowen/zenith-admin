import { useState } from 'react';
import { Dropdown, Spin } from '@douyinfe/semi-ui';
import { Lock } from 'lucide-react';
import type { ManagedFile } from '@zenith/shared/platform';
import { getFileTypeIcon, canPreviewFile } from '@/utils/file-utils';
import { confirmAndDelete } from '@/components/list-page';
import { CursorContextDropdown } from '@/components/CursorContextDropdown';
import { formatBytes } from '@zenith/shared/core';
import { FileGridCardShell } from '@/components/file-views';

export interface FileGridCardProps {
  file: ManagedFile;
  selected: boolean;
  canSelect: boolean;
  onSelect: (id: string, checked: boolean) => void;
  onPreview: (file: ManagedFile) => void;
  onDownload: (file: ManagedFile) => void;
  onDelete: (file: ManagedFile) => void;
  onDetail: (file: ManagedFile) => void;
  onCopyUrl: (file: ManagedFile) => void;
  canCopy?: boolean;
  canDelete: boolean;
  previewLoading: boolean;
}

export function FileGridCard({
  file,
  selected,
  canSelect,
  onSelect,
  onPreview,
  onDownload,
  onDelete,
  onDetail,
  onCopyUrl,
  canCopy = true,
  canDelete,
  previewLoading,
}: Readonly<FileGridCardProps>) {
  const [ctxPos, setCtxPos] = useState<{ x: number; y: number } | null>(null);
  const isPreviewable = canPreviewFile(file.mimeType, file.originalName);
  const ext = file.originalName.includes('.') ? file.originalName.split('.').pop()?.toUpperCase() : '';
  return (
    <>
      <FileGridCardShell
        selected={selected}
        interactive={isPreviewable}
        ariaLabel={isPreviewable ? `预览 ${file.originalName}` : file.originalName}
        title={file.originalName}
        meta={formatBytes(file.size)}
        onActivate={(e) => {
          if (canSelect && (e.ctrlKey || e.metaKey || e.shiftKey)) {
            onSelect(file.id, !selected);
            return;
          }
          if (isPreviewable) onPreview(file);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setCtxPos({ x: e.clientX, y: e.clientY });
        }}
        selection={
          canSelect
            ? {
                checked: selected,
                onChange: (checked) => onSelect(file.id, checked),
                ariaLabel: `选择 ${file.originalName}`,
              }
            : null
        }
        media={<span className="file-grid-card__icon">{getFileTypeIcon(file.mimeType, 34, file.originalName)}</span>}
        mediaBadge={ext || null}
        topBadges={
          file.visibility === 'restricted' ? (
            <span className="file-grid-card__restricted-badge" title="受控读取">
              <Lock size={10} />
            </span>
          ) : null
        }
        mediaOverlay={
          previewLoading ? (
            <div className="file-grid-card__media-overlay">
              <Spin />
            </div>
          ) : null
        }
      />
      {ctxPos && (
        <CursorContextDropdown
          point={ctxPos}
          contextKey={file.id}
          onClose={() => setCtxPos(null)}
          render={
            <Dropdown.Menu>
              {isPreviewable && <Dropdown.Item onClick={() => onPreview(file)}>预览</Dropdown.Item>}
              <Dropdown.Item onClick={() => onDownload(file)}>下载</Dropdown.Item>
              <Dropdown.Item onClick={() => onDetail(file)}>详情</Dropdown.Item>
              {canCopy && <Dropdown.Item onClick={() => onCopyUrl(file)}>复制链接</Dropdown.Item>}
              {canDelete && (
                <>
                  <Dropdown.Divider />
                  <Dropdown.Item
                    type="danger"
                    onClick={() => {
                      confirmAndDelete({
                        title: '确定删除该文件？',
                        content: '删除文件记录后，将同步尝试删除实际存储对象',
                        run: () => Promise.resolve(onDelete(file)),
                        successMessage: null,
                      });
                    }}
                  >
                    删除
                  </Dropdown.Item>
                </>
              )}
            </Dropdown.Menu>
          }
        />
      )}
    </>
  );
}
