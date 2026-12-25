import type { Context } from 'hono';
import { commandScopeKey } from '@zenith/shared/core';
import { currentCorrelationId } from '../trace-context';
import { getClientIp } from '../request-helpers';

export interface CommandActorContext {
  readonly tenantId: number | null;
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
}

export function buildCommandContext(input: CommandContextInput): CommandActorContext {
  return {
    tenantId: input.tenantId,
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
  user?: { userId?: number; tenantId?: number | null; viewingTenantId?: number | null };
  member?: { memberId?: number; tenantId?: number | null };
  openPrincipal?: { tenantId?: number | null; userId?: number | null; app?: { clientId?: string } };
  iotDevice?: { id?: number; tenantId?: number | null };
}

/**
 * 从 HTTP 请求上下文解析命令作用域。
 * 注意：这里只负责调用方身份与 scopeKey；数据库 RLS 的 DbScope 由请求中间件设置，
 * 公共 / Webhook 路径必须在调用内核前显式解析可信租户并切到对应 DbScope。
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

/** 依据命令所属租户与 scopeKey 推导 Worker 执行 effect 时使用的数据库作用域。 */
export function dbScopeForStoredCommand(
  tenantId: number | null,
  scopeKey: string,
):
  | {
      mode: 'tenant';
      tenantId: number;
    }
  | { mode: 'platform' }
  | { mode: 'tenantless' } {
  if (tenantId !== null) return { mode: 'tenant', tenantId };
  if (scopeKey.startsWith('system:') || scopeKey.startsWith('user:platform:')) return { mode: 'platform' };
  return { mode: 'tenantless' };
}
