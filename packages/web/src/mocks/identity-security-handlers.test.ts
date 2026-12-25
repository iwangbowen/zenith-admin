import { MOCK_ORIGIN } from '@/mocks/utils/origin';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { identitySecurityContract, authContract, type LoginRiskEvent } from '@zenith/shared/identity';
import { identitySecurityHandlers } from './handlers/identity-security';
import { authHandlers } from './handlers/auth';
import { mockUsers } from './data/users';
import { mockRoles } from './data/roles';
import { mockAccessToken } from './utils/auth';
import type { HttpHandler } from 'msw';

const originals = mockUsers.map((user) => ({ ...user, roles: [...user.roles] }));
const readerId = 100_010;

async function call(path: string, token?: string, body?: unknown) {
  const request = new Request(`${MOCK_ORIGIN}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const handler of [...identitySecurityHandlers, ...authHandlers]) {
    const result = await (handler as HttpHandler).run({ request, requestId: 'risk-test' });
    if (result?.response) return result.response;
  }
  throw new Error('No handler matched');
}

beforeEach(() => {
  mockUsers[1].tenantId = 1;
  const reader = { ...mockUsers[1].roles[0], id: readerId, menuIds: [2020], permissionCodes: [] };
  mockRoles.push(reader);
  mockUsers[1].roles = [reader];
});
afterEach(() => {
  const index = mockRoles.findIndex((role) => role.id === readerId);
  if (index >= 0) mockRoles.splice(index, 1);
  mockUsers.splice(0, mockUsers.length, ...originals.map((user) => ({ ...user, roles: [...user.roles] })));
});

describe('risk event Mock authorization and tenant scope', () => {
  const path = identitySecurityContract.riskEvents.fullPath;
  it('requires authentication and the dedicated read permission', async () => {
    expect((await call(path)).status).toBe(401);
    mockUsers[1].roles[0].menuIds = [2021];
    expect((await call(path, mockAccessToken(mockUsers[1].username))).status).toBe(403);
  });
  it('filters other tenants and totals before keyword matching and pagination', async () => {
    const token = mockAccessToken(mockUsers[1].username);
    const { data } = await (await call(path, token)).json();
    expect(data.total).toBe(1);
    expect(data.list.every((row: LoginRiskEvent) => row.tenantId === 1)).toBe(true);
    const searched = await (await call(`${path}?keyword=tenant-2`, token)).json();
    expect(searched.data).toMatchObject({ list: [], total: 0 });
  });
  it('gives ordinary platform accounts only platform records', async () => {
    mockUsers[1].tenantId = null;
    const { data } = await (await call(path, mockAccessToken(mockUsers[1].username))).json();
    expect(data.total).toBe(1);
    expect(data.list[0].tenantId).toBeNull();
  });
  it('keeps a super-admin tenant view through token refresh', async () => {
    const switched = await (
      await call(authContract.switchTenant.fullPath, mockAccessToken('admin'), { tenantId: 2 })
    ).json();
    const refreshed = await (
      await call(authContract.refresh.fullPath, undefined, { refreshToken: switched.data.refreshToken })
    ).json();
    const { data } = await (await call(path, refreshed.data.accessToken)).json();
    expect(data.total).toBe(1);
    expect(data.list[0].tenantId).toBe(2);
  });
  it('orders equal timestamps by descending ID in the global view', async () => {
    const { data } = await (await call(`${path}?pageSize=2`, mockAccessToken('admin', null))).json();
    expect(data.total).toBe(3);
    expect(data.list.map((row: LoginRiskEvent) => row.id)).toEqual([3, 2]);
  });
});

it('preserves the platform super-admin wildcard in the Demo session response', async () => {
  const response = await call(authContract.me.fullPath, mockAccessToken('admin'));
  expect(response.status).toBe(200);
  expect((await response.json()).data.permissions).toEqual(['*']);
});

it('keeps the selected viewing tenant in the Demo session response', async () => {
  const response = await call(authContract.me.fullPath, mockAccessToken('admin', 2));
  expect(response.status).toBe(200);
  expect((await response.json()).data.viewingTenantId).toBe(2);
});
