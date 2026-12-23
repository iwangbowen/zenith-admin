import type { ReactNode } from 'react';
import { Breadcrumb, Space, Tooltip } from '@douyinfe/semi-ui';
import { RotateCcw, Star } from 'lucide-react';
import type { AdminNavigate } from './navigation';
import BreadcrumbMenuPopover from '@/components/BreadcrumbMenuPopover';
import type { FlatMenuItem } from '@/components/MenuSearchInput';
import { renderLucideIcon } from '@/utils/icons';
import { findFirstLeafPath, type BreadcrumbData } from './utils';

/** 面包屑右侧的小图标按钮（刷新 / 收藏共用），无边框、悬停加深前景色 */
function HeaderIconButton({
  label,
  onClick,
  color,
  hoverColor,
  children,
}: Readonly<{
  label: string;
  onClick: () => void;
  color: string;
  hoverColor: string;
  children: ReactNode;
}>) {
  return (
    <Tooltip content={label} position="bottom">
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 22,
          height: 22,
          border: 0,
          borderRadius: 'var(--semi-border-radius-small)',
          background: 'transparent',
          cursor: 'pointer',
          flexShrink: 0,
          padding: 0,
          color,
          transition: 'color 0.15s',
        }}
        onMouseEnter={(e) => {
          e.currentTarget.style.color = hoverColor;
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.color = color;
        }}
      >
        {children}
      </button>
    </Tooltip>
  );
}

// 顶栏面包屑（vertical / double 布局），含刷新当前页与收藏当前页按钮
export function HeaderBreadcrumb({
  displayBreadcrumbs,
  breadcrumbIcon,
  breadcrumbSubMenu,
  breadcrumbClickable,
  breadcrumbRefresh,
  showFavorites,
  onRefresh,
  navigateHome,
  navigate,
  pathname,
  flatMenus,
  isFavorite,
  toggleFavorite,
}: Readonly<{
  displayBreadcrumbs: BreadcrumbData[];
  breadcrumbIcon: boolean | undefined;
  breadcrumbSubMenu: boolean | undefined;
  breadcrumbClickable: boolean | undefined;
  breadcrumbRefresh: boolean | undefined;
  showFavorites: boolean | undefined;
  onRefresh: () => void;
  navigateHome: () => void;
  navigate: AdminNavigate;
  pathname: string;
  flatMenus: FlatMenuItem[];
  isFavorite: (id: number) => boolean;
  toggleFavorite: (id: number) => void;
}>) {
  const currentMenu = flatMenus.find((m) => m.path === pathname);
  const faved = currentMenu ? isFavorite(currentMenu.id) : false;
  return (
    <div className="admin-header__breadcrumb" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      {/* 刷新当前页：图标与页签右键菜单的「刷新页面」保持一致 */}
      {(breadcrumbRefresh ?? true) && (
        <HeaderIconButton
          label="刷新当前页"
          onClick={onRefresh}
          color="var(--semi-color-text-2)"
          hoverColor="var(--semi-color-text-0)"
        >
          <RotateCcw size={14} />
        </HeaderIconButton>
      )}
      <Breadcrumb maxItemCount={10}>
        {displayBreadcrumbs.map((crumb, index) => {
          const isLast = index === displayBreadcrumbs.length - 1;
          const isHome = crumb.path === '/';
          const handleCrumbClick = (_item: unknown, e: React.MouseEvent) => {
            e.preventDefault();
            if (isHome) {
              navigateHome();
              return;
            }
            if (crumb.path) {
              navigate(crumb.path);
              return;
            }
            if (crumb.menuChildren) {
              const leaf = findFirstLeafPath(crumb.menuChildren);
              if (leaf) navigate(leaf);
            }
          };
          const crumbInner = (
            <Space spacing={4}>
              {breadcrumbIcon && crumb.icon && (
                <span style={{ display: 'flex', alignItems: 'center' }}>{renderLucideIcon(crumb.icon, 13)}</span>
              )}
              {isHome ? '首页' : crumb.title}
            </Space>
          );
          const hasSubMenu =
            (breadcrumbSubMenu ?? false) &&
            !isLast &&
            !isHome &&
            (crumb.menuChildren?.filter((c) => c.visible && c.status === 'enabled').length ?? 0) > 0;
          const breadcrumbItem = (
            <Breadcrumb.Item
              key={crumb.title}
              href={isLast ? undefined : '#'}
              onClick={isLast || !(breadcrumbClickable ?? true) ? undefined : handleCrumbClick}
              noLink={isLast}
            >
              {crumbInner}
            </Breadcrumb.Item>
          );
          if (hasSubMenu) {
            const subItems = crumb.menuChildren!.filter((c) => c.visible && c.status === 'enabled');
            return (
              <BreadcrumbMenuPopover
                key={`${crumb.title}:${pathname}`}
                onNavigate={(path) => navigate(path)}
                trigger={breadcrumbItem}
              >
                {subItems}
              </BreadcrumbMenuPopover>
            );
          }
          return breadcrumbItem;
        })}
      </Breadcrumb>
      {/* 收藏当前页按钮 */}
      {(showFavorites ?? false) && currentMenu && (
        <HeaderIconButton
          label={faved ? '取消收藏' : '收藏此页'}
          onClick={() => toggleFavorite(currentMenu.id)}
          color={faved ? 'var(--semi-color-warning)' : 'var(--semi-color-text-2)'}
          hoverColor={faved ? 'var(--semi-color-warning)' : 'var(--semi-color-text-0)'}
        >
          <Star size={14} fill={faved ? 'currentColor' : 'none'} strokeWidth={faved ? 0 : 1.8} />
        </HeaderIconButton>
      )}
    </div>
  );
}
