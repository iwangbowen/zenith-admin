import { beforeEach, describe, expect, it } from 'vitest';
import {
  COMMAND_RECORDS_STORAGE_KEY,
  clearLegacyCommandStorage,
  commandAcceptedOf,
  commandAccountKey,
  commandStorageKey,
  forgetCommandId,
  getCommandRecordsSnapshot,
  listCommandRecords,
  recallCommandId,
  rememberCommandId,
  rememberCommandRecord,
  removeCommandRecord,
  resetCommandRecordsForTest,
} from './command-status';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
}

describe('durable command client registry', () => {
  beforeEach(() => {
    resetCommandRecordsForTest();
    globalThis.sessionStorage?.clear?.();
  });

  it('stores multiple commands keyed by account and commandId', () => {
    const storage = memoryStorage();
    rememberCommandRecord(
      {
        commandId: 'cmd-1',
        commandType: 'payment.order.create',
        operationKey: 'POST /api/payment/orders',
        clientKey: 'admin',
        accountKey: 'admin:7',
        createdAt: 1,
      },
      storage,
    );
    rememberCommandRecord(
      {
        commandId: 'cmd-2',
        commandType: 'payment.order.create',
        operationKey: 'POST /api/payment/orders',
        clientKey: 'admin',
        accountKey: 'admin:7',
        createdAt: 2,
      },
      storage,
    );
    expect(listCommandRecords(storage).map((record) => record.commandId)).toEqual(['cmd-2', 'cmd-1']);
    expect(commandStorageKey()).toBe(COMMAND_RECORDS_STORAGE_KEY);
    removeCommandRecord('cmd-2', storage);
    expect(listCommandRecords(storage).map((record) => record.commandId)).toEqual(['cmd-1']);
    expect(storage.getItem(COMMAND_RECORDS_STORAGE_KEY)).toContain('cmd-1');
  });

  it('clears legacy zenith:command:* single-command keys without touching unrelated storage', () => {
    const storage = memoryStorage();
    storage.setItem('zenith:command:payment.order', 'old-cmd');
    storage.setItem('zenith:command:mp.broadcast.send', 'old-cmd-2');
    storage.setItem('zenith:other', 'keep');
    clearLegacyCommandStorage(storage);
    expect(storage.getItem('zenith:command:payment.order')).toBeNull();
    expect(storage.getItem('zenith:command:mp.broadcast.send')).toBeNull();
    expect(storage.getItem('zenith:other')).toBe('keep');
  });

  it('keeps legacy scope helpers working on top of the multi-record ledger', () => {
    const storage = memoryStorage();
    rememberCommandId('payment.order', 'cmd-1', storage);
    expect(recallCommandId('payment.order', storage)).toBe('cmd-1');
    expect(getCommandRecordsSnapshot().length).toBeGreaterThanOrEqual(0);
    forgetCommandId('payment.order', storage);
    expect(recallCommandId('payment.order', storage)).toBeNull();
  });

  it('uses a dedicated account namespace for public commands', () => {
    expect(commandAccountKey('public')).toBe('public');
  });

  it('recognizes accepted command responses only', () => {
    expect(commandAcceptedOf({ commandId: 'c1', status: 'pending', resourceRef: null })).toEqual({
      commandId: 'c1',
      status: 'pending',
      resourceRef: null,
    });
    expect(
      commandAcceptedOf({ commandId: 'c1', status: 'pending', resourceRef: { type: 'payment.order', id: 1 } }),
    ).toEqual({
      commandId: 'c1',
      status: 'pending',
      resourceRef: { type: 'payment.order', id: 1 },
    });
    expect(commandAcceptedOf({ orderNo: 'PO1' })).toBeNull();
    expect(commandAcceptedOf({ commandId: 'c1', status: 'unknown', resourceRef: null })).toBeNull();
  });
});
