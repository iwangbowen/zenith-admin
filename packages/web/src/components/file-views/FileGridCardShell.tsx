import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { Checkbox } from '@douyinfe/semi-ui';
import './file-views.css';

export interface FileGridCardSelection {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly ariaLabel?: string;
}

export interface FileGridCardShellProps {
  readonly selected?: boolean;
  readonly muted?: boolean;
  readonly className?: string;
  readonly ariaLabel?: string;
  /** 名称文本（同时作为卡片原生 title 文本） */
  readonly title: string;
  readonly meta?: ReactNode;
  /** 图标 / 缩略图 / 文件夹图标 */
  readonly media: ReactNode;
  /** 媒体区底部类型角标（如 PDF / DOC） */
  readonly mediaBadge?: ReactNode;
  /** 媒体区覆盖层（如加载中 Spinner） */
  readonly mediaOverlay?: ReactNode;
  /** 媒体区角标（如收藏 / 锁定） */
  readonly extraBadges?: ReactNode;
  /** 卡片右上角角标（如受控读取锁标） */
  readonly topBadges?: ReactNode;
  /** 整卡点击热区（ctrl/meta/shift 多选由调用方自行判断） */
  readonly onActivate?: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly onDoubleClick?: () => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  readonly onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void;
  /** 选择框；不传则不渲染复选框 */
  readonly selection?: FileGridCardSelection | null;
  /** 是否可点击；false 时不显示手型光标 */
  readonly interactive?: boolean;
}

/**
 * 文件网格卡片公共外壳：统一卡片尺寸、悬停/选中态、媒体与名称排版。
 * 文件列表、企业网盘、文件管理器共用；业务动作和内容通过插槽传入。
 */
export function FileGridCardShell({
  selected = false,
  muted = false,
  className,
  ariaLabel,
  title,
  meta,
  media,
  mediaBadge,
  mediaOverlay,
  extraBadges,
  topBadges,
  onActivate,
  onDoubleClick,
  onKeyDown,
  onContextMenu,
  selection,
  interactive = true,
}: FileGridCardShellProps) {
  const rootClassName = [
    'file-grid-card',
    selected ? 'file-grid-card--selected' : '',
    muted ? 'file-grid-card--muted' : '',
    interactive ? '' : 'file-grid-card--static',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={rootClassName} title={title} onContextMenu={onContextMenu}>
      <button
        type="button"
        className="file-grid-card__hit"
        aria-label={ariaLabel ?? title}
        onClick={onActivate}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
      />
      {selection && (
        <div className="file-grid-card__checkbox">
          <Checkbox
            checked={selection.checked}
            onChange={() => selection.onChange(!selection.checked)}
            aria-label={selection.ariaLabel ?? `选择 ${title}`}
          />
        </div>
      )}
      {topBadges ? <div className="file-grid-card__top-badges">{topBadges}</div> : null}
      <div className="file-grid-card__media-wrap">
        <div className="file-grid-card__media">
          {media}
          {extraBadges ? <div className="file-grid-card__badges">{extraBadges}</div> : null}
        </div>
        {mediaBadge ? <span className="file-grid-card__type-badge">{mediaBadge}</span> : null}
        {mediaOverlay}
      </div>
      <div className="file-grid-card__info">
        <div className="file-grid-card__name">{title}</div>
        {meta != null && <div className="file-grid-card__meta">{meta}</div>}
      </div>
    </div>
  );
}
