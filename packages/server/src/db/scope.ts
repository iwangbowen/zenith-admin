import { AsyncLocalStorage } from 'node:async_hooks';
import { tryGetContext } from 'hono/context-storage';
import { config } from '../config';

export type DbScope =
  | { mode: 'tenant'; tenantId: number; actorUserId?: number; reason?: string }
  | { mode: 'platform'; actorUserId?: number; reason?: string }
  | { mode: 'tenantless'; actorUserId?: number; reason?: string }
  | { mode: 'system'; reason: string };

const explicitScope = new AsyncLocalStorage<DbScope>();

export function currentExplicitDbScope(): DbScope | undefined {
  return explicitScope.getStore();
}

function isPromiseLike<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

export function withDbScope<T>(scope: DbScope, fn: () => T | PromiseLike<T>): Promise<T> {
  let result: T | PromiseLike<T> | undefined;
  let failure: unknown;
  let failed = false;
  explicitScope.run(scope, () => {
    try {
      result = fn();
    } catch (error) {
      failure = error;
      failed = true;
    }
  });
  if (failed) throw failure;
  if (!isPromiseLike<T>(result as T | PromiseLike<T>)) return Promise.resolve(result as T);
  return new Promise<T>((resolve, reject) => {
    explicitScope.run(scope, () => {
      (result as PromiseLike<T>).then(resolve, reject);
    });
  });
}

export function withSystemDbScope<T>(reason: string, fn: () => T | PromiseLike<T>): Promise<T> {
  return withDbScope({ mode: 'system', reason }, fn);
}

type ScopeUser = {
  userId?: number;
  roles?: readonly string[];
  tenantId?: number | null;
  viewingTenantId?: number | null;
};

export function scopeFromUser(user: ScopeUser): DbScope {
  if (!config.multiTenantMode) return { mode: 'system', reason: 'single-tenant' };
  const isPlatformAdmin = (user.roles ?? []).includes('super_admin') && (user.tenantId ?? null) === null;
  if (isPlatformAdmin) {
    if (typeof user.viewingTenantId === 'number') {
      return {
        mode: 'tenant',
        tenantId: user.viewingTenantId,
        actorUserId: user.userId,
        reason: 'platform-viewing-tenant',
      };
    }
    return { mode: 'platform', actorUserId: user.userId, reason: 'platform-admin' };
  }
  if (typeof user.tenantId === 'number') return { mode: 'tenant', tenantId: user.tenantId };
  return { mode: 'tenantless', actorUserId: user.userId };
}

type HonoContextLike = {
  get: (key: string) => unknown;
};

export function resolveDbScope(): DbScope | undefined {
  const explicit = explicitScope.getStore();
  if (explicit) return explicit;

  const ctx = tryGetContext<never>() as HonoContextLike | undefined;
  if (!ctx) return undefined;

  const user = ctx.get('user') as ScopeUser | undefined;
  if (user) return scopeFromUser(user);

  const member = ctx.get('member') as { memberId?: number; tenantId?: number | null } | undefined;
  if (member) {
    if (!config.multiTenantMode) return { mode: 'system', reason: 'single-tenant' };
    return typeof member.tenantId === 'number'
      ? { mode: 'tenant', tenantId: member.tenantId }
      : { mode: 'tenantless', actorUserId: member.memberId };
  }

  const openPrincipal = ctx.get('openPrincipal') as { tenantId?: number | null; userId?: number | null } | undefined;
  if (openPrincipal) {
    if (!config.multiTenantMode) return { mode: 'system', reason: 'single-tenant' };
    return typeof openPrincipal.tenantId === 'number'
      ? { mode: 'tenant', tenantId: openPrincipal.tenantId, reason: 'open-platform-app' }
      : { mode: 'tenantless', actorUserId: openPrincipal.userId ?? undefined, reason: 'open-platform-app' };
  }

  const iotDevice = ctx.get('iotDevice') as { tenantId?: number | null; id?: number } | undefined;
  if (iotDevice) {
    if (!config.multiTenantMode) return { mode: 'system', reason: 'single-tenant' };
    return typeof iotDevice.tenantId === 'number'
      ? { mode: 'tenant', tenantId: iotDevice.tenantId, reason: 'iot-device' }
      : { mode: 'tenantless', reason: 'iot-device' };
  }

  // 未认证的公开路由 / 登录前置查询等停留在 system scope；受保护路由在认证中间件写入 user 后
  // 自动切换为 tenant/platform/tenantless scope。
  return { mode: 'system', reason: config.multiTenantMode ? 'unauthenticated-request' : 'single-tenant' };
}

export function scopeKey(scope: DbScope): string {
  if (scope.mode === 'tenant') return `tenant:${scope.tenantId}`;
  return scope.mode;
}

/**
 * 把当前数据库作用域转成结构化日志字段，供 logger mixin 自动附加到每条日志。
 * 只暴露作用域模式与租户 / 操作者标识，不改变业务日志原有字段。
 */
export function scopeLogFields(scope: DbScope | undefined): Record<string, string | number> {
  if (!scope) return {};
  const fields: Record<string, string | number> = { tenantScope: scope.mode };
  if (scope.mode === 'tenant') fields.tenantId = scope.tenantId;
  if (scope.mode !== 'system' && scope.actorUserId != null) fields.actorUserId = scope.actorUserId;
  return fields;
}

export function currentLogScopeFields(): Record<string, string | number> {
  return scopeLogFields(resolveDbScope());
}
