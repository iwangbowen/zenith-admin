import { beforeEach, describe, expect, it } from 'vitest';
import { HttpResponse } from 'msw';
import type { AnyOperation } from '@zenith/shared/core';
import { getMockCommandStatus, resetMockCommandState, runMockCommand, type MockCommandExecution } from './command';

function operation(command: NonNullable<AnyOperation['command']>, method: 'POST' | 'PATCH' = 'POST'): AnyOperation {
  return {
    method,
    kind: 'json',
    fullPath: '/api/mock-command-probe',
    name: 'probe',
    basePath: '/api/mock-command-probe',
    command,
  } as unknown as AnyOperation;
}

function request(key?: string): Request {
  return new Request('http://localhost:3000/api/mock-command-probe', {
    method: 'POST',
    headers: key ? { 'idempotency-key': key } : undefined,
  });
}

function success(data: unknown, status = 200) {
  return HttpResponse.json({ code: 0, message: 'success', data }, { status });
}

async function run(
  op: AnyOperation,
  body: unknown,
  key?: string,
  resolver: () => Promise<Response> = async () => success({ ok: true }),
) {
  const execution: MockCommandExecution = {
    op,
    request: request(key),
    input: { body },
    run: resolver,
  };
  return runMockCommand(execution);
}

async function waitForTerminal(commandId: string) {
  const deadline = Date.now() + 2000;
  for (;;) {
    const status = getMockCommandStatus(commandId);
    if (status && ['succeeded', 'failed', 'cancelled'].includes(status.status)) return status;
    if (Date.now() >= deadline) throw new Error(`命令 ${commandId} 未结束`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

beforeEach(() => resetMockCommandState());

describe('MSW Command Kernel 语义', () => {
  const syncOp = operation({ type: 'mock.sync', execution: 'sync', idempotency: 'required', maxExecutionMs: 500 });
  const durableOp = operation({ type: 'mock.durable', execution: 'durable', idempotency: 'required' });
  const key = 'mock-command-key-0001';

  it('校验标准 Idempotency-Key 必填与格式', async () => {
    const missing = await run(syncOp, { a: 1 });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ reason: 'idempotency_key_required' });

    const invalid = await run(syncOp, { a: 1 }, 'short');
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ reason: 'idempotency_key_invalid' });
  });

  it('同步命令按 canonical body 重放结果并识别同键不同请求指纹冲突', async () => {
    let calls = 0;
    const resolver = async () => success({ count: ++calls });
    const first = await run(syncOp, { b: 2, a: 1 }, key, resolver);
    expect(first.status).toBe(200);
    expect(first.headers.get('Idempotency-Replayed')).toBe('false');
    const commandId = first.headers.get('Command-Id');
    expect(commandId).toBeTruthy();
    expect(await first.json()).toMatchObject({ data: { count: 1 } });

    const replay = await run(syncOp, { a: 1, b: 2 }, key, resolver);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(replay.headers.get('Command-Id')).toBe(commandId);
    expect(await replay.json()).toMatchObject({ data: { count: 1 } });
    expect(calls).toBe(1);

    const conflict = await run(syncOp, { a: 1, b: 3 }, key, resolver);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ reason: 'idempotency_key_conflict' });
    expect(calls).toBe(1);
  });

  it('同一同步命令并发中返回 425 Retry-After，超预算返回 503', async () => {
    const slowOp = operation({
      type: 'mock.sync.slow',
      execution: 'sync',
      idempotency: 'required',
      maxExecutionMs: 30,
    });
    const slowResolver = () => new Promise<Response>((resolve) => setTimeout(() => resolve(success({ ok: true })), 60));
    const inFlight = run(slowOp, { a: 1 }, key, slowResolver);
    await new Promise((resolve) => setTimeout(resolve, 1));
    const concurrent = await run(slowOp, { a: 1 }, key, slowResolver);
    expect(concurrent.status).toBe(425);
    expect(concurrent.headers.get('Retry-After')).toBe('1');
    expect(await concurrent.json()).toMatchObject({ reason: 'idempotency_in_progress' });

    const timedOut = await inFlight;
    expect(timedOut.status).toBe(503);
    expect(timedOut.headers.get('Retry-After')).toBe('1');
    expect(await timedOut.json()).toMatchObject({ reason: 'command_timeout' });
  });

  it('durable 命令返回 202，轮询状态得到最终结果且重放返回当前状态', async () => {
    const first = await run(durableOp, { orderId: 9 }, key, async () => success({ id: 9 }));
    expect(first.status).toBe(202);
    expect(first.headers.get('Idempotency-Replayed')).toBe('false');
    const accepted = ((await first.json()) as { data: { commandId: string; status: string; resourceRef: unknown } })
      .data;
    expect(accepted).toMatchObject({ status: 'pending', resourceRef: null });
    expect(first.headers.get('Location')).toBe(`/api/commands/${accepted.commandId}`);

    const finished = await waitForTerminal(accepted.commandId);
    expect(finished).toMatchObject({
      id: accepted.commandId,
      commandType: 'mock.durable',
      status: 'succeeded',
      resultStatus: 200,
      result: { id: 9 },
      error: null,
      errorCategory: null,
    });

    const replay = await run(durableOp, { orderId: 9 }, key, async () => success({ id: 999 }));
    expect(replay.status).toBe(202);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(await replay.json()).toMatchObject({
      data: { commandId: accepted.commandId, status: 'succeeded', resourceRef: null },
    });

    const conflict = await run(durableOp, { orderId: 10 }, key, async () => success({ id: 10 }));
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ reason: 'idempotency_key_conflict' });
  });

  it('durable 业务失败写入 failed 状态与错误分类', async () => {
    const response = await run(durableOp, { orderId: 1 }, key, async () =>
      HttpResponse.json({ code: 400, message: '订单不存在', data: null }, { status: 400 }),
    );
    const { commandId } = ((await response.json()) as { data: { commandId: string } }).data;
    const failed = await waitForTerminal(commandId);
    expect(failed).toMatchObject({
      status: 'failed',
      resultStatus: 400,
      message: '订单不存在',
      error: '订单不存在',
      errorCategory: 'validation',
      result: null,
    });
  });
});
