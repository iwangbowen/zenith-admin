import type { Context } from 'hono';
import { commandScopeKey, type CommandScopeMode } from '@zenith/shared/core';
import type { DbScope } from '../../db/scope';
import { currentCorrelationId } from '../trace-context';
import { getClientIp } from '../request-helpers';
import { config } from '../../config';

export interface CommandActorContext {
  readonly tenantId: number | null;
  readonly scopeMode: CommandScopeMode;
  readonly scopeKey: string;
  readonly correlationId: string | null;
  readonly actorUserId: number | null;
  readonly kind: 'user' | 'member' | 'open-app' | 'iot-device' | 'public' | 'system';
  readonly actorId: string | number | null;
}

export interface CommandContextInput {
  tenantId: number | null;
  kind: CommandActorContext['kind'];
  actorId?: string | number | null;
  extra?: string | null;
  actorUserId?: number | null;
  correlationId?: string | null;
  /** 显式数据库作用域；缺省按身份与租户推导（单租户为 system，平台超管无租户视图为 platform）。 */
  scopeMode?: CommandScopeMode;
}

function resolveScopeMode(input: CommandContextInput): CommandScopeMode {
  if (input.scopeMode) return input.scopeMode;
  if (!config.multiTenantMode) return 'system';
  if (input.tenantId !== null) return 'tenant';
  if (input.kind === 'system') return 'system';
  return 'tenantless';
}

export function buildCommandContext(input: CommandContextInput): CommandActorContext {
  const scopeMode = resolveScopeMode(input);
  return {
    tenantId: input.tenantId,
    scopeMode,
    kind: input.kind,
    actorId: input.actorId ?? null,
    actorUserId: input.actorUserId ?? null,
    correlationId: input.correlationId ?? currentCorrelationId() ?? null,
    scopeKey: commandScopeKey({
      kind: input.kind,
      tenantId: input.tenantId,
      actorId: input.actorId,
      extra: input.extra,
    }),
  };
}

interface AuthContextLike {
  user?: {
    userId?: number;
    tenantId?: number | null;
    viewingTenantId?: number | null;
    roles?: readonly string[];
  };
  member?: { memberId?: number; tenantId?: number | null };
  openPrincipal?: { tenantId?: number | null; userId?: number | null; app?: { clientId?: string } };
  iotDevice?: { id?: number; tenantId?: number | null };
}

function userScopeMode(user: NonNullable<AuthContextLike['user']>, effectiveTenant: number | null): CommandScopeMode {
  if (!config.multiTenantMode) return 'system';
  if (effectiveTenant !== null) return 'tenant';
  return user.roles?.includes('super_admin') ? 'platform' : 'tenantless';
}

/**
 * 从 HTTP 请求上下文解析命令作用域。
 * DB 作用域与租户 ID 一起持久化进命令记录，Worker 恢复时不再从 scopeKey 字符串猜 RLS 权限。
 */
export function resolveCommandContext(c: Context): CommandActorContext {
  const ctx = c as unknown as { get: (key: string) => unknown };
  const openPrincipal = ctx.get('openPrincipal') as AuthContextLike['openPrincipal'];
  if (openPrincipal) {
    const tenantId = typeof openPrincipal.tenantId === 'number' ? openPrincipal.tenantId : null;
    return buildCommandContext({
      tenantId,
      kind: 'open-app',
      actorId: openPrincipal.app?.clientId ?? openPrincipal.userId ?? getClientIp(c),
      actorUserId: roleUserId(openPrincipal.userId),
    });
  }
  const member = ctx.get('member') as AuthContextLike['member'];
  if (member) {
    const tenantId = typeof member.tenantId === 'number' ? member.tenantId : null;
    return buildCommandContext({
      tenantId,
      kind: 'member',
      actorId: member.memberId ?? null,
    });
  }
  const user = ctx.get('user') as AuthContextLike['user'];
  if (user) {
    const effectiveTenant =
      user.viewingTenantId !== undefined && user.viewingTenantId !== null
        ? user.viewingTenantId
        : user.tenantId !== undefined && user.tenantId !== null
          ? user.tenantId
          : null;
    return buildCommandContext({
      tenantId: effectiveTenant,
      scopeMode: userScopeMode(user, effectiveTenant),
      kind: 'user',
      actorId: user.userId ?? null,
      actorUserId: user.userId ?? null,
    });
  }
  const iotDevice = ctx.get('iotDevice') as AuthContextLike['iotDevice'];
  if (iotDevice) {
    const tenantId = typeof iotDevice.tenantId === 'number' ? iotDevice.tenantId : null;
    return buildCommandContext({
      tenantId,
      kind: 'iot-device',
      actorId: iotDevice.id ?? null,
    });
  }
  return buildCommandContext({ tenantId: null, kind: 'public', actorId: getClientIp(c) });
}

function roleUserId(value: number | null | undefined): number | null {
  return typeof value === 'number' ? value : null;
}

/** 依据持久化的作用域模式与租户 ID 恢复 Worker / 执行阶段的数据库作用域。 */
export function dbScopeForStoredCommand(scopeMode: CommandScopeMode, tenantId: number | null): DbScope {
  if (scopeMode === 'system') return { mode: 'system', reason: 'stored-command' };
  if (scopeMode === 'platform') return { mode: 'platform' };
  if (scopeMode === 'tenant') {
    if (tenantId === null) throw new Error('命令作用域为 tenant 但缺少 tenantId');
    return { mode: 'tenant', tenantId };
  }
  return { mode: 'tenantless' };
}
