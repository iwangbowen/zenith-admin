import { beforeEach, describe, expect, it, vi } from 'vitest';

const deployment = vi.hoisted(() => ({ multiTenantMode: true }));
vi.mock('../config', () => ({ config: deployment }));

import { availableNavigation, isPermissionAvailable } from './page-access';

function menu(id: number, path: string) {
  return {
    id,
    parentId: 0,
    title: path,
    type: 'menu' as const,
    status: 'enabled' as const,
    featureKey: null,
    path,
    permission: null,
  };
}

const rows = [
  menu(1, '/system/users'),
  menu(2, '/system/tenants'),
  menu(3, '/system/tenant-packages'),
  menu(4, '/system/license'),
  menu(5, '/system/sql-monitor'),
];

describe('platform-only pages and permissions', () => {
  beforeEach(() => {
    deployment.multiTenantMode = true;
  });

  it('hides platform-only pages from tenant navigation but keeps them for platform admins', () => {
    expect(availableNavigation(rows, null, false).map((row) => row.path)).toEqual(['/system/users']);
    expect(availableNavigation(rows, null, true).map((row) => row.path)).toEqual(rows.map((row) => row.path));
  });

  it('keeps platform-only pages visible in single-tenant deployments', () => {
    deployment.multiTenantMode = false;
    expect(availableNavigation(rows, null, false).map((row) => row.path)).toEqual(rows.map((row) => row.path));
  });

  it('rejects explicit platform-only permission codes for tenant scopes', () => {
    expect(isPermissionAvailable('system:tenant:list', null, false)).toBe(false);
    expect(isPermissionAvailable('system:tenant-package:list', null, false)).toBe(false);
    expect(isPermissionAvailable('system:license:view', null, false)).toBe(false);
    expect(isPermissionAvailable('system:tenant:list', null, true)).toBe(true);
    expect(isPermissionAvailable('system:user:list', null, false)).toBe(true);
  });
});
