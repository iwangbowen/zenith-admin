import { describe, expect, it } from 'vitest';
import { defineContract, op } from '@zenith/shared/core';
import {
  clearIntentIdempotencyKey,
  operationRequiresIdempotencyKey,
  resolveIntentIdempotencyKey,
  withIntentIdempotencyKey,
  type IntentKeyState,
} from './command-idempotency';

const contract = defineContract('/api/command-probe', {
  create: op.post('/', {
    access: 'authenticated',
    body: undefined,
    response: undefined,
    summary: 'probe',
    command: { type: 'probe.create', execution: 'sync', idempotency: 'required' },
  }),
  natural: op.put('/', {
    access: 'authenticated',
    summary: 'probe',
  }),
});

describe('command idempotency frontend helpers', () => {
  it('reuses one key per intent and rotates after clear or input change', () => {
    const state: IntentKeyState = { current: null };
    expect(operationRequiresIdempotencyKey(contract.create)).toBe(true);
    expect(operationRequiresIdempotencyKey(contract.natural)).toBe(false);

    const first = resolveIntentIdempotencyKey(contract.create, { body: { name: 'a' } }, state);
    const retry = resolveIntentIdempotencyKey(contract.create, { body: { name: 'a' } }, state);
    expect(first).toBeTruthy();
    expect(retry).toBe(first);

    const changed = resolveIntentIdempotencyKey(contract.create, { body: { name: 'b' } }, state);
    expect(changed).not.toBe(first);

    clearIntentIdempotencyKey(state);
    expect(resolveIntentIdempotencyKey(contract.create, { body: { name: 'b' } }, state)).not.toBe(changed);
  });

  it('keeps caller-provided keys and skips operations without required command', () => {
    const state: IntentKeyState = { current: null };
    expect(
      resolveIntentIdempotencyKey(
        contract.create,
        { headers: { 'Idempotency-Key': 'caller-provided-key-0001' }, body: {} },
        state,
      ),
    ).toBe('caller-provided-key-0001');
    expect(resolveIntentIdempotencyKey(contract.natural, { body: {} }, state)).toBeUndefined();
  });

  it('merges header into request options without overwriting existing key', () => {
    const merged = withIntentIdempotencyKey({ headers: { Authorization: 'Bearer x' } }, 'intent-key-0001');
    expect(new Headers(merged?.headers).get('idempotency-key')).toBe('intent-key-0001');
    const kept = withIntentIdempotencyKey({ headers: { 'Idempotency-Key': 'caller-key-0001' } }, 'intent-key-0002');
    expect(new Headers(kept?.headers).get('idempotency-key')).toBe('caller-key-0001');
  });
});
