import { globalSearchTypes, type GlobalSearchType } from '@zenith/shared/platform';
import { GLOBAL_SEARCH_TYPE_LABELS } from '@/utils/global-search';

export type SearchHistoryEntry = {
  q: string;
  type?: GlobalSearchType;
  label: string;
};

export const SEARCH_HISTORY_LIMIT = 10;

const SEARCH_TYPE_SET = new Set<string>(globalSearchTypes);

export function searchHistoryLabel(q: string, type?: GlobalSearchType): string {
  return `${q}${type ? ` · ${GLOBAL_SEARCH_TYPE_LABELS[type]}` : ''}`;
}

function normalizeType(type: unknown): GlobalSearchType | undefined {
  return typeof type === 'string' && SEARCH_TYPE_SET.has(type) ? (type as GlobalSearchType) : undefined;
}

/** 把 localStorage / 调用方传入的任意值收敛为合法的历史条目；label 始终按当前类型文案重建。 */
export function normalizeSearchHistoryEntry(value: unknown): SearchHistoryEntry | null {
  if (!value || typeof value !== 'object') return null;
  const rawQuery = (value as { q?: unknown }).q;
  const q = typeof rawQuery === 'string' ? rawQuery.trim() : '';
  if (!q) return null;
  const type = normalizeType((value as { type?: unknown }).type);
  return { q, type, label: searchHistoryLabel(q, type) };
}

export function searchHistoryEntryKey(entry: SearchHistoryEntry): string {
  return `${entry.q.toLowerCase()}\u0000${entry.type ?? ''}`;
}

function sameSearchHistory(a: readonly SearchHistoryEntry[], b: readonly SearchHistoryEntry[]): boolean {
  return (
    a.length === b.length &&
    a.every((entry, index) => {
      const other = b[index];
      return other != null && entry.q === other.q && entry.type === other.type;
    })
  );
}

/**
 * 同类型下更短的查询视为输入过程中的中间态（ad → adm → admin）。
 * 依据列表顺序（新→旧）丢弃“更旧的前缀”，只保留最终查询。
 */
function isTypingPrefix(candidate: string, wanted: string): boolean {
  return candidate.length < wanted.length && wanted.toLowerCase().startsWith(candidate.toLowerCase());
}

/**
 * 校验、去重并清理最近搜索：
 * - 去掉空查询、非法类型与重复项（忽略大小写和首尾空格）；
 * - 丢被后续更长查询覆盖的输入中间态；
 * - 最多保留 limit 条，顺序保持传入时的新→旧。
 */
export function sanitizeSearchHistory(values: readonly unknown[], limit = SEARCH_HISTORY_LIMIT): SearchHistoryEntry[] {
  const entries: SearchHistoryEntry[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const entry = normalizeSearchHistoryEntry(value);
    if (!entry) continue;
    const key = searchHistoryEntryKey(entry);
    if (seen.has(key)) continue;
    if (entries.some((kept) => kept.type === entry.type && isTypingPrefix(entry.q, kept.q))) continue;
    seen.add(key);
    entries.push(entry);
    if (entries.length >= limit) break;
  }
  return entries;
}

/** 把一次搜索写入历史头部；已存在的条目只前移，不产生重复。 */
export function pushSearchHistory(
  values: readonly SearchHistoryEntry[],
  input: { q: string; type?: GlobalSearchType },
  limit = SEARCH_HISTORY_LIMIT,
): SearchHistoryEntry[] {
  const entry = normalizeSearchHistoryEntry(input);
  if (!entry) return values as SearchHistoryEntry[];
  const next = sanitizeSearchHistory([entry, ...values], limit);
  return sameSearchHistory(values, next) ? (values as SearchHistoryEntry[]) : next;
}
