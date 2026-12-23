import { describe, expect, it } from 'vitest';
import {
  booleanField,
  enumField,
  jsonField,
  normalizePageSearch,
  numberField,
  numberOptionField,
  optionalEnumField,
  optionalNumberField,
  optionalStringField,
  stringArrayField,
  stringField,
} from './page-search';

describe('page search field builders', () => {
  it('parses and serializes strings', () => {
    const field = stringField('fallback');
    expect(field.parse(null)).toBe('fallback');
    expect(field.parse('')).toBe('');
    expect(field.parse('hello')).toBe('hello');
    expect(field.serialize('hello')).toBe('hello');
    expect(field.serialize('')).toBeNull();

    const optional = optionalStringField();
    expect(optional.parse(null)).toBeUndefined();
    expect(optional.parse('')).toBeUndefined();
    expect(optional.parse('hello')).toBe('hello');
    expect(optional.serialize(undefined)).toBeNull();
    expect(optional.serialize('')).toBeNull();
    expect(optional.serialize('hello')).toBe('hello');
  });

  it('parses and serializes finite numbers', () => {
    const number = numberField(7);
    expect(number.parse(null)).toBe(7);
    expect(number.parse('abc')).toBe(7);
    expect(number.parse('2.5')).toBe(2.5);
    expect(number.serialize(2.5)).toBe('2.5');
    expect(number.serialize(Number.NaN)).toBeNull();

    const optional = optionalNumberField({ integer: true, positive: true });
    expect(optional.parse(null)).toBeUndefined();
    expect(optional.parse('')).toBeUndefined();
    expect(optional.parse('2')).toBe(2);
    expect(optional.parse('0')).toBeUndefined();
    expect(optional.parse('-1')).toBeUndefined();
    expect(optional.parse('1.5')).toBeUndefined();
    expect(optional.serialize(undefined)).toBeNull();
    expect(optional.serialize(2)).toBe('2');
  });

  it('parses and serializes booleans', () => {
    const field = booleanField(true);
    expect(field.parse(null)).toBe(true);
    expect(field.parse('true')).toBe(true);
    expect(field.parse('1')).toBe(true);
    expect(field.parse('false')).toBe(false);
    expect(field.serialize(true)).toBeNull();
    expect(field.serialize(false)).toBe('false');
    expect(field.parse(field.serialize(false) ?? null)).toBe(false);
    expect(field.parse('invalid')).toBe(true);

    expect(booleanField(false).parse(null)).toBe(false);
  });

  it('limits numeric select fields to their displayed options', () => {
    const field = numberOptionField([7, 30, 90], 30);
    expect(field.parse('7')).toBe(7);
    expect(field.parse('0')).toBe(30);
    expect(field.parse('8')).toBe(30);
    expect(field.serialize(30)).toBeNull();
    expect(field.serialize(90)).toBe('90');
  });

  it('parses and serializes JSON arrays and objects', () => {
    const tags = stringArrayField();
    expect(tags.parse(null)).toEqual([]);
    expect(tags.parse('["a","b"]')).toEqual(['a', 'b']);
    expect(tags.parse('{"bad":true}')).toEqual([]);
    expect(tags.parse('not-json')).toEqual([]);
    expect(tags.serialize(['a', 'b'])).toBe('["a","b"]');

    const range = jsonField<[number, number]>(
      [1, 2],
      (value): value is [number, number] =>
        Array.isArray(value) && value.length === 2 && value.every((item) => typeof item === 'number'),
    );
    expect(range.parse('[3,4]')).toEqual([3, 4]);
    expect(range.parse('[3]')).toEqual([1, 2]);
    expect(range.serialize(undefined as unknown as [number, number])).toBeNull();
  });

  it('normalizes invalid or non-canonical params while preserving unknown params', () => {
    const schema = {
      tab: enumField(['all', 'unread'] as const, 'all'),
      page: optionalNumberField({ integer: true, positive: true }),
      flag: booleanField(false),
      keep: stringField(''),
    };
    const normalized = normalizePageSearch(
      schema,
      new URLSearchParams('tab=bogus&page=01&flag=false&keep=yes&other=x'),
    );
    expect(normalized.toString()).toBe('tab=all&page=1&keep=yes&other=x');

    const valid = new URLSearchParams('tab=unread&page=2&flag=true&keep=yes');
    expect(normalizePageSearch(schema, valid).toString()).toBe(valid.toString());
  });

  it('validates enum values and keeps defaults', () => {
    const tabs = ['all', 'unread'] as const;
    const tab = enumField(tabs, 'all');
    expect(tab.parse(null)).toBe('all');
    expect(tab.parse('bogus')).toBe('all');
    expect(tab.parse('unread')).toBe('unread');
    expect(tab.serialize('unread')).toBe('unread');

    const optional = optionalEnumField(tabs);
    expect(optional.parse(null)).toBeUndefined();
    expect(optional.parse('bogus')).toBeUndefined();
    expect(optional.parse('unread')).toBe('unread');
    expect(optional.serialize(undefined)).toBeNull();
    expect(optional.serialize('unread')).toBe('unread');
  });
});
