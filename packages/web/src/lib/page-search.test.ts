import { describe, expect, it } from 'vitest';
import {
  booleanField,
  enumField,
  numberField,
  optionalEnumField,
  optionalNumberField,
  optionalStringField,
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
    expect(field.serialize(true)).toBe('true');
    expect(field.serialize(false)).toBeNull();

    expect(booleanField(false).parse(null)).toBe(false);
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
