/**
 * 路径模式匹配（供菜单路由、shell 预取与后台页面分发器共用）。
 *
 * 支持 `:param` 路径参数与 `*` splat，语义对齐原 React Router `matchPath({ end: true })`
 * 在项目内的用法：按 `/` 分段匹配、可带尾斜杠、参数值做一次 URL 解码。
 */

export type RouteParams = Record<string, string>;

export interface MatchPathOptions {
  path?: string;
  end?: boolean;
  caseSensitive?: boolean;
}

function normalizePath(value: string): string {
  const withoutTrailing = value.length > 1 ? value.replace(/\/+$/, '') : value;
  return withoutTrailing || '/';
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function matchRoutePath(
  pattern: string,
  pathname: string,
  options: { end?: boolean; caseSensitive?: boolean } = {},
): RouteParams | null {
  const { end = true, caseSensitive = false } = options;
  const normalizedPattern = normalizePath(pattern);
  const normalizedPath = normalizePath(pathname);
  if (normalizedPattern === '*') return { '*': normalizedPath.slice(1) };
  if (normalizedPattern === normalizedPath) return {};

  const patternSegments = normalizedPattern.split('/').slice(1);
  const pathSegments = normalizedPath.split('/').slice(1);
  const keys: string[] = [];
  let regexSource = '^';

  for (const segment of patternSegments) {
    if (segment === '*' || segment === '**') {
      keys.push('*');
      regexSource += '(?:/(.*))?';
      continue;
    }
    if (segment.startsWith(':')) {
      const optional = segment.endsWith('?');
      const name = optional ? segment.slice(1, -1) : segment.slice(1);
      keys.push(name);
      regexSource += optional ? '(?:/([^/]+))?' : '/([^/]+)';
      continue;
    }
    regexSource += `/${segment.replace(/[.+^${}()|[\]\\]/g, '\\$&')}`;
  }
  if (end) regexSource += '$';
  else regexSource += '(?:/.*)?$';

  const regex = new RegExp(regexSource, caseSensitive ? '' : 'i');
  const match = regex.exec(normalizedPath);
  if (!match) return null;

  // 快速路径：`end` 时段数不一致且没有 splat 直接失败（regex 已保证，保留做可读性说明）
  if (end && !patternSegments.includes('*') && !patternSegments.includes('**') && pathSegments.length !== patternSegments.length) {
    return null;
  }

  const params: RouteParams = {};
  let captureIndex = 1;
  for (const key of keys) {
    if (key === '*') {
      params['*'] = safeDecode(match[captureIndex] ?? '');
    } else {
      const value = match[captureIndex];
      if (value !== undefined) params[key] = safeDecode(value);
      else if (!patternSegments.find((segment) => segment === `:${key}?`)) return null;
    }
    captureIndex += 1;
  }
  return params;
}

export function matchPath(
  options: MatchPathOptions,
  pathname: string,
): RouteParams | null {
  return matchRoutePath(options.path ?? '*', pathname, {
    end: options.end ?? true,
    caseSensitive: options.caseSensitive ?? false,
  });
}
