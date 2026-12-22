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

interface CompiledRoutePattern {
  regex: RegExp;
  keys: string[];
  optionalKeys: Set<string>;
  patternSegments: string[];
  hasSplat: boolean;
}

const compiledRoutePatterns = new Map<string, CompiledRoutePattern>();
const MAX_COMPILED_PATTERNS = 2000;

function compileRoutePattern(normalizedPattern: string, end: boolean, caseSensitive: boolean): CompiledRoutePattern {
  const cacheKey = `${caseSensitive ? '1' : '0'}:${end ? '1' : '0'}:${normalizedPattern}`;
  const cached = compiledRoutePatterns.get(cacheKey);
  if (cached) return cached;

  const patternSegments = normalizedPattern.split('/').slice(1);
  const keys: string[] = [];
  const optionalKeys = new Set<string>();
  let hasSplat = false;
  let regexSource = '^';

  for (const segment of patternSegments) {
    if (segment === '*' || segment === '**') {
      hasSplat = true;
      keys.push('*');
      regexSource += '(?:/(.*))?';
      continue;
    }
    if (segment.startsWith(':')) {
      const optional = segment.endsWith('?');
      const name = optional ? segment.slice(1, -1) : segment.slice(1);
      if (optional) optionalKeys.add(name);
      keys.push(name);
      regexSource += optional ? '(?:/([^/]+))?' : '/([^/]+)';
      continue;
    }
    regexSource += `/${segment.replace(/[.+^${}()|[\]\\]/g, '\\$&')}`;
  }
  if (end) regexSource += '$';
  else regexSource += '(?:/.*)?$';

  const compiled: CompiledRoutePattern = {
    regex: new RegExp(regexSource, caseSensitive ? '' : 'i'),
    keys,
    optionalKeys,
    patternSegments,
    hasSplat,
  };
  if (compiledRoutePatterns.size >= MAX_COMPILED_PATTERNS) compiledRoutePatterns.clear();
  compiledRoutePatterns.set(cacheKey, compiled);
  return compiled;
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

  const compiled = compileRoutePattern(normalizedPattern, end, caseSensitive);
  const match = compiled.regex.exec(normalizedPath);
  if (!match) return null;

  // 快速路径：`end` 时段数不一致且没有 splat 直接失败（regex 已保证，保留做可读性说明）
  if (end && !compiled.hasSplat) {
    const pathSegmentCount = normalizedPath.split('/').length - 1;
    if (pathSegmentCount !== compiled.patternSegments.length) return null;
  }

  const params: RouteParams = {};
  let captureIndex = 1;
  for (const key of compiled.keys) {
    if (key === '*') {
      params['*'] = safeDecode(match[captureIndex] ?? '');
    } else {
      const value = match[captureIndex];
      if (value !== undefined) params[key] = safeDecode(value);
      else if (!compiled.optionalKeys.has(key)) return null;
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
