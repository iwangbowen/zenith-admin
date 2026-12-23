import type { CacheItem } from '@zenith/shared/platform';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import { formatSecondsHuman } from '@/utils/format';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

interface CategorySummary {
  /** 类型分布，多类型时为 `string 20 · hash 5` */
  types: string;
  /** 容量：string 累加字节数，集合类累加元素个数，单位不同分别展示 */
  capacity: string;
  /** 剩余 TTL 平均值（不含永久 / 已过期） */
  avgTtl: string;
  permanent: number;
  expiring: number;
  expired: number;
}

/** 汇总当前分类的键构成，供分类标题后的统计摘要使用 */
export function summarizeCategory(items: readonly CacheItem[]): CategorySummary {
  const typeCounts = new Map<string, number>();
  let stringBytes = 0;
  let collectionItems = 0;
  let hasCollection = false;
  let permanent = 0;
  let expiring = 0;
  let expired = 0;
  let ttlSum = 0;
  let ttlCount = 0;
  for (const item of items) {
    typeCounts.set(item.type, (typeCounts.get(item.type) ?? 0) + 1);
    if (item.type === 'string') {
      stringBytes += item.size;
    } else {
      hasCollection = true;
      collectionItems += item.size;
    }
    if (item.ttl === -1) {
      permanent += 1;
    } else if (item.ttl <= 0) {
      expired += 1;
    } else {
      ttlSum += item.ttl;
      ttlCount += 1;
      if (item.ttl < 300) expiring += 1;
    }
  }

  const typeEntries = [...typeCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const types =
    typeEntries.length > 1
      ? typeEntries.map(([type, count]) => `${type} ${count}`).join(' · ')
      : (typeEntries[0]?.[0] ?? EMPTY_PLACEHOLDER);

  const capacityParts: string[] = [];
  if (typeCounts.has('string')) capacityParts.push(formatBytes(stringBytes));
  if (hasCollection) capacityParts.push(`${collectionItems.toLocaleString()} 项`);

  return {
    types,
    capacity: capacityParts.join(' + ') || formatBytes(0),
    avgTtl: ttlCount > 0 ? formatSecondsHuman(Math.round(ttlSum / ttlCount)) : EMPTY_PLACEHOLDER,
    permanent,
    expiring,
    expired,
  };
}
