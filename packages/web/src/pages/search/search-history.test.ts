import { describe, expect, it } from 'vitest';
import { pushSearchHistory, sanitizeSearchHistory, type SearchHistoryEntry } from './search-history';

const entry = (q: string, type?: SearchHistoryEntry['type']): SearchHistoryEntry => ({
  q,
  type,
  label: q,
});

describe('sanitizeSearchHistory', () => {
  it('drops shorter typing intermediates and keeps the final query', () => {
    const result = sanitizeSearchHistory([
      entry('admin'),
      entry('admi'),
      entry('adm'),
      entry('ad'),
      entry("a'd"),
    ]);
    expect(result.map((item) => item.q)).toEqual(['admin', "a'd"]);
  });

  it('deduplicates by trimmed, case-insensitive query and rebuilds labels', () => {
    const result = sanitizeSearchHistory([
      { q: ' Admin ', type: 'user' },
      { q: 'admin', type: 'user' },
      { q: 'admin' },
    ]);
    expect(result).toEqual([
      { q: 'Admin', type: 'user', label: 'Admin · 用户' },
      { q: 'admin', type: undefined, label: 'admin' },
    ]);
  });

  it('ignores empty, malformed and unknown type entries', () => {
    const result = sanitizeSearchHistory([
      null,
      { q: '   ' },
      { q: 'order' },
      { q: 'order', type: 'not-a-type' },
      'admin',
    ]);
    expect(result).toEqual([
      { q: 'order', type: undefined, label: 'order' },
    ]);
  });

  it('honors the limit and keeps newest first', () => {
    const values = Array.from({ length: 15 }, (_, index) => entry(`query-${index}`));
    expect(sanitizeSearchHistory(values)).toHaveLength(10);
    expect(sanitizeSearchHistory(values)[0]?.q).toBe('query-0');
  });
});

describe('pushSearchHistory', () => {
  it('promotes an existing query to the front without duplicating it', () => {
    const result = pushSearchHistory([entry('admin'), entry('order')], { q: ' admin ' });
    expect(result.map((item) => item.q)).toEqual(['admin', 'order']);
  });

  it('removes typing intermediates when the final query is recorded', () => {
    const result = pushSearchHistory([entry('admi'), entry('adm'), entry('order')], { q: 'admin' });
    expect(result.map((item) => item.q)).toEqual(['admin', 'order']);
  });

  it('keeps the same query under different type filters', () => {
    const result = pushSearchHistory([entry('admin', 'user')], { q: 'admin' });
    expect(result.map((item) => [item.q, item.type])).toEqual([
      ['admin', undefined],
      ['admin', 'user'],
    ]);
  });
});
