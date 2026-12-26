import { redactAnalyticsText, stripAnalyticsUrl } from '@zenith/shared/analytics';

/** 遥测文本统一脱敏与截断：移除 URL 查询/片段、凭证、邮箱、手机号等敏感形态。 */
export function sanitizeTelemetryText(value: unknown, maxLength = 512): string {
  let raw = '';
  if (typeof value === 'string') raw = value;
  else if (value instanceof Error) raw = value.message;
  else if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') raw = String(value);
  else if (value !== null && value !== undefined) {
    try {
      raw = JSON.stringify(value) ?? '';
    } catch {
      raw = '';
    }
  }
  const redacted = redactAnalyticsText(raw)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 ***')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '***')
    .replace(
      /\b(password|passwd|secret|token|authorization|api[_-]?key|access[_-]?token|refresh[_-]?token)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      '$1=***',
    );
  return redacted.slice(0, maxLength);
}

/** 保留可定位的 URL（origin + path），去掉查询参数、片段和用户凭证。 */
export function sanitizeTelemetryUrl(value: unknown, maxLength = 512): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const base = typeof globalThis.location !== 'undefined' ? globalThis.location.href : 'http://localhost/';
  try {
    const url = new URL(value, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    return `${url.origin}${url.pathname}`.slice(0, maxLength);
  } catch {
    return stripAnalyticsUrl(value).slice(0, maxLength) || undefined;
  }
}

/** 仅保留脱敏后的路径，用于低基数属性与 Span 名称。 */
export function normalizeUrlPath(pathname: string, maxLength = 256): string {
  const normalized = (pathname || '/')
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, '/:id')
    .replace(/\/[0-9a-f]{16,}(?=\/|$)/gi, '/:id')
    .replace(/\/\d{2,}(?=\/|$)/g, '/:id');
  return (normalized || '/').slice(0, maxLength);
}

export function stripUrlQuery(value: string): string {
  return value.split(/[?#]/, 1)[0] ?? value;
}
