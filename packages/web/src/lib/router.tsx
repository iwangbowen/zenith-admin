/**
 * TanStack Router 兼容适配层（过渡 API）。
 *
 * 项目原代码大量使用 React Router 风格的 `useNavigate` / `useLocation` /
 * `useSearchParams` / `<Link>` 等接口；这里统一改由 TanStack Router 实现，
 * 逐步替换历史 import，同时保持：
 * - 扁平 `URLSearchParams` 字符串查询串语义（不改变现有深链格式）；
 * - `navigate(string | To object | delta)` 与 `setSearchParams` 的调用形态；
 * - 后台保活页面按路径隔离的 location / params 快照；
 * - 支持 `withoutNavigationGuards()` 跳过导航拦截。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ComponentPropsWithoutRef, CSSProperties, MouseEvent, ReactNode } from 'react';
import {
  createBrowserHistory,
  createHashHistory,
  createRouter,
  Outlet as TanstackOutlet,
  useBlocker,
  useLinkProps,
  useParams as useTanstackParams,
  useRouter,
  useRouterState,
} from '@tanstack/react-router';
import type { AnyRoute, AnyRouter, ParsedLocation } from '@tanstack/react-router';
import { matchPath, matchRoutePath } from './route-match';

export { matchPath, matchRoutePath };

export type To =
  | string
  | {
      pathname?: string;
      search?: string | URLSearchParams | Record<string, string>;
      hash?: string;
    };

export interface NavigateOptions {
  replace?: boolean;
  state?: unknown;
  relative?: 'route' | 'path';
  preventScrollReset?: boolean;
}

export type NavigateFunction = {
  (to: To, options?: NavigateOptions): void;
  (delta: number): void;
};

export interface Location {
  pathname: string;
  search: string;
  hash: string;
  state: unknown;
  key: string;
}

export type NavigationType = 'POP' | 'PUSH' | 'REPLACE';

/** 页面路由快照：供保活缓存页在隐藏时保持自己的 params / location。 */
export interface PageRouteSnapshot {
  pathname: string;
  params: Record<string, string>;
  location: Location;
}

const PageRouteContext = createContext<PageRouteSnapshot | null>(null);

export function PageRouteProvider({
  snapshot,
  children,
}: Readonly<{ snapshot: PageRouteSnapshot; children: ReactNode }>) {
  return <PageRouteContext.Provider value={snapshot}>{children}</PageRouteContext.Provider>;
}

// ─── URL / Search 解析 ──────────────────────────────────────────────────────

const INTERNAL_STATE_KEYS = new Set(['key', '__TSR_key', '__TSR_index', '__tempLocation', '__tempKey']);

function stripInternalState(state: unknown): unknown {
  if (!state || typeof state !== 'object') return state ?? null;
  const source = state as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!INTERNAL_STATE_KEYS.has(key)) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function readHistoryKey(state: unknown): string {
  if (!state || typeof state !== 'object') return 'default';
  const source = state as Record<string, unknown>;
  const value = source.key ?? source.__TSR_key;
  return typeof value === 'string' || typeof value === 'number' ? String(value) : 'default';
}

/** TanStack Router 全局搜索参数解析器：保持扁平字符串语义。 */
export function parseCompatSearch(searchStr: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!searchStr) return result;
  const params = new URLSearchParams(searchStr);
  for (const [key, value] of params) result[key] = value;
  return result;
}

export function stringifyCompatSearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item === undefined || item === null) continue;
        params.append(key, typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean' ? String(item) : JSON.stringify(item));
      }
    } else {
      params.set(key, typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : JSON.stringify(value));
    }
  }
  const query = params.toString();
  return query ? `?${query}` : '';
}

interface ParsedTarget {
  pathname: string;
  search: string;
  hash: string;
}

function splitTarget(value: string): ParsedTarget {
  const hashIndex = value.indexOf('#');
  const hash = hashIndex >= 0 ? value.slice(hashIndex) : '';
  const beforeHash = hashIndex >= 0 ? value.slice(0, hashIndex) : value;
  const searchIndex = beforeHash.indexOf('?');
  const search = searchIndex >= 0 ? beforeHash.slice(searchIndex) : '';
  const pathname = searchIndex >= 0 ? beforeHash.slice(0, searchIndex) : beforeHash;
  return { pathname, search, hash };
}

function normalizeSearch(value: string | URLSearchParams | Record<string, string>): string {
  if (typeof value === 'string') {
    if (!value) return '';
    const normalized = value.startsWith('?') ? value.slice(1) : value;
    const params = new URLSearchParams(normalized);
    const query = params.toString();
    return query ? `?${query}` : '';
  }
  if (value instanceof URLSearchParams) {
    const query = value.toString();
    return query ? `?${query}` : '';
  }
  const params = new URLSearchParams();
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined && item !== null) params.set(key, String(item));
  }
  const query = params.toString();
  return query ? `?${query}` : '';
}

