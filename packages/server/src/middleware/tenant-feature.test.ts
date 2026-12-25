import { Hono } from 'hono';
import { contextStorage } from 'hono/context-storage';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const configMock = vi.hoisted(() => ({ multiTenantMode: true }));
vi.mock('../config', () => ({ config: configMock }));

const packageMock = vi.hoisted(() => ({ getTenantPackageFeatureSet: vi.fn() }));
vi.mock('../lib/tenant-package', () => packageMock);
vi.mock('../lib/tenant', () => ({
  isPlatformAdmin: (user: TestUser) => user.roles.includes('super_admin') && user.tenantId === null,
}));

import {
  registerTenantFeatureMount,
  resetTenantFeatureMounts,
  resolveTenantFeatureByPath,
  tenantFeatureGate,
} from './tenant-feature';

interface TestUser {
  userId: number;
  username: string;
  tenantId: number | null;
  roles: string[];
}

function buildApp(user?: TestUser, member?: { tenantId: number | null }, feature?: 'chat' | 'ai') {
  const app = new Hono();
  app.use('*', contextStorage());
  app.use('*', async (c, next) => {
    if (user) c.set('user' as never, user as never);
    if (member) c.set('member' as never, member as never);
    await next();
  });
  app.get('/api/chat/conversations', tenantFeatureGate(feature), (c) => c.json({ ok: true }));
  app.get('/api/chatbot/other', tenantFeatureGate(feature), (c) => c.json({ ok: true }));
  return app;
}

describe('tenant feature gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configMock.multiTenantMode = true;
    resetTenantFeatureMounts();
    registerTenantFeatureMount('/api/chat', 'chat');
  });

  it('resolves the longest matching mount prefix with path boundaries', () => {
    registerTenantFeatureMount('/api/chat/admin', 'chat');
    expect(resolveTenantFeatureByPath('/api/chat/conversations')).toBe('chat');
    expect(resolveTenantFeatureByPath('/api/chat/admin/list')).toBe('chat');
    expect(resolveTenantFeatureByPath('/api/chatbot/other')).toBeUndefined();
    expect(resolveTenantFeatureByPath('/api/chat-extra')).toBeUndefined();
  });

  it('rejects a tenant user when the tenant package lacks the feature', async () => {
    packageMock.getTenantPackageFeatureSet.mockResolvedValueOnce(new Set(['workflow']));
    const app = buildApp({ userId: 1, username: 'u', tenantId: 7, roles: [] });
    const res = await app.request('/api/chat/conversations');
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 403 });
    expect(packageMock.getTenantPackageFeatureSet).toHaveBeenCalledWith(7);
  });

  it('allows a tenant user when the package includes the feature', async () => {
    packageMock.getTenantPackageFeatureSet.mockResolvedValueOnce(new Set(['chat']));
    const app = buildApp({ userId: 1, username: 'u', tenantId: 7, roles: [] });
    expect((await app.request('/api/chat/conversations')).status).toBe(200);
  });

  it('treats a disabled package (empty feature set) as fail-closed', async () => {
    packageMock.getTenantPackageFeatureSet.mockResolvedValueOnce(new Set());
    const app = buildApp({ userId: 1, username: 'u', tenantId: 7, roles: [] });
    expect((await app.request('/api/chat/conversations')).status).toBe(403);
  });

  it('treats an unbound tenant (null feature set) as unlimited features', async () => {
    packageMock.getTenantPackageFeatureSet.mockResolvedValueOnce(null);
    const app = buildApp({ userId: 1, username: 'u', tenantId: 7, roles: [] });
    expect((await app.request('/api/chat/conversations')).status).toBe(200);
  });

  it('does not gate platform super admins or tenantless users', async () => {
    const admin = buildApp({ userId: 1, username: 'admin', tenantId: null, roles: ['super_admin'] });
    expect((await admin.request('/api/chat/conversations')).status).toBe(200);
    const tenantless = buildApp({ userId: 2, username: 'ops', tenantId: null, roles: [] });
    expect((await tenantless.request('/api/chat/conversations')).status).toBe(200);
    expect(packageMock.getTenantPackageFeatureSet).not.toHaveBeenCalled();
  });

  it('gates members by their tenant package', async () => {
    packageMock.getTenantPackageFeatureSet.mockResolvedValueOnce(new Set());
    const app = buildApp(undefined, { tenantId: 9 });
    expect((await app.request('/api/chat/conversations')).status).toBe(403);
    expect(packageMock.getTenantPackageFeatureSet).toHaveBeenCalledWith(9);
  });

  it('skips the gate for non-feature routes and single-tenant deployments', async () => {
    configMock.multiTenantMode = false;
    const app = buildApp({ userId: 1, username: 'u', tenantId: 7, roles: [] });
    expect((await app.request('/api/chat/conversations')).status).toBe(200);
    expect(packageMock.getTenantPackageFeatureSet).not.toHaveBeenCalled();
  });
});
