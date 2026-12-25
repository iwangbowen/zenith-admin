import { describe, expect, it } from 'vitest';
import {
  commandAcceptedOf,
  commandStorageKey,
  forgetCommandId,
  recallCommandId,
  rememberCommandId,
} from './command-status';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

describe('durable command client helpers', () => {
  it('remembers and clears command ids per scope', () => {
    const storage = memoryStorage();
    rememberCommandId('payment.order', 'cmd-1', storage);
    expect(recallCommandId('payment.order', storage)).toBe('cmd-1');
    expect(commandStorageKey('payment.order')).toBe('zenith:command:payment.order');
    expect(storage.getItem(commandStorageKey('payment.order'))).toBe('cmd-1');
    forgetCommandId('payment.order', storage);
    expect(recallCommandId('payment.order', storage)).toBeNull();
  });

  it('recognizes accepted command responses only', () => {
    expect(commandAcceptedOf({ commandId: 'c1', status: 'pending', resourceRef: null })).toEqual({
      commandId: 'c1',
      status: 'pending',
      resourceRef: null,
    });
    expect(
      commandAcceptedOf({ commandId: 'c1', status: 'pending', resourceRef: { type: 'payment.order', id: 1 } }),
    ).toEqual({ commandId: 'c1', status: 'pending', resourceRef: { type: 'payment.order', id: 1 } });
    expect(commandAcceptedOf({ orderNo: 'PO1' })).toBeNull();
    expect(commandAcceptedOf({ commandId: 'c1', status: 'unknown', resourceRef: null })).toBeNull();
  });
});
