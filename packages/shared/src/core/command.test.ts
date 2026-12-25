import { describe, expect, it } from 'vitest';
import {
  canonicalizeCommandValue,
  CommandCanonicalizationError,
  commandScopeKey,
  InvalidCommandKeyError,
  isValidIdempotencyKey,
  normalizeIdempotencyKey,
  serializeCanonicalCommandInput,
} from './command';

describe('Command Kernel canonical request', () => {
  it('does not depend on object key order and ignores undefined fields', () => {
    const left = serializeCanonicalCommandInput('demo.create', {
      params: { id: 1 },
      query: { b: '2', a: '1' },
      body: { z: undefined, nested: { b: 2, a: 1 }, list: [1, 2] },
    });
    const right = serializeCanonicalCommandInput('demo.create', {
      params: { id: 1 },
      query: { a: '1', b: '2' },
      body: { list: [1, 2], nested: { a: 1, b: 2 } },
    });
    expect(left).toBe(right);
    expect(left).toBe(
      '{"body":{"list":[1,2],"nested":{"a":1,"b":2}},"commandType":"demo.create","params":{"id":1},"query":{"a":"1","b":"2"}}',
    );
  });

  it('preserves null, normalizes -0 and keeps array order by default', () => {
    expect(canonicalizeCommandValue({ a: null, b: -0, c: [2, 1] })).toEqual({ a: null, b: 0, c: [2, 1] });
    expect(serializeCanonicalCommandInput('demo', { body: [1, 2] })).not.toBe(
      serializeCanonicalCommandInput('demo', { body: [2, 1] }),
    );
  });

  it('changes hash when commandType, null versus missing, or numbers differ', () => {
    const base = serializeCanonicalCommandInput('demo', { body: { a: null } });
    expect(base).not.toBe(serializeCanonicalCommandInput('other', { body: { a: null } }));
    expect(base).not.toBe(serializeCanonicalCommandInput('demo', { body: {} }));
    expect(serializeCanonicalCommandInput('demo', { body: { a: 1.0 } })).toBe(
      serializeCanonicalCommandInput('demo', { body: { a: 1 } }),
    );
  });

  it('rejects unsupported canonical values', () => {
    expect(() => canonicalizeCommandValue({ n: Number.NaN })).toThrow(CommandCanonicalizationError);
    expect(() => canonicalizeCommandValue({ n: Number.POSITIVE_INFINITY })).toThrow(CommandCanonicalizationError);
    expect(() => canonicalizeCommandValue({ n: 1n })).toThrow(CommandCanonicalizationError);
    expect(() => canonicalizeCommandValue({ d: new Date() })).toThrow(CommandCanonicalizationError);
    expect(() => canonicalizeCommandValue([undefined])).toThrow(CommandCanonicalizationError);
  });

  it('validates standard Idempotency-Key format', () => {
    expect(isValidIdempotencyKey('payment-order-0001')).toBe(true);
    expect(isValidIdempotencyKey('short')).toBe(false);
    expect(isValidIdempotencyKey('has space in key')).toBe(false);
    expect(normalizeIdempotencyKey('  payment-order-0001  ')).toBe('payment-order-0001');
    expect(normalizeIdempotencyKey(undefined)).toBeNull();
    expect(() => normalizeIdempotencyKey('short')).toThrow(InvalidCommandKeyError);
  });

  it('builds stable scope keys', () => {
    expect(commandScopeKey({ kind: 'user', tenantId: 7, actorId: 12 })).toBe('user:7:12');
    expect(commandScopeKey({ kind: 'member', tenantId: 8, actorId: 41 })).toBe('member:8:41');
    expect(commandScopeKey({ kind: 'system', tenantId: null })).toBe('system:platform:anonymous');
  });
});
