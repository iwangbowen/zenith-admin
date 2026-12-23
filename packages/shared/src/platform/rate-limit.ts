import type { RateLimitAlgorithm, RateLimitKeyType, RateLimitMode } from './constants';
export const RATE_LIMIT_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export const RATE_LIMIT_FAIL_MODES = ['open', 'closed'] as const;
export const RATE_LIMIT_DECISIONS = ['allowed', 'blocked', 'monitored', 'banned', 'exempt', 'degraded'] as const;
export const RATE_LIMIT_DECISION_LABELS: Record<(typeof RATE_LIMIT_DECISIONS)[number], string> = {
  allowed: '放行',
  blocked: '超限拦截',
  monitored: '观察命中',
  banned: '临时封禁',
  exempt: '豁免',
  degraded: '故障放行',
};
export interface RateLimitWindow {
  windowMs: number;
  limit: number;
}
export interface RateLimitOptions {
  methods?: string[];
  extraWindows?: RateLimitWindow[];
  failMode?: 'open' | 'closed';
  alertUserIds?: number[];
  alertCooldownSeconds?: number;
}
export interface RateLimitMatchPolicy {
  name: string;
  keyType: RateLimitKeyType;
  enabled: boolean;
  pathPatterns: readonly string[];
  priority: number;
  methods?: readonly string[];
  mode?: RateLimitMode;
  algorithm?: RateLimitAlgorithm;
}
const PATH_PATTERN_CACHE_MAX = 512;
const pathPatternCache = new Map<string, RegExp>();

function compileRateLimitPathPattern(pattern: string): RegExp {
  const suffix = pattern.endsWith('/*');
  const core = suffix ? pattern.slice(0, -2) : pattern;
  const source = core
    .split('/')
    .map((segment) => {
      if (segment === '*' || (segment.startsWith('{') && segment.endsWith('}')) || segment.startsWith(':'))
        return '[^/]+';
      return Array.from(segment)
        .map((char) =>
          ('.*+?^$()|[]{}' + String.fromCharCode(92)).includes(char) ? String.fromCharCode(92) + char : char,
        )
        .join('');
    })
    .join('/');
  return new RegExp('^' + source + (suffix ? '(?:/.*)?' : '') + '$');
}

export function rateLimitPathMatches(pattern: string, path: string): boolean {
  let compiled = pathPatternCache.get(pattern);
  if (!compiled) {
    compiled = compileRateLimitPathPattern(pattern);
    if (pathPatternCache.size >= PATH_PATTERN_CACHE_MAX) {
      const oldest = pathPatternCache.keys().next().value;
      if (oldest !== undefined) pathPatternCache.delete(oldest);
    }
    pathPatternCache.set(pattern, compiled);
  }
  return compiled.test(path);
}
export function rateLimitMatches(rule: RateLimitMatchPolicy, method: string, path: string): boolean {
  return (
    rule.pathPatterns.some((pattern) => rateLimitPathMatches(pattern, path)) &&
    (!rule.methods?.length || rule.methods.includes(method.toUpperCase()))
  );
}
export function selectRateLimitRule<T extends RateLimitMatchPolicy>(
  rules: readonly T[],
  method: string,
  path: string,
  identityStage: boolean,
): T | undefined {
  let selected: T | undefined;
  for (const rule of rules) {
    if (!rule.enabled || (rule.keyType === 'user') !== identityStage) continue;
    if (!rateLimitMatches(rule, method, path)) continue;
    if (
      !selected ||
      rule.priority > selected.priority ||
      (rule.priority === selected.priority && rule.name.localeCompare(selected.name) < 0)
    ) {
      selected = rule;
    }
  }
  return selected;
}
export function rateLimitSummary(rule: {
  windowMs: number;
  limit: number;
  extraWindows?: readonly RateLimitWindow[];
}): string {
  return [{ windowMs: rule.windowMs, limit: rule.limit }, ...(rule.extraWindows ?? [])]
    .map((w) => (w.windowMs >= 60000 ? w.windowMs / 60000 + '分钟' : w.windowMs / 1000 + '秒') + ' / ' + w.limit + '次')
    .join('；');
}
