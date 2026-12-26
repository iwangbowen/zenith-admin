import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import type { AnyOperation, ApiResponse } from '@zenith/shared/core';
import { defineContract, op } from '@zenith/shared/core';
import { apiRaw, type ApiClient } from '@/lib/contract-query';
import { clearDirectIntentStatesForTest } from '@/lib/command-idempotency';
import { getCommandRecordsSnapshot, rememberCommandRecord, resetCommandRecordsForTest } from '@/lib/command-status';

const contract = defineContract('/api/command-client-probe', {
  create: op.post('/', {
    access: 'authenticated',
    body: z.object({ name: z.string() }),
    response: z.object({ id: z.int() }),
    summary: 'probe',
    command: { type: 'probe.client.create', execution: 'sync', idempotency: 'required' },
  }),
  durable: op.post('/durable', {
    access: 'authenticated',
    body: z.object({ name: z.string() }),
    response: z.object({ id: z.int() }),
    summary: 'durable probe',
    command: { type: 'probe.client.durable', execution: 'durable', idempotency: 'required' },
  }),
});

function successful(data: unknown) {
  return { code: 0, message: 'ok', data };
}

type FakeClient = ApiClient & {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
};

function fakeClient(overrides: {
  post?: (url: string, body?: unknown, options?: { headers?: HeadersInit }) => Promise<ApiResponse<unknown>>;
  get?: (url: string, options?: { headers?: HeadersInit }) => Promise<ApiResponse<unknown>>;
}): FakeClient {
  const client = {
    get: vi.fn(overrides.get ?? (async () => successful({ id: 1 }))),
    post: vi.fn(overrides.post ?? (async () => successful({ id: 1 }))),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  };
  return client as unknown as FakeClient;
}

function idempotencyKeyOf(client: FakeClient, call = 0): string | null {
  const args = client.post.mock.calls[call] as [string, unknown, { headers?: HeadersInit }?] | undefined;
  return new Headers(args?.[2]?.headers).get('idempotency-key');
}

beforeEach(() => {
  clearDirectIntentStatesForTest();
  resetCommandRecordsForTest();
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('direct apiRaw intent key lifecycle', () => {
  it('reuses a key while transient failures persist and rotates after success or 409', async () => {
    let response: ApiResponse<unknown> = { code: 503, message: 'busy', data: null };
    const client = fakeClient({ post: async () => response });
    const first = await apiRaw(contract.create, { body: { name: 'a' } }, { client });
    expect(first.code).toBe(503);
    const key1 = idempotencyKeyOf(client, 0);
    expect(key1).toBeTruthy();

    response = { code: 425, message: 'in progress', data: null };
    await apiRaw(contract.create, { body: { name: 'a' } }, { client });
    expect(idempotencyKeyOf(client, 1)).toBe(key1);

    response = { code: 409, message: 'conflict', data: null };
    await apiRaw(contract.create, { body: { name: 'a' } }, { client });
    expect(idempotencyKeyOf(client, 2)).toBe(key1);

    response = successful({ id: 7 });
    await apiRaw(contract.create, { body: { name: 'a' } }, { client });
    const key3 = idempotencyKeyOf(client, 3);
    expect(key3).not.toBe(key1);

    await apiRaw(contract.create, { body: { name: 'a' } }, { client });
    expect(idempotencyKeyOf(client, 4)).not.toBe(key3);
  });

  it('preserves the key on network errors and rotates when the input changes', async () => {
    let fail = true;
    const client = fakeClient({
      post: async () => {
        if (fail) throw new TypeError('network down');
        return successful({ id: 2 });
      },
    });
    await expect(apiRaw(contract.create, { body: { name: 'a' } }, { client })).rejects.toThrow('network down');
    const key1 = idempotencyKeyOf(client, 0);

    fail = false;
    await apiRaw(contract.create, { body: { name: 'a' } }, { client });
    expect(idempotencyKeyOf(client, 1)).toBe(key1);

    const key2 = idempotencyKeyOf(client, 1);
    await apiRaw(contract.create, { body: { name: 'b' } }, { client });
    expect(idempotencyKeyOf(client, 2)).not.toBe(key2);
  });

  it('tracks durable acceptance globally and clears the intent key on terminal failure', async () => {
    const accepted = {
      commandId: '11111111-1111-4111-8111-111111111111',
      status: 'pending',
      resourceRef: null,
    };
    const statusViews = [{ status: 'failed', resultStatus: 422, error: 'validation failed' }];
    const client = fakeClient({
      post: async () => ({ code: 0, message: 'accepted', data: accepted }),
      get: async () => {
        const view = statusViews.shift();
        return successful(
          view ?? {
            id: accepted.commandId,
            commandType: 'probe.client.durable',
            executionMode: 'durable',
            status: 'succeeded',
            resultStatus: 200,
            message: null,
            resourceRef: null,
            result: { id: 9 },
            error: null,
            errorCategory: null,
            createdAt: '',
            updatedAt: '',
            completedAt: null,
          },
        );
      },
    });
    const failed = await apiRaw(contract.durable, { body: { name: 'a' } }, { client });
    expect(failed.code).toBe(422);
    expect(getCommandRecordsSnapshot().some((record) => record.commandId === accepted.commandId)).toBe(false);
    const key1 = idempotencyKeyOf(client, 0);

    const succeeded = await apiRaw(contract.durable, { body: { name: 'a' } }, { client });
    expect(succeeded).toMatchObject({ code: 0, data: { id: 9 } });
    expect(idempotencyKeyOf(client, 1)).not.toBe(key1);

    // 显式传入 Idempotency-Key 由调用方控制，apiRaw 不覆盖
    const explicit = fakeClient({ post: async () => successful({ id: 3 }) });
    await apiRaw(
      contract.create,
      { body: { name: 'a' } },
      {
        client: explicit,
        headers: { 'idempotency-key': 'caller-key-0001' },
      },
    );
    expect(idempotencyKeyOf(explicit, 0)).toBe('caller-key-0001');
  });

  it('keeps an accepted durable command record when awaiting the status times out', async () => {
    vi.useFakeTimers();
    try {
      const accepted = {
        commandId: '22222222-2222-4222-8222-222222222222',
        status: 'pending',
        resourceRef: null,
      };
      const client = fakeClient({
        post: async () => ({ code: 0, message: 'accepted', data: accepted }),
        get: async () =>
          successful({
            id: accepted.commandId,
            commandType: 'probe.client.durable',
            executionMode: 'durable',
            status: 'pending',
            resultStatus: null,
            message: null,
            resourceRef: null,
            result: null,
            error: null,
            errorCategory: null,
            createdAt: '',
            updatedAt: '',
            completedAt: null,
          }),
      });
      const pending = apiRaw(contract.durable, { body: { name: 'timeout' } }, { client });
      await vi.advanceTimersByTimeAsync(31_000);
      const result = await pending;
      expect(result.code).toBe(504);
      expect(getCommandRecordsSnapshot().map((record) => record.commandId)).toContain(accepted.commandId);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('recorded command helper', () => {
  it('stores only serializable metadata', () => {
    rememberCommandRecord({
      commandId: '33333333-3333-4333-8333-333333333333',
      commandType: 'probe.client.durable',
      operationKey: 'POST /api/command-client-probe/durable',
      clientKey: 'public',
      accountKey: 'public',
      createdAt: 42,
    });
    expect(getCommandRecordsSnapshot()[0]).toMatchObject({
      commandId: '33333333-3333-4333-8333-333333333333',
      clientKey: 'public',
    });
  });
});

// Keep AnyOperation referenced for type checks of test-local fixtures.
export type _ProbeOperation = AnyOperation;
