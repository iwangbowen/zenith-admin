import { describe, expect, it, vi } from 'vitest';
import { OpenAPIHono } from '@hono/zod-openapi';
import * as z from 'zod';
import { defineContract, op } from '@zenith/shared/core';
import { defineContractRoute } from '../contract-route';
import { validationHook } from '../openapi-schemas';

const probe = defineContract('/api/command-route-probe', {
  create: op.post('/', {
    public: true,
    body: z.object({ name: z.string() }),
    response: z.object({ id: z.int() }),
    summary: 'probe',
    command: { type: 'probe.create', execution: 'sync', idempotency: 'required' },
  }),
});

function buildApp(handler: (c: unknown) => Response) {
  const router = new OpenAPIHono({ defaultHook: validationHook });
  router.openapiRoutes([
    defineContractRoute(probe.create, {
      handler: handler as never,
    }),
  ] as const);
  const app = new OpenAPIHono();
  app.route(probe.basePath, router);
  return app;
}

describe('Command Kernel 契约路由包装', () => {
  it('缺少 Idempotency-Key 时返回结构化 400 且不执行 handler', async () => {
    const handler = vi.fn(() => new Response('{}', { status: 200 }));
    const app = buildApp(handler as never);
    const res = await app.request('/api/command-route-probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'demo' }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 400, reason: 'idempotency_key_required' });
    expect(handler).not.toHaveBeenCalled();
  });

  it('Idempotency-Key 格式非法时返回结构化 400', async () => {
    const handler = vi.fn(() => new Response('{}', { status: 200 }));
    const app = buildApp(handler as never);
    const res = await app.request('/api/command-route-probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'short' },
      body: JSON.stringify({ name: 'demo' }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 400, reason: 'idempotency_key_invalid' });
    expect(handler).not.toHaveBeenCalled();
  });
});
