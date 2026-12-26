import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { SpanStatusCode, type Tracer } from '@opentelemetry/api';

vi.mock('../config', () => ({
  config: { otel: { enabled: true, serviceName: 'test-service', serviceVersion: '1.0.0' } },
}));

import { createHttpInstrumentationMiddleware, sanitizeHttpSpanUrl } from './otel-http';

interface FakeSpan {
  name: string;
  attributes: Record<string, unknown>;
  status: { code?: number; message?: string } | undefined;
  exceptions: unknown[];
  setAttribute(key: string, value: unknown): void;
  setStatus(status: { code?: number; message?: string }): void;
  recordException(error: unknown): void;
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
        status: undefined,
        exceptions: [],
        setAttribute(key, value) {
          this.attributes[key] = value;
        },
        setStatus(status) {
          this.status = status;
        },
        recordException(error) {
          this.exceptions.push(error);
        },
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
    app.use('*', createHttpInstrumentationMiddleware({ tracer }));
    app.get('/api/probe/:id', (c) => c.json({ ok: true }));

    await app.request('/api/probe/7');

    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      name: 'GET /api/probe/:id',
      attributes: { 'http.route': '/api/probe/:id' },
    });
  });

  it('sanitizes url.full without query strings and normalizes identifier segments', async () => {
    const { tracer, spans } = createFakeTracer();
    const app = new Hono();
    app.use('*', createHttpInstrumentationMiddleware({ tracer }));
    app.get('/api/probe/:id', (c) => c.json({ ok: true }));

    await app.request('/api/probe/42?token=secret');

    expect(spans[0]?.attributes['url.full']).toBe('http://localhost/api/probe/:id');
    expect(JSON.stringify(spans[0]?.attributes)).not.toContain('secret');
    expect(sanitizeHttpSpanUrl('not-a-url?token=secret')).toBe('not-a-url');
  });

  it('records errors once through @hono/otel for 5xx responses', async () => {
    const { tracer, spans } = createFakeTracer();
    const app = new Hono();
    app.use('*', createHttpInstrumentationMiddleware({ tracer }));
    app.get('/api/fail', () => {
      throw new Error('boom');
    });
    app.onError((_error, c) => c.json({ message: 'failed' }, 500));

    const response = await app.request('/api/fail');

    expect(response.status).toBe(500);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.status).toMatchObject({ code: SpanStatusCode.ERROR, message: 'boom' });
    expect(spans[0]?.exceptions).toHaveLength(1);
  });

  it('keeps the CMS catch-all as a stable route after next()', async () => {
    const { tracer, spans } = createFakeTracer();
    const app = new Hono();
    app.use('*', createHttpInstrumentationMiddleware({ tracer }));
    app.get('*', (c) => c.text(c.req.path));

    await app.request('/news/2026/hello');

    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      name: 'GET /*',
      attributes: { 'http.route': '/*' },
    });
  });
});
