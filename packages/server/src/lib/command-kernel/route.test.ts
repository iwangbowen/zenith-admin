import { describe, expect, it, vi } from 'vitest';
import { OpenAPIHono } from '@hono/zod-openapi';
import * as z from 'zod';
import { defineContract, op } from '@zenith/shared/core';
import { defineAutoDurableContractRoute, defineContractRoute, defineDurableContractRoute } from '../contract-route';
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

const durableProbe = defineContract('/api/command-durable-probe', {
  create: op.post('/', {
    public: true,
    body: z.object({ name: z.string() }),
    response: z.object({ id: z.int() }),
    summary: 'durable probe',
    command: { type: 'probe.durable', execution: 'durable', idempotency: 'required' },
  }),
});

function buildDurableApp(accept: (c: never, ctx: never) => Promise<never>) {
  const router = new OpenAPIHono({ defaultHook: validationHook });
  router.openapiRoutes([
    defineDurableContractRoute(durableProbe.create, {
      accept: accept as never,
    }),
  ] as const);
  const app = new OpenAPIHono();
  app.route(durableProbe.basePath, router);
  return app;
}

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

  it('durable 路由缺少 Idempotency-Key 时返回 400 且不执行 accept', async () => {
    const accept = vi.fn();
    const app = buildDurableApp(accept as never);
    const res = await app.request('/api/command-durable-probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'demo' }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 400, reason: 'idempotency_key_required' });
    expect(accept).not.toHaveBeenCalled();
  });

  it('durable 契约在 OpenAPI 中声明 Idempotency-Key 与 202 Accepted', async () => {
    const app = buildDurableApp(vi.fn() as never);
    const res = await app.request('/api/command-durable-probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'demo' }),
    });
    expect(res.status).toBe(400);
    const { toRoute } = await import('../contract-route');
    const route = toRoute(durableProbe.create, {}) as unknown as {
      request: { headers?: { shape?: Record<string, unknown> } };
      responses: Record<number, unknown>;
    };
    expect(route.request.headers?.shape?.['idempotency-key']).toBeDefined();
    expect(route.responses[202]).toBeDefined();
  });

  it('defineContractRoute 拒绝 durable 操作，避免静默丢弃 handler', () => {
    expect(() =>
      defineContractRoute(durableProbe.create, {
        handler: vi.fn() as never,
      }),
    ).toThrow(/defineDurableContractRoute/);
    const auto = defineAutoDurableContractRoute(durableProbe.create, {
      prepare: () => undefined,
    }) as unknown as { route: { responses: Record<number, unknown> } };
    expect(auto.route.responses[202]).toBeDefined();
  });
});
