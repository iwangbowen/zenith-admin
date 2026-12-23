import { requireRow } from '../../lib/db-assert';
import { HTTPException } from 'hono/http-exception';
import { createHash } from 'node:crypto';
import { and, eq, lt, or, sql } from 'drizzle-orm';
import { db } from '../../db';
import { reportDashboardShares, reportShareAccessLogs } from '../../db/schema';
import { getCtx } from '../../lib/context';
import { getClientIp } from '../../lib/request-helpers';
import logger from '../../lib/logger';
import { encryptField } from '../../lib/encryption';
import { config } from '../../config';
import redis from '../../lib/redis';
import { ensureAccessAllowedByIp } from './report-dashboard-runtime';
import { ensureDashboardExists } from './report-dashboard.service';
import type { ReportDashboardRow, ReportDashboardShareRow } from '../../db/schema';

export const SHARE_SESSION_TTL_SECONDS = 15 * 60;
const SHARE_SESSION_PREFIX = `${config.redis.keyPrefix}report:share-session:`;

export interface ShareSessionPayload {
  shareId: number;
  dashboardId: number;
  shareSessionVersion: number;
  clientIp: string;
  createdAt: string;
  expiresAt: string;
}

export function logShareAccess(
  share: Pick<ReportDashboardShareRow, 'id' | 'dashboardId'>,
  action: 'access' | 'view' | 'data',
  ok: boolean,
): void {
  let clientIp: string | null = null;
  try {
    clientIp = getClientIp(getCtx());
  } catch {
    /* noop */
  }
  void db
    .insert(reportShareAccessLogs)
    .values({ shareId: share.id, dashboardId: share.dashboardId, action, clientIp, ok })
    .catch((err) =>
      logger.warn('公开分享访问日志写入失败', {
        shareId: share.id,
        err: err instanceof Error ? err.message : String(err),
      }),
    );
}

export async function ensureShareAccessAllowed(
  share: ReportDashboardShareRow,
  action: 'access' | 'view' | 'data',
): Promise<{ dashboard: ReportDashboardRow; clientIp: string }> {
  const dashboard = await ensureDashboardExists(share.dashboardId);
  if (!share.enabled) {
    logShareAccess(share, action, false);
    throw new HTTPException(404, { message: '链接不存在或已停用' });
  }
  if (dashboard.status !== 'enabled') {
    logShareAccess(share, action, false);
    throw new HTTPException(403, { message: '仪表盘已停用' });
  }
  if (dashboard.lifecycleStatus !== 'published' || !dashboard.publishedSnapshot) {
    logShareAccess(share, action, false);
    throw new HTTPException(403, { message: '仪表盘未发布或已下线' });
  }
  if (share.expireAt && new Date(share.expireAt).getTime() < Date.now()) {
    logShareAccess(share, action, false);
    throw new HTTPException(403, { message: '链接已过期' });
  }
  const clientIp = getClientIp(getCtx());
  if (
    !ensureAccessAllowedByIp(clientIp, (share.allowedIps ?? []) as string[], (share.allowedCidrs ?? []) as string[])
  ) {
    logShareAccess(share, action, false);
    throw new HTTPException(403, { message: '当前 IP 不在允许范围内' });
  }
  return { dashboard, clientIp };
}

export async function claimShareAccess(share: ReportDashboardShareRow): Promise<void> {
  const where = share.maxAccessCount
    ? and(eq(reportDashboardShares.id, share.id), lt(reportDashboardShares.accessCount, share.maxAccessCount))
    : eq(reportDashboardShares.id, share.id);
  const [claimedOrUndefined] = await db
    .update(reportDashboardShares)
    .set({ accessCount: sql`${reportDashboardShares.accessCount} + 1` })
    .where(where)
    .returning({ id: reportDashboardShares.id });
  requireRow(claimedOrUndefined, '分享访问次数已用尽', 403);
}

export async function releaseShareAccess(shareId: number): Promise<void> {
  await db
    .update(reportDashboardShares)
    .set({ accessCount: sql`GREATEST(${reportDashboardShares.accessCount} - 1, 0)` })
    .where(eq(reportDashboardShares.id, shareId));
}

export async function findShareByToken(token: string): Promise<ReportDashboardShareRow> {
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const [shareOrUndefined] = await db
    .select()
    .from(reportDashboardShares)
    .where(or(eq(reportDashboardShares.token, tokenHash), eq(reportDashboardShares.token, token)))
    .limit(1);
  const share = requireRow(shareOrUndefined, '链接不存在或已停用');
  if (share.token === token && !share.tokenEncrypted) {
    await db
      .update(reportDashboardShares)
      .set({ token: tokenHash, tokenEncrypted: encryptField(token) })
      .where(eq(reportDashboardShares.id, share.id));
  }
  return share;
}

export async function saveShareSession(sessionToken: string, payload: ShareSessionPayload): Promise<void> {
  try {
    const key = `${SHARE_SESSION_PREFIX}${createHash('sha256').update(sessionToken).digest('hex')}`;
    await redis.set(key, JSON.stringify(payload), 'EX', SHARE_SESSION_TTL_SECONDS);
  } catch (_err) {
    throw new HTTPException(503, { message: '公开访问会话创建失败，请稍后重试' });
  }
}

async function readShareSession(sessionToken: string): Promise<ShareSessionPayload> {
  try {
    const key = `${SHARE_SESSION_PREFIX}${createHash('sha256').update(sessionToken).digest('hex')}`;
    const raw = await redis.get(key);
    if (!raw) throw new HTTPException(401, { message: '公开访问会话已失效，请重新验证密码' });
    return JSON.parse(raw) as ShareSessionPayload;
  } catch (err) {
    if (err instanceof HTTPException) throw err;
    throw new HTTPException(503, { message: '公开访问会话不可用，请稍后重试' });
  }
}

export async function resolveShareSession(shareToken: string, accessSessionToken: string, action: 'view' | 'data') {
  const share = await findShareByToken(shareToken);
  const session = await readShareSession(accessSessionToken);
  if (session.shareId !== share.id || session.dashboardId !== share.dashboardId) {
    throw new HTTPException(401, { message: '公开访问会话无效' });
  }
  const { dashboard, clientIp } = await ensureShareAccessAllowed(share, action);
  if (session.shareSessionVersion !== share.sessionVersion) {
    throw new HTTPException(401, { message: '分享配置已更新，请重新验证访问密码' });
  }
  if (session.clientIp !== clientIp) {
    throw new HTTPException(401, { message: '访问会话与当前 IP 不匹配' });
  }
  logShareAccess(share, action, true);
  return { share, dashboard };
}
