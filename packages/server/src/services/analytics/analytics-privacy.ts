import { redactAnalyticsText, type AnalyticsEventPropertyDef } from '@zenith/shared/analytics';
import { redactBody } from '../../lib/sanitize';

function scrubStrings(value: unknown): unknown {
  if (typeof value === 'string') return redactAnalyticsText(value);
  if (Array.isArray(value)) return value.map(scrubStrings);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, scrubStrings(child)]));
  }
  return value;
}

/** 先按事件字典移除显式 PII，再清理通用敏感键、URL 和文本。 */
export function scrubAnalyticsProperties<T extends Record<string, unknown> | unknown[]>(
  value: T,
  schema?: readonly AnalyticsEventPropertyDef[] | null,
): T {
  const privateKeys = new Set(schema?.filter((field) => field.pii).map((field) => field.key));
  const filtered = privateKeys.size
    ? Object.fromEntries(Object.entries(value).filter(([key]) => !privateKeys.has(key)))
    : value;
  return scrubStrings(redactBody(filtered)) as T;
}