function normalizeHash(value: string): string {
  if (!value) return '';
  return value.startsWith('#') ? value : `#${value}`;
}

function resolvePathname(targetPathname: string, currentPathname: string): string {
  if (!targetPathname) return currentPathname;
  if (targetPathname === '.' || targetPathname === './') return currentPathname;
  if (targetPathname.startsWith('/')) return targetPathname;
  try {
    const base = new URL(currentPathname || '/', 'https://zenith.invalid');
    const resolved = new URL(targetPathname, base);
    return resolved.pathname;
  } catch {
    return targetPathname;
  }
}

function parseTarget(
  to: To,
  current: { pathname: string; search: string; hash: string },
): ParsedTarget {
  if (typeof to === 'string') {
    const raw = to.trim();
    if (!raw) return { pathname: current.pathname, search: current.search, hash: current.hash };
    if (raw.startsWith('#')) return { pathname: current.pathname, search: current.search, hash: raw };
    if (raw.startsWith('?')) {
      const { search, hash } = splitTarget(raw);
      return { pathname: current.pathname, search, hash };
    }
    const { pathname, search, hash } = splitTarget(raw);
    return { pathname: resolvePathname(pathname, current.pathname), search, hash };
  }
  const pathname = to.pathname !== undefined
    ? resolvePathname(to.pathname, current.pathname)
    : current.pathname;
  const search = to.search !== undefined ? normalizeSearch(to.search) : current.search;
  const hash = to.hash !== undefined ? normalizeHash(to.hash) : current.hash;
  return { pathname, search, hash };
}

function rawLocationOf(router: AnyRouter): { pathname: string; search: string; hash: string } {
  const location = router.state.location;
  return {
    pathname: location.pathname,
    search: location.searchStr,
    hash: location.hash ? `#${location.hash}` : '',
  };
}

function toCompatLocation(parsed: ParsedLocation): Location {
  return {
    pathname: parsed.pathname,
    search: parsed.searchStr,
    hash: parsed.hash ? `#${parsed.hash}` : '',
    state: stripInternalState(parsed.state),
    key: readHistoryKey(parsed.state),
  };
}

let ignoredBlockerDepth = 0;

/** 在回调内触发的导航跳过 router blockers（保存后跳转、确认离开后的导航等）。 */
export function withoutNavigationGuards<T>(action: () => T): T {
  ignoredBlockerDepth += 1;
  try {
    return action();
  } finally {
    ignoredBlockerDepth -= 1;
  }
}

function navigateTarget(
  router: AnyRouter,
  to: To,
  options: NavigateOptions | undefined,
  current: { pathname: string; search: string; hash: string },
): void {
  const target = parseTarget(to, current);
  const href = `${target.pathname || '/'}${target.search}${target.hash}`;
  void router.navigate({
    href,
    replace: options?.replace,
    state: options?.state as never,
    ignoreBlocker: ignoredBlockerDepth > 0,
  }).catch(() => {
    // 导航被阻塞或目标不可达时由 router 状态负责呈现；这里不向事件处理器抛出未处理异常。
  });
}

// ─── Router 创建 ────────────────────────────────────────────────────────────

let sharedHistory: ReturnType<typeof createHashHistory> | undefined;
let sharedHistoryIsHash: boolean | undefined;

/** 同一页面内所有入口路由器共享同一个 history，避免登录态切换时位置不同步。 */
export function getAppHistory(hash = import.meta.env.VITE_ELECTRON === 'true') {
  if (!sharedHistory || sharedHistoryIsHash !== hash) {
    sharedHistory = hash ? createHashHistory() : createBrowserHistory();
    sharedHistoryIsHash = hash;
  }
  return sharedHistory;
}

export function getAppBasepath(hash = import.meta.env.VITE_ELECTRON === 'true') {
  return hash
    ? '/'
    : (import.meta.env.BASE_URL.replace(/\/$/, '') || '/');
}

export function createAppRouter<TRouteTree extends AnyRoute>(
  routeTree: TRouteTree,
  options: { hash?: boolean; context?: Record<string, unknown>; scrollRestoration?: boolean } = {},
) {
  const hash = options.hash ?? import.meta.env.VITE_ELECTRON === 'true';
  return createRouter({
    routeTree,
    history: getAppHistory(hash),
    context: (options.context ?? undefined) as never,
    basepath: getAppBasepath(hash),
    parseSearch: parseCompatSearch,
    stringifySearch: stringifyCompatSearch,
    defaultPreload: false,
    scrollRestoration: options.scrollRestoration ?? false,
  });
}

