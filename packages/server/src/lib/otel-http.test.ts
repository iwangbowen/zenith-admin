import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { Tracer } from '@opentelemetry/api';

vi.mock('../config', () => ({
  config: { otel: { enabled: true, serviceName: 'test-service', serviceVersion: '1.0.0' } },
}));

import { createHttpInstrumentationMiddleware } from './otel-http';

interface FakeSpan {
  name: string;
  attributes: Record<string, unknown>;
  setAttribute(key: string, value: unknown): void;
  setStatus(): void;
  recordException(): void;
  updateName(name: string): void;
  end(): void;
}

function createFakeTracer(): { tracer: Tracer; spans: FakeSpan[] } {
  const spans: FakeSpan[] = [];
  const tracer = {
    startActiveSpan(
      name: string,
      options: { attributes?: Record<string, unknown> },
      _parent: unknown,
      fn: (span: FakeSpan) => unknown,
    ) {
      const span: FakeSpan = {
        name,
        attributes: { ...(options.attributes ?? {}) },
        setAttribute(key, value) {
          this.attributes[key] = value;
        },
        setStatus() {},
        recordException() {},
        updateName(next) {
          this.name = next;
        },
        end() {
          spans.push(this);
        },
      };
      return fn(span);
    },
  } as unknown as Tracer;
  return { tracer, spans };
}

describe('createHttpInstrumentationMiddleware', () => {
  it('uses the matched endpoint template for the span name and http.route', async () => {
    const { tracer, spans } = createFakeTracer();
    const app = new Hono();
    app.use('*', createHttpInstrumentationMiddleware(tracer));
    app.get('/api/probe/:id', (c) => c.json({ ok: true }));

    await app.request('/api/probe/7');

    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      name: 'GET /api/probe/:id',
      attributes: { 'http.route': '/api/probe/:id' },
    });
  });

  it('keeps the CMS catch-all as a stable route after next()', async () => {
    const { tracer, spans } = createFakeTracer();
    const app = new Hono();
    app.use('*', createHttpInstrumentationMiddleware(tracer));
    app.get('*', (c) => c.text(c.req.path));

    await app.request('/news/2026/hello');

    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      name: 'GET /*',
      attributes: { 'http.route': '/*' },
    });
  });
});
