import { Button, Tooltip } from '@douyinfe/semi-ui';
import { X } from 'lucide-react';
import FilePreviewModal from './index';
import { TabBar } from '@/components/tabs/TabBar';
import { PreviewWatermark } from '@/components/PreviewWatermark';
import { getFileTypeIcon } from '@/utils/file-utils';
import type { PreviewableFile } from '@/hooks/useFilePreview';
import type { TabCloseAction } from '@/utils/tab-list';

interface FilePreviewSidebarProps {
  /** 已打开的预览文件页签（按打开顺序，可拖拽排序） */
  readonly targets: readonly PreviewableFile[];
  readonly activeKey: string | null;
  readonly onActivate: (key: string) => void;
  readonly onCloseTab: (key: string) => void;
  /** 右键页签快捷关闭（关闭当前 / 其他 / 左侧 / 右侧 / 全部） */
  readonly onTabAction?: (action: TabCloseAction, key: string) => void;
  readonly onCloseAll?: () => void;
  readonly onReorder?: (fromKey: string, toKey: string) => void;
  /** 侧边栏模式下的水印：限制在预览窗格内，不覆盖文件列表 */
  readonly watermark?: string | string[] | null;
}

/** 侧边栏预览容器：复用 TabBar 承载多文件页签，各页签内容保持挂载以保留预览状态 */
export function FilePreviewSidebar({
  targets,
  activeKey,
  onActivate,
  onCloseTab,
  onTabAction,
  onCloseAll,
  onReorder,
  watermark,
}: FilePreviewSidebarProps) {
  const currentKey =
    activeKey && targets.some((target) => target.id === activeKey) ? activeKey : (targets[0]?.id ?? null);

  return (
    <div className="file-preview-pane">
      {targets.length > 0 && (
        <>
          <TabBar
            variant="card"
            ariaLabel="已打开的文件"
            className="file-preview-tabs"
            activeKey={currentKey}
            items={targets.map((target) => ({
              key: target.id,
              label: target.originalName,
              title: target.originalName,
              icon: getFileTypeIcon(target.mimeType, 14, target.originalName),
            }))}
            onActivate={onActivate}
            onClose={onCloseTab}
            onReorder={onReorder}
            onContextMenuAction={onTabAction}
            trailing={
              onCloseAll ? (
                <Tooltip content="关闭全部预览">
                  <Button
                    className="file-preview-tabs__close-all"
                    theme="borderless"
                    type="tertiary"
                    size="small"
                    icon={<X size={14} />}
                    aria-label="关闭全部预览"
                    onClick={onCloseAll}
                  />
                </Tooltip>
              ) : undefined
            }
          />
          <div className="file-preview-tabs__panes">
            {targets.map((target) => {
              const active = target.id === currentKey;
              return (
                <div
                  key={target.id}
                  className="file-preview-tab-pane"
                  style={{ display: active ? 'flex' : 'none' }}
                  aria-hidden={!active}
                >
                  <FilePreviewModal
                    fileUrl={target.url}
                    fileName={target.originalName}
                    mimeType={target.mimeType ?? undefined}
                    visible
                    onClose={() => onCloseTab(target.id)}
                    presentation="sidebar"
                    hideSidebarHeader
                  />
                </div>
              );
            })}
          </div>
        </>
      )}
      <PreviewWatermark content={watermark} visible={targets.length > 0 && !!watermark} contained />
    </div>
  );
}
