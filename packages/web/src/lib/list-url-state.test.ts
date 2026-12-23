import { describe, expect, it } from 'vitest';
import { idQuery, keywordQuery, queryBool, queryEnum } from '@zenith/shared/core';
import {
  decodeListFilters,
  encodeListFilters,
  listUrlPage,
  listUrlPageSize,
  parseListUrlValue,
} from './list-url-state';

describe('list URL state', () => {
  it('validates contract filters independently and ignores fixed fields', () => {
    const fields = {
      keyword: keywordQuery(),
      status: queryEnum(['open', 'closed']),
      archived: queryBool(),
      parentId: idQuery(),
      siteId: idQuery(),
    };
    const raw = JSON.stringify({
      keyword: 'A+B',
      status: 'invalid',
      archived: false,
      parentId: '21',
      siteId: 90,
      unknown: 'x',
    });
    expect(decodeListFilters(raw, {}, fields, ['siteId'])).toEqual({ keyword: 'A+B', archived: false, parentId: 21 });
    expect(decodeListFilters('{', {}, fields, [])).toBeUndefined();
  });

  it('round trips dates, false, zero and cleared filters', () => {
    const defaults = { range: null, enabled: false, count: 1, status: 'open', ignored: undefined };
    const range = [new Date('2026-11-01T00:00:00Z'), new Date('2026-11-03T00:00:00Z')];
    const raw = encodeListFilters({ range, enabled: false, count: 0, status: undefined }, defaults);
    expect(decodeListFilters(raw, defaults, { status: queryEnum(['open']) }, [])).toMatchObject({ status: undefined });
    expect(decodeListFilters(raw, defaults, undefined, [])).toMatchObject({
      range,
      enabled: false,
      count: 0,
      status: undefined,
    });
  });

  it('rejects fractions, negative pages and oversized page sizes', () => {
    expect(parseListUrlValue(listUrlPage, '3')).toBe(3);
    expect(parseListUrlValue(listUrlPage, '-1')).toBeUndefined();
    expect(parseListUrlValue(listUrlPage, '1.2')).toBeUndefined();
    expect(parseListUrlValue(listUrlPageSize, '201')).toBeUndefined();
  });
});