// ─── Hooks ──────────────────────────────────────────────────────────────────

function useBaseLocation(): Location {
  // 使用已提交的 resolvedLocation，避免旧页面在 transition 等待期间先看到新地址并触发跳转副作用。
  const parsed = useRouterState({ select: (state) => state.resolvedLocation ?? state.location });
  return useMemo(() => toCompatLocation(parsed), [parsed]);
}

export function useLocation(): Location {
  const base = useBaseLocation();
  const page = useContext(PageRouteContext);
  if (page && page.pathname !== base.pathname) return page.location;
  return base;
}

export function useNavigate(): NavigateFunction {
  const router = useRouter();
  return useMemo<NavigateFunction>(() => {
    const fn = ((to: To | number, options?: NavigateOptions) => {
      if (typeof to === 'number') {
        if (to === -1) {
          router.history.back();
        } else if (to === 1) {
          router.history.forward();
        } else {
          window.history.go(to);
        }
        return;
      }
      const current = rawLocationOf(router);
      if (typeof to === 'string' && /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(to.trim())) {
        window.location.assign(to.trim());
        return;
      }
      navigateTarget(router, to, options, current);
    }) as NavigateFunction;
    return fn;
  }, [router]);
}

export function useSearchParams(): [
  URLSearchParams,
  (
    nextInit: URLSearchParams | string | Record<string, string> | ((prev: URLSearchParams) => URLSearchParams | string | Record<string, string>),
    options?: NavigateOptions,
  ) => void,
] {
  const location = useLocation();
  const router = useRouter();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const setSearchParams = useCallback((
    nextInit: URLSearchParams | string | Record<string, string> | ((prev: URLSearchParams) => URLSearchParams | string | Record<string, string>),
    options?: NavigateOptions,
  ) => {
    const routerLocation = router.state.location;
    const prev = new URLSearchParams(routerLocation.searchStr);
    const next = typeof nextInit === 'function' ? nextInit(prev) : nextInit;
    const parsed = parseTarget(
      {
        pathname: routerLocation.pathname,
        search: next,
        hash: routerLocation.hash ? `#${routerLocation.hash}` : '',
      },
      rawLocationOf(router),
    );
    const state = options?.state !== undefined ? options.state : stripInternalState(routerLocation.state);
    navigateTarget(router, parsed, { replace: options?.replace, state }, rawLocationOf(router));
  }, [router]);
  return [searchParams, setSearchParams];
}

export function useParams<
  T extends Record<string, string | undefined> = Record<string, string | undefined>,
>(): T {
  const page = useContext(PageRouteContext);
  const params = useTanstackParams({ strict: false });
  if (page) return page.params as T;
  return (params ?? {}) as T;
}

export function useOutletContext<T>(): T {
  const context = useContext(OutletContext);
  return context as T;
}

export function useNavigationType(): NavigationType {
  const router = useRouter();
  const [navigationType, setNavigationType] = useState<NavigationType>('POP');
  useEffect(() => {
    return router.history.subscribe((opts) => {
      const action = typeof opts.action === 'string' ? opts.action : opts.action?.type;
      if (action === 'PUSH') setNavigationType('PUSH');
      else if (action === 'REPLACE') setNavigationType('REPLACE');
      else setNavigationType('POP');
    });
  }, [router]);
  return navigationType;
}

export function useHref(to: To): string {
  const router = useRouter();
  const current = rawLocationOf(router);
  const target = parseTarget(to, current);
  const href = `${target.pathname || '/'}${target.search}${target.hash}`;
  const built = router.buildLocation({ href } as never);
  return built.maskedLocation?.publicHref ?? built.publicHref;
}

/** 可选读取当前 pathname：在 RouterProvider 之外（嵌入式列表、单测）返回 undefined。 */
export function useOptionalPathname(): string | undefined {
  const router = useRouter({ warn: false }) as AnyRouter | null;
  const subscribe = useCallback((listener: () => void) => (
    router ? router.subscribe('onResolved', listener) : () => {}
  ), [router]);
  return useSyncExternalStore(
    subscribe,
    () => router?.state.location.pathname,
    () => undefined,
  );
}

export interface LeaveGuardLocation {
  pathname: string;
  search: Record<string, string>;
}

export interface RouterLeaveGuardOptions {
  /** 仅当当前激活路径等于该路径时生效（防止保活隐藏页拦截其他页签导航）。 */
  pathname: string;
  enabled?: boolean;
  shouldBlock: (current: LeaveGuardLocation, next: LeaveGuardLocation) => boolean;
  /** 返回 true 表示拦截（留在当前页），false 表示允许离开。 */
  confirmBlock: () => Promise<boolean>;
  shouldWarnBeforeUnload: () => boolean;
}

