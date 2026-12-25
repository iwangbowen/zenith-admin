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
  menu(6, '/system/cache'),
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
    expect(isPermissionAvailable('system:cache:list', null, false)).toBe(false);
    expect(isPermissionAvailable('system:cache:update', null, false)).toBe(false);
    expect(isPermissionAvailable('system:cache:delete', null, false)).toBe(false);
    expect(isPermissionAvailable('system:cache:list', null, true)).toBe(true);
    expect(isPermissionAvailable('system:tenant:list', null, true)).toBe(true);
    expect(isPermissionAvailable('system:user:list', null, false)).toBe(true);
  });

  it('rejects operation permissions that are only referenced by platform-limited endpoints', () => {
    for (const code of [
      'system:menu:create',
      'system:menu:update',
      'system:menu:delete',
      'system:region:create',
      'system:region:update',
      'system:region:delete',
      'system:async-task:config',
      'system:async-task:cleanup',
    ]) {
      expect(isPermissionAvailable(code, null, false), code).toBe(false);
      expect(isPermissionAvailable(code, null, true), code).toBe(true);
    }
    // 脱敏策略写操作同样仅平台超管可执行（即使权限目录只读接口也接受该权限码）
    expect(isPermissionAvailable('system:data-mask:update', null, false)).toBe(false);
    expect(isPermissionAvailable('system:data-mask:update', null, true)).toBe(true);
    // 同一权限码同时被租户可用接口引用时仍应保留
    expect(isPermissionAvailable('system:file:list', null, false)).toBe(true);
  });
});
