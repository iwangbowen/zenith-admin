/**
 * 在线会话管理（管理端「在线用户」页）。
 *
 * 可见范围与用户管理对齐：平台管理员在平台视角看全部、切到租户视角只看该租户；
 * 租户管理员只看本租户会话；非平台超管永远看不到（也不能踢掉）平台超管的会话。
 * 目录同步 / SCIM 等系统流程使用不带范围的 forceLogoutAllUserSessions（调用方已按自身来源限定用户）。
 */
import { getOnlineSessions, forceLogout, forceLogoutAllByUser, type SessionInfo } from '../../lib/session-manager';
import { sendToToken, closeTokenConnection, sendToUser, closeUserConnections } from '../../lib/ws-manager';
import { pageOffset } from '../../lib/pagination';
import { buildListResult } from '../../lib/list-query';
import { HTTPException } from 'hono/http-exception';
import { requireRow } from '../../lib/db-assert';
import { formatDateTime } from '../../lib/datetime';
import { currentUser } from '../../lib/context';
import { getTenantScopeId, isPlatformAdmin } from '../../lib/tenant';
import { listPlatformSuperUserIds } from './role-grant';
import { db } from '../../db';
import { departments, users } from '../../db/schema';
import { inArray, eq } from 'drizzle-orm';
import type { QueryOutputOf } from '@zenith/shared/core';
import type { sessionContract } from '@zenith/shared/identity';

/** 当前操作者可见（可管理）的在线会话 */
async function visibleSessions(): Promise<SessionInfo[]> {
  const user = currentUser();
  const all = await getOnlineSessions();
  const scope = getTenantScopeId(user);
  const inScope = scope === undefined ? all : all.filter((s) => (s.tenantId ?? null) === scope);
  if (isPlatformAdmin(user)) return inScope;
  const superUserIds = await listPlatformSuperUserIds();
  return inScope.filter((s) => !superUserIds.has(s.userId));
}

function toSessionDto(s: SessionInfo, departmentName: string | null) {
  return {
    tokenId: s.tokenId,
    userId: s.userId,
    username: s.username,
    nickname: s.nickname,
    departmentName,
    client: s.client ?? 'web',
    ip: s.ip,
    location: s.location ?? null,
    browser: s.browser,
    os: s.os,
    loginAt: formatDateTime(s.loginAt),
    lastActiveAt: formatDateTime(s.lastActiveAt),
    impersonatorName: s.impersonatorName ?? null,
  };
}

export async function listSessions(q: QueryOutputOf<typeof sessionContract.list>) {
  const { page, pageSize, client } = q;
  const keyword = q.keyword ?? '';
  let sessions = await visibleSessions();
  if (keyword) {
    sessions = sessions.filter(
      (s) => s.username.includes(keyword) || s.nickname.includes(keyword) || s.ip.includes(keyword),
    );
  }
  if (client) sessions = sessions.filter((s) => (s.client ?? 'web') === client);
  const { sortBy } = q;
  if (sortBy) {
    const direction = q.sortOrder === 'asc' ? 1 : -1;
    sessions = [...sessions].sort(
      (a, b) => direction * (a[sortBy].getTime() - b[sortBy].getTime()) || a.tokenId.localeCompare(b.tokenId),
    );
  }
  const departmentByUserId = new Map<number, string | null>();
  const userIds = [...new Set(sessions.map((s) => s.userId))];
  if (userIds.length > 0) {
    const rows = await db
      .select({ userId: users.id, departmentName: departments.name })
      .from(users)
      .leftJoin(departments, eq(departments.id, users.departmentId))
      .where(inArray(users.id, userIds));
    for (const row of rows) departmentByUserId.set(row.userId, row.departmentName ?? null);
  }
  return buildListResult({
    page,
    pageSize,
    count: async () => sessions.length,
    rows: async () => sessions.slice(pageOffset(page, pageSize), page * pageSize),
    map: (session) => toSessionDto(session, departmentByUserId.get(session.userId) ?? null),
  });
}

function notifyForceLogout(tokenId: string) {
  sendToToken(tokenId, {
    type: 'session:force-logout',
    payload: { code: 'force-logout', reason: '您已被管理员强制下线' },
  });
  setTimeout(() => closeTokenConnection(tokenId, '强制下线'), 500);
}

/** 管理端：强制下线指定会话（越出可见范围按不存在处理，不泄露其它租户会话是否存在） */
export async function forceLogoutSession(tokenId: string) {
  const maybeSession = (await visibleSessions()).find((s) => s.tokenId === tokenId);
  requireRow(maybeSession, '会话不存在');
  const success = await forceLogout(tokenId);
  if (!success) throw new HTTPException(404, { message: '会话不存在' });
  notifyForceLogout(tokenId);
}

/** 系统流程（目录同步 / SCIM / 生命周期）：强制下线某用户全部会话，不做操作者范围校验 */
export async function forceLogoutAllUserSessions(userId: number) {
  const tokenIds = await forceLogoutAllByUser(userId);
  if (tokenIds.length === 0) throw new HTTPException(404, { message: '该用户暂无在线会话' });
  const msg = {
    type: 'session:force-logout' as const,
    payload: { code: 'force-logout' as const, reason: '您已被管理员强制下线' },
  };
  sendToUser(userId, msg);
  setTimeout(() => closeUserConnections(userId, '强制下线'), 500);
}

/** 管理端：强制下线指定用户全部会话，目标用户必须在当前操作者可见范围内 */
export async function forceLogoutVisibleUserSessions(userId: number) {
  const visible = (await visibleSessions()).some((s) => s.userId === userId);
  if (!visible) throw new HTTPException(404, { message: '该用户暂无在线会话' });
  await forceLogoutAllUserSessions(userId);
}

export async function getSessionBeforeAudit(tokenId: string) {
  const session = (await visibleSessions()).find((s) => s.tokenId === tokenId);
  return session ? toSessionDto(session, null) : null;
}

export async function getUserSessionsBeforeAudit(userId: number) {
  return (await visibleSessions()).filter((s) => s.userId === userId).map((session) => toSessionDto(session, null));
}
