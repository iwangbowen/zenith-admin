import { useState } from 'react';
import { Button, List, Popover, Tooltip } from '@douyinfe/semi-ui';
import { Star, X } from 'lucide-react';
import type { AdminNavigate } from './navigation';
import type { FlatMenuItem } from '@/components/MenuSearchInput';
import { useHeaderPopupTrigger } from '@/hooks/useHeaderPopupTrigger';
import { renderLucideIcon, useLucideIconVersion } from '@/utils/icons';

const HOVER_DELAYS = { enter: 200, leave: 300 } as const;

/** 收藏项图标：优先用菜单自己的页面图标，缺失时退回星标占位 */
function FavoriteMenuIcon({ icon }: Readonly<{ icon?: string }>) {
  const pageIcon = icon ? renderLucideIcon(icon, 14) : null;
  return (
    <span
      style={{
        display: 'flex',
        flexShrink: 0,
        color: pageIcon ? 'var(--semi-color-text-1)' : 'var(--semi-color-warning)',
      }}
    >
      {pageIcon ?? <Star size={13} fill="currentColor" strokeWidth={0} />}
    </span>
  );
}

export function FavoritesPopover({
  favorites,
  flatMenus,
  navigate,
  toggleFavorite,
}: Readonly<{
  favorites: number[];
  flatMenus: FlatMenuItem[];
  navigate: AdminNavigate;
  toggleFavorite: (id: number) => void;
}>) {
  const [visible, setVisible] = useState(false);
  // 图标注册表异步加载：就绪后重渲染，收藏项的页面图标才会出现
  useLucideIconVersion();
  const { popupKey, popupProps, triggerProps, tooltipEnabled } = useHeaderPopupTrigger({
    visible,
    setVisible,
    hoverDelays: HOVER_DELAYS,
  });
  return (
    <Popover
      key={popupKey}
      {...popupProps}
      position="bottomRight"
      showArrow
      content={
        <div style={{ width: 260, maxHeight: 400, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <div
            style={{
              padding: '10px 14px 8px',
              fontWeight: 600,
              fontSize: 13,
              borderBottom: '1px solid var(--semi-color-border)',
            }}
          >
            我的收藏
          </div>
          {favorites.length === 0 ? (
            <div style={{ padding: '24px 0', textAlign: 'center', color: 'var(--semi-color-text-2)', fontSize: 13 }}>
              暂无收藏，点击面包屑右侧 ⭐ 可收藏当前页
            </div>
          ) : (
            <div style={{ overflow: 'auto', flex: 1 }}>
              <List
                size="small"
                dataSource={favorites.map((id) => flatMenus.find((m) => m.id === id)).filter(Boolean)}
                renderItem={(menu) => (
                  <List.Item
                    style={{ padding: '0 4px 0 0' }}
                    main={
                      <button
                        type="button"
                        onClick={() => {
                          setVisible(false);
                          navigate(menu!.path);
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          padding: '7px 0 7px 14px',
                          cursor: 'pointer',
                          minWidth: 0,
                          flex: 1,
                          border: 0,
                          background: 'transparent',
                          textAlign: 'left',
                        }}
                      >
                        <FavoriteMenuIcon icon={menu!.icon} />
                        <span
                          style={{
                            flex: 1,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            fontSize: 13,
                          }}
                        >
                          {menu!.title}
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--semi-color-text-3)', flexShrink: 0 }}>
                          {menu!.breadcrumb.at(-1) ?? ''}
                        </span>
                      </button>
                    }
                    extra={
                      <Button
                        icon={<X size={13} />}
                        theme="borderless"
                        type="tertiary"
                        size="small"
                        title="移除收藏"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFavorite(menu!.id);
                        }}
                      />
                    }
                  />
                )}
              />
            </div>
          )}
        </div>
      }
    >
      <div
        className="admin-header-action"
        style={{ display: 'inline-flex', cursor: 'pointer' }}
        tabIndex={-1}
        {...triggerProps}
      >
        <Tooltip content="我的收藏" position="bottom" clickTriggerToHide condition={tooltipEnabled}>
          <button type="button" className="admin-theme-btn" aria-label="我的收藏">
            <Star size={16} strokeWidth={1.5} />
          </button>
        </Tooltip>
      </div>
    </Popover>
  );
}
