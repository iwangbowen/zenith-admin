import { describe, expect, it } from 'vitest';
import { parseDbAdminColumnFilter, parseDbAdminFilterRange } from './db-admin-filters';

describe('db-admin column filters', () => {
  it('preserves legacy keywords and values containing a pipe', () => {
    expect(parseDbAdminColumnFilter('draft')).toEqual({ op: 'ilike', value: 'draft' });
    expect(parseDbAdminColumnFilter('eq|a|b')).toEqual({ op: 'eq', value: 'a|b' });
    expect(parseDbAdminColumnFilter('isnull|')).toEqual({ op: 'isnull', value: '' });
  });

  it('distinguishes date ranges from malformed or reversed bounds', () => {
    const encoded = parseDbAdminColumnFilter('between|["2026-01-02","2026-01-10"]');
    expect(encoded.op).toBe('between');
    expect(parseDbAdminFilterRange(encoded.value)).toEqual(['2026-01-02', '2026-01-10']);
    expect(parseDbAdminFilterRange('["2026-01-10","2026-01-02"]')).toBeNull();
    expect(parseDbAdminFilterRange('["2026-01-02",null]')).toBeNull();
    expect(parseDbAdminFilterRange('not a range')).toBeNull();
  });
});