/** 基于 TanStack Router 原生 blocker 的离开确认，替代原 UNSAFE_NavigationContext 劫持。 */
export function useRouterLeaveGuard({
  pathname,
  enabled = true,
  shouldBlock,
  confirmBlock,
  shouldWarnBeforeUnload,
}: RouterLeaveGuardOptions): void {
  const router = useRouter();
  const stateRef = useRef({ pathname, shouldBlock, confirmBlock, shouldWarnBeforeUnload });
  stateRef.current = { pathname, shouldBlock, confirmBlock, shouldWarnBeforeUnload };
  const shouldBlockFn = useCallback(async ({
    current,
    next,
  }: {
    current: LeaveGuardLocation;
    next: LeaveGuardLocation;
  }) => {
    const state = stateRef.current;
    if (router.state.location.pathname !== state.pathname) return false;
    if (!state.shouldBlock(current, next)) return false;
    return state.confirmBlock();
  }, [router]);
  const enableBeforeUnload = useCallback(() => {
    const state = stateRef.current;
    return router.state.location.pathname === state.pathname && state.shouldWarnBeforeUnload();
  }, [router]);
  useBlocker({
    shouldBlockFn: shouldBlockFn as never,
    enableBeforeUnload,
    disabled: !enabled,
  });
}

// ─── Components ─────────────────────────────────────────────────────────────

const OutletContext = createContext<unknown>(null);

export function Outlet({ context }: Readonly<{ context?: unknown }>) {
  if (context === undefined) return <TanstackOutlet />;
  return (
    <OutletContext.Provider value={context}>
      <TanstackOutlet />
    </OutletContext.Provider>
  );
}

export function Navigate({
  to,
  replace = false,
  state,
}: Readonly<{ to: To; replace?: boolean; state?: unknown }>) {
  const router = useRouter();
  const navigate = useNavigate();
  const navigatedRef = useRef(false);
  useEffect(() => {
    if (navigatedRef.current) return;
    navigatedRef.current = true;
    if (typeof to === 'string' && /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(to.trim())) {
      window.location.assign(to.trim());
      return;
    }
    navigateTarget(router, to, { replace, state }, rawLocationOf(router));
  }, [navigate, replace, router, state, to]);
  return null;
}

type LinkDomProps = Omit<ComponentPropsWithoutRef<'a'>, 'href' | 'onClick'> & {
  to: To;
  replace?: boolean;
  state?: unknown;
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
  children?: ReactNode;
  style?: CSSProperties;
};

export function Link({ to, replace, state, onClick, children, ...rest }: LinkDomProps) {
  const router = useRouter();
  const current = rawLocationOf(router);
  const target = parseTarget(to, current);
  const linkProps = useLinkProps({
    to: target.pathname || '/',
    search: parseCompatSearch(target.search),
    hash: target.hash ? target.hash.slice(1) : undefined,
    state,
    replace,
  } as unknown as Parameters<typeof useLinkProps>[0]);
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    if (linkProps.onClick && typeof linkProps.onClick === 'function') {
      (linkProps.onClick as (e: MouseEvent<HTMLAnchorElement>) => void)(event);
    }
  };
  return (
    <a {...(linkProps as ComponentPropsWithoutRef<'a'>)} {...rest} onClick={handleClick}>
      {children}
    </a>
  );
}

type NavLinkDomProps = Omit<LinkDomProps, 'className'> & {
  className?: string | ((state: { isActive: boolean }) => string | undefined);
  end?: boolean;
  caseSensitive?: boolean;
};

export function NavLink({ to, replace, state, onClick, children, className, end = false, ...rest }: NavLinkDomProps) {
  const router = useRouter();
  const current = rawLocationOf(router);
  const target = parseTarget(to, current);
  const pathname = router.state.location.pathname;
  const targetPath = target.pathname || '/';
  const isActive = pathname === targetPath || (!end && pathname.startsWith(`${targetPath}/`));
  const resolvedClassName = typeof className === 'function' ? className({ isActive }) : className;
  const linkProps = useLinkProps({
    to: targetPath,
    search: parseCompatSearch(target.search),
    hash: target.hash ? target.hash.slice(1) : undefined,
    state,
    replace,
  } as unknown as Parameters<typeof useLinkProps>[0]);
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented) return;
    if (linkProps.onClick && typeof linkProps.onClick === 'function') {
      (linkProps.onClick as (e: MouseEvent<HTMLAnchorElement>) => void)(event);
    }
  };
  return (
    <a
      {...(linkProps as ComponentPropsWithoutRef<'a'>)}
      {...rest}
      className={resolvedClassName}
      aria-current={isActive ? 'page' : undefined}
      onClick={handleClick}
    >
      {children}
    </a>
  );
}


