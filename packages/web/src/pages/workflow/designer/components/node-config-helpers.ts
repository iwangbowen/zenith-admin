/** 节点配置抽屉纯助手（原 NodeConfigDrawer.tsx 内嵌）。 */

export function stringifyHeadersOrBody(v: unknown): string {
  if (typeof v === 'string') return v;
  if (v == null) return '';
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return '';
  }
}

/** 将映射值（可能是对象或 JSON 字符串）规整为有序的键值对数组 */
export function asMappingPairs(v: unknown): Array<[string, string]> {
  let obj: Record<string, unknown> | null = null;
  if (typeof v === 'string' && v.trim()) {
    try {
      obj = JSON.parse(v);
    } catch {
      obj = null;
    }
  } else if (v && typeof v === 'object') {
    obj = v as Record<string, unknown>;
  }
  if (!obj || typeof obj !== 'object') return [];
  return Object.entries(obj).map(([k, val]) => [k, val == null ? '' : String(val)]);
}

export function formatFieldKeys(fieldKeys: unknown): string {
  if (Array.isArray(fieldKeys)) {
    return fieldKeys.join(',');
  }
  if (typeof fieldKeys === 'string') {
    return fieldKeys;
  }
  return '';
}
