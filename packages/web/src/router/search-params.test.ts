import { describe, expect, it } from 'vitest';
import { validateAdminSearchSearch } from './search-params';

describe('validateAdminSearchSearch', () => {
  it('keeps known string fields and drops empty values', () => {
    expect(validateAdminSearchSearch({
      q: 'admin',
      type: 'user',
      entityType: 'user',
      entityKey: '1',
    })).toEqual({
      q: 'admin',
      type: 'user',
      entityType: 'user',
      entityKey: '1',
    });

    expect(validateAdminSearchSearch({ q: '', type: '', entityType: '', entityKey: '' })).toEqual({
      q: undefined,
      type: undefined,
      entityType: undefined,
      entityKey: undefined,
    });
  });

  it('rejects unknown search types and non-string fields', () => {
    expect(validateAdminSearchSearch({
      q: 123,
      type: 'unknown',
      entityType: ['user'],
      entityKey: { id: 1 },
    })).toEqual({
      q: undefined,
      type: undefined,
      entityType: undefined,
      entityKey: undefined,
    });
  });

  it('accepts supported search types', () => {
    expect(validateAdminSearchSearch({ type: 'user' }).type).toBe('user');
    expect(validateAdminSearchSearch({ type: 'member' }).type).toBe('member');
  });
});
