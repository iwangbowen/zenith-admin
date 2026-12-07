import type { ErrorGroup, ErrorGroupSort } from '@zenith/shared/analytics';

export function sortMockErrorGroups(groups: ErrorGroup[], { sortBy = 'lastSeenAt', sortOrder = 'desc' }: ErrorGroupSort) {
  const direction = sortOrder === 'asc' ? 1 : -1;
  return groups.toSorted((a, b) => {
    const comparison = sortBy === 'lastSeenAt'
      ? a.lastSeenAt.localeCompare(b.lastSeenAt)
      : a[sortBy] - b[sortBy];
    return comparison * direction || b.id - a.id;
  });
}
