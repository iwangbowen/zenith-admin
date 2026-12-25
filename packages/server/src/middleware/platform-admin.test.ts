import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

const deployment = vi.hoisted(() => ({ multiTenantMode: true }));
vi.mock('../config', () => ({
  config: {
    get multiTenantMode() {
      return deployment.multiTenantMode;
    },
    log: { level: 'silent', dir: 'logs', maxFiles: '30d' },
    redis: { keyPrefix: 'test:' },
    jwtSecret: 'unit-test-only-fake-secret',
  },
}));
vi.mock('../lib/context', () => ({ currentUser: vi.fn() }));

import { currentExplicitDbScope } from '../db/scope';
import type { JwtPayload } from './auth';
import { platformAdminOnly } from './platform-admin';

function buildApp(user: JwtPayload, options?: { onlyInMultiTenant?: boolean }) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('user', user);
    await next();
  });
  app.get('/target', platformAdminOnly(options), (c) =>
    c.json({ scope: currentExplicitDbScope(), data: { ok: true } }),
  );
  return app;
}

describe('platformAdminOnly', () => {
  it('forces platform scope even while a platform admin is viewing a tenant', async () => {
    deployment.multiTenantMode = true;
    const res = await buildApp({
      userId: 1,
      username: 'admin',
      roles: ['super_admin'],
      tenantId: null,
      viewingTenantId: 7,
    }).request('/target');
    expect(res.status).toBe(200);
    expect((await res.json()).scope).toEqual({
      mode: 'platform',
      actorUserId: 1,
      reason: 'platform-only-route',
    });
  });

  it('rejects tenant administrators', async () => {
    deployment.multiTenantMode = true;
    const res = await buildApp({
      userId: 2,
      username: 'tenant-admin',
      roles: ['super_admin'],
      tenantId: 7,
    }).request('/target');
    expect(res.status).toBe(403);
  });

  it('skips multi-tenant-only restriction when single-tenant mode is off', async () => {
    deployment.multiTenantMode = false;
    const res = await buildApp(
      { userId: 2, username: 'user', roles: [], tenantId: null },
      { onlyInMultiTenant: true },
    ).request('/target');
    expect(res.status).toBe(200);
    expect((await res.json()).scope).toBeUndefined();
  });
});
