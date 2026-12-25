import { describe, expect, it, vi } from 'vitest';

vi.mock('../config', () => ({ config: { multiTenantMode: true } }));

import { resolveDbScope, scopeFromUser, scopeLogFields, withSystemDbScope } from './scope';

describe('DB 租户作用域解析', () => {
  it('平台超管默认进入 platform 作用域，切换租户后进入对应 tenant 作用域', () => {
    expect(scopeFromUser({ userId: 1, roles: ['super_admin'], tenantId: null })).toEqual({
      mode: 'platform',
      actorUserId: 1,
      reason: 'platform-admin',
    });
    expect(scopeFromUser({ userId: 1, roles: ['super_admin'], tenantId: null, viewingTenantId: 7 })).toEqual({
      mode: 'tenant',
      tenantId: 7,
      actorUserId: 1,
      reason: 'platform-viewing-tenant',
    });
  });

  it('普通租户用户进入 tenant 作用域，无租户归属进入 tenantless 作用域', () => {
    expect(scopeFromUser({ userId: 9, roles: ['admin'], tenantId: 3 })).toEqual({
      mode: 'tenant',
      tenantId: 3,
    });
    expect(scopeFromUser({ userId: 10, roles: ['admin'], tenantId: null })).toEqual({
      mode: 'tenantless',
      actorUserId: 10,
    });
  });

  it('无请求上下文且无显式作用域时返回 undefined（fail-closed）', () => {
    expect(resolveDbScope()).toBeUndefined();
  });

  it('withSystemDbScope 提供显式 system 作用域', async () => {
    await withSystemDbScope('test:system', () => {
      expect(resolveDbScope()).toEqual({ mode: 'system', reason: 'test:system' });
    });
  });

  it('withSystemDbScope 在 thenable 延迟执行时仍保留作用域', async () => {
    const thenable = {
      then(onFulfilled: (value: string) => unknown) {
        return Promise.resolve(resolveDbScope() ? 'scoped' : 'missing').then(onFulfilled);
      },
    } as PromiseLike<string>;
    await expect(withSystemDbScope('test:thenable', () => thenable)).resolves.toBe('scoped');
  });

  it('结构化日志字段携带 tenantScope / tenantId / actorUserId', () => {
    expect(scopeLogFields(undefined)).toEqual({});
    expect(scopeLogFields({ mode: 'tenant', tenantId: 7 })).toEqual({ tenantScope: 'tenant', tenantId: 7 });
    expect(scopeLogFields({ mode: 'tenant', tenantId: 7, actorUserId: 1 })).toEqual({
      tenantScope: 'tenant',
      tenantId: 7,
      actorUserId: 1,
    });
    expect(scopeLogFields({ mode: 'platform', actorUserId: 1 })).toEqual({
      tenantScope: 'platform',
      actorUserId: 1,
    });
    expect(scopeLogFields({ mode: 'tenantless', actorUserId: 9 })).toEqual({
      tenantScope: 'tenantless',
      actorUserId: 9,
    });
    expect(scopeLogFields({ mode: 'system', reason: 'seed' })).toEqual({ tenantScope: 'system' });
  });
});
