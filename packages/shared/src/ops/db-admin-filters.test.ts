import { describe, expect, it } from 'vitest';
import {
  isCmsGenerationSchema,
  isDbAdminProtectedSchema,
  parseDbAdminColumnFilter,
  parseDbAdminFilterRange,
} from './db-admin-filters';

describe('CMS generation schemas', () => {
  it.each(['cms_generation_1', 'cms_generation_123_build'])('recognizes and protects %s', (schema) => {
    expect(isCmsGenerationSchema(schema)).toBe(true);
    expect(isDbAdminProtectedSchema(schema)).toBe(true);
  });

  it.each(['public', 'cms_generation', 'cms_generation_reports', 'cms_generation_123_backup'])(
    'keeps ordinary schema %s visible and outside the protection rule',
    (schema) => {
      expect(isCmsGenerationSchema(schema)).toBe(false);
      expect(isDbAdminProtectedSchema(schema)).toBe(false);
    },
  );

  it('still protects built-in and temporary schemas', () => {
    expect(isDbAdminProtectedSchema('drizzle')).toBe(true);
    expect(isDbAdminProtectedSchema('pg_toast_temp_3')).toBe(true);
  });
});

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
