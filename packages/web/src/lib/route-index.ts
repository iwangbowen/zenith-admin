import { matchRoutePath, type RouteParams } from './route-match';

export interface IndexableRoute {
  path: string;
}

export interface RouteMatch<T> {
  route: T;
  params: RouteParams;
}

interface IndexedRoute<T> {
  route: T;
  order: number;
}

export interface RouteIndex<T extends IndexableRoute> {
  /** 按原始优先级返回所有匹配的路由；静态首段索引只扫描相关桶。 */
  match(pathname: string): RouteMatch<T>[];
}

function normalizePath(value: string): string {
  const withoutTrailing = value.length > 1 ? value.replace(/\/+$/, '') : value;
  return withoutTrailing || '/';
}

function staticFirstSegment(pattern: string): string | null {
  const normalized = normalizePath(pattern);
  if (normalized === '/' || normalized === '*' || normalized.startsWith('/*')) return null;
  const segment = normalized.split('/')[1] ?? '';
  if (!segment || segment.startsWith(':') || segment === '*' || segment === '**') return null;
  return segment.toLowerCase();
}

function pathFirstSegment(pathname: string): string {
  return (normalizePath(pathname).split('/')[1] ?? '').toLowerCase();
}

/**
 * 动态菜单路由首段索引：按路径第一段静态段分桶，避免每次导航遍历全部菜单路由；
 * 无静态首段的通配/纯参数模式进入兜底桶，并与桶内路由保持原始顺序。
 */
export function createRouteIndex<T extends IndexableRoute>(routes: readonly T[]): RouteIndex<T> {
  const buckets = new Map<string, IndexedRoute<T>[]>();
  const generic: IndexedRoute<T>[] = [];

  routes.forEach((route, order) => {
    const entry: IndexedRoute<T> = { route, order };
    const key = staticFirstSegment(route.path);
    if (key === null) {
      generic.push(entry);
      return;
    }
    const bucket = buckets.get(key);
    if (bucket) bucket.push(entry);
    else buckets.set(key, [entry]);
  });

  return {
    match(pathname: string): RouteMatch<T>[] {
      const bucket = buckets.get(pathFirstSegment(pathname)) ?? [];
      const matches: RouteMatch<T>[] = [];
      let bucketIndex = 0;
      let genericIndex = 0;

      while (bucketIndex < bucket.length || genericIndex < generic.length) {
        const next =
          genericIndex >= generic.length ||
          (bucketIndex < bucket.length && bucket[bucketIndex]!.order < generic[genericIndex]!.order)
            ? bucket[bucketIndex++]!
            : generic[genericIndex++]!;
        const params = matchRoutePath(next.route.path, pathname, { end: true });
        if (params) matches.push({ route: next.route, params });
      }
      return matches;
    },
  };
}
