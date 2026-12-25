import { beforeEach, describe, expect, it } from 'vitest';
import { HttpResponse } from 'msw';
import type { AnyOperation } from '@zenith/shared/core';
import { MOCK_ORIGIN } from '@/mocks/utils/origin';
import { resetMockCommandState, runMockCommand } from '@/mocks/utils/command';
import { commandHandlers } from './commands';

const durableOp = {
  method: 'post',
  kind: 'json',
  fullPath: '/api/mock-command-status-probe',
  name: 'create',
  basePath: '/api/mock-command-status-probe',
  command: { type: 'mock.status.probe', execution: 'durable', idempotency: 'required' },
} as unknown as AnyOperation;

async function getCommand(id: string): Promise<{ status: number; body: Record<string, any> }> {
  const request = new Request(new URL(`/api/commands/${id}`, MOCK_ORIGIN), { method: 'GET' });
  for (const handler of commandHandlers) {
    const result = await (
      handler as unknown as { run: (args: unknown) => Promise<{ response?: Response } | null> }
    ).run({ request, requestId: crypto.randomUUID() });
    if (result?.response) return { status: result.response.status, body: await result.response.json() };
  }
  throw new Error('Missing command status handler');
}

beforeEach(() => resetMockCommandState());

describe('MSW 命令状态查询接口', () => {
  it('GET /api/commands/{id} 返回 durable 命令状态与结果', async () => {
    const accepted = await runMockCommand({
      op: durableOp,
      request: new Request('http://localhost:3000/api/mock-command-status-probe', {
        method: 'POST',
        headers: { 'idempotency-key': 'command-status-key-0001' },
      }),
      input: { body: { id: 7 } },
      run: async () => HttpResponse.json({ code: 0, message: 'ok', data: { id: 7 } }),
    });
    const { commandId } = ((await accepted.json()) as { data: { commandId: string } }).data;

    let body: Record<string, any> | undefined;
    for (let attempt = 0; attempt < 50; attempt++) {
      const result = await getCommand(commandId);
      expect(result.status).toBe(200);
      body = result.body;
      if (body.data.status === 'succeeded') break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(body?.data).toMatchObject({
      id: commandId,
      commandType: 'mock.status.probe',
      executionMode: 'durable',
      status: 'succeeded',
      result: { id: 7 },
    });
  });

  it('未知命令返回 404', async () => {
    const result = await getCommand('00000000-0000-4000-8000-000000000000');
    expect(result.status).toBe(404);
    expect(result.body.code).toBe(404);
  });
});
