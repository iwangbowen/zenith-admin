import { useCallback, type MouseEvent, type ReactNode } from 'react';
import { useRouter, useRouterState } from '@tanstack/react-router';

/** 后台壳层内部的轻量导航函数：所有调用点只传站内路径。 */
export type AdminNavigate = (to: string) => void;

export interface AdminLocation {
  pathname: string;
  search: string;
  hash: string;
  state: unknown;
}

export function useAdminNavigate(): AdminNavigate {
  const router = useRouter();
  return useCallback(
    (to: string) => {
      void router.navigate({ href: to }).catch(() => {});
    },
    [router],
  );
}

/** 后台菜单/页签等内部链接：保留 a 标签语义并交由原生 Router 处理 SPA 导航。 */
export function AdminNavLink({
  to,
  className,
  onClick,
  onPreload,
  children,
}: Readonly<{
  to: string;
  className?: string;
  onClick?: () => void;
  onPreload?: () => void;
  children?: ReactNode;
}>) {
  const router = useRouter();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const targetPath = to.split(/[?#]/, 1)[0];
  const isActive = pathname === targetPath || pathname.startsWith(`${targetPath}/`);
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.();
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    void router.navigate({ href: to }).catch(() => {});
  };
  return (
    <a
      href={to}
      className={className}
      aria-current={isActive ? 'page' : undefined}
      onClick={handleClick}
      onMouseEnter={onPreload}
      onFocus={onPreload}
    >
      {children}
    </a>
  );
}
