/**
 * OIDC RP-Initiated Logout 与 Back-Channel Logout 服务。
 */
import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { config } from '../../config';
import { db } from '../../db';
import { oauth2Clients, oauth2TokenFamilies } from '../../db/schema';
import { httpPost } from '../../lib/http-client';
import logger from '../../lib/logger';
import redis from '../../lib/redis';
import { requireRow } from '../../lib/db-assert';
import { registerOidcLogoutHandler } from '../../lib/ports/oidc-logout-port';
import { signJwt, verifyJwt } from './oidc-signing-key.service';

interface LogoutTicketPayload {
  clientId: string;
  postLogoutRedirectUri: string | null;
  state: string | null;
  sub: string | null;
  sid: string | null;
}

const LOGOUT_TICKET_TTL_SECONDS = 300;
const BACKCHANNEL_LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

function logoutTicketKey(ticket: string): string {
  return `${config.redis.keyPrefix}oidc:logout:${ticket}`;
}

function appendQuery(url: string, params: Record<string, string | null | undefined>): string {
  const target = new URL(url);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== '') target.searchParams.set(key, value);
  }
  return target.toString();
}

export async function createOidcLogoutRedirect(params: {
  clientId?: string | null;
  postLogoutRedirectUri?: string | null;
  state?: string | null;
  idTokenHint?: string | null;
}): Promise<{ redirectUrl: string; ticket: string }> {
  let clientId = params.clientId?.trim() || '';
  let sub: string | null = null;
  let sid: string | null = null;

  if (params.idTokenHint?.trim()) {
    try {
      const payload = await verifyJwt(params.idTokenHint.trim());
      if (!clientId && typeof payload.aud === 'string') clientId = payload.aud;
      sub = typeof payload.sub === 'string' ? payload.sub : null;
      sid = typeof payload.sid === 'string' ? payload.sid : null;
    } catch {
      throw new HTTPException(400, { message: 'id_token_hint 无效' });
    }
  }
  if (!clientId) throw new HTTPException(400, { message: '缺少 client_id 或有效的 id_token_hint' });

  const [client] = await db.select().from(oauth2Clients).where(eq(oauth2Clients.clientId, clientId)).limit(1);
  requireRow(client, '应用不存在', 400);
  if (client.status !== 'enabled') throw new HTTPException(400, { message: '应用已禁用' });

  const postLogoutRedirectUri = params.postLogoutRedirectUri?.trim() || null;
  if (postLogoutRedirectUri && !(client.postLogoutRedirectUris ?? []).includes(postLogoutRedirectUri)) {
    throw new HTTPException(400, { message: 'post_logout_redirect_uri 不在允许列表中' });
  }

  const ticket = crypto.randomBytes(24).toString('hex');
  const payload: LogoutTicketPayload = {
    clientId,
    postLogoutRedirectUri,
    state: params.state?.trim() || null,
    sub,
    sid,
  };
  await redis.set(logoutTicketKey(ticket), JSON.stringify(payload), 'EX', LOGOUT_TICKET_TTL_SECONDS);
  const redirectUrl = appendQuery(`${config.frontendBaseUrl}/oauth2/logout`, { ticket });
  return { redirectUrl, ticket };
}

export async function completeOidcLogout(ticket: string): Promise<{ redirectUrl: string }> {
  const raw = await redis.getdel(logoutTicketKey(ticket));
  if (!raw) throw new HTTPException(400, { message: '登出请求无效或已过期' });
  const payload = JSON.parse(raw) as LogoutTicketPayload;
  if (!payload.postLogoutRedirectUri) {
    return { redirectUrl: `${config.frontendBaseUrl}/login` };
  }
  return {
    redirectUrl: appendQuery(payload.postLogoutRedirectUri, {
      state: payload.state,
    }),
  };
}

/** 向所有登记了 backchannel_logout_uri 的客户端发送注销令牌（best-effort，不阻塞本地登出） */
export async function notifyBackchannelLogout(params: { userId: number; sessionId?: string | null }): Promise<void> {
  if (!params.sessionId) return;
  const rows = await db
    .selectDistinct({
      clientId: oauth2Clients.clientId,
      backchannelLogoutUri: oauth2Clients.backchannelLogoutUri,
    })
    .from(oauth2TokenFamilies)
    .innerJoin(oauth2Clients, eq(oauth2TokenFamilies.clientId, oauth2Clients.clientId))
    .where(
      and(
        eq(oauth2TokenFamilies.userId, params.userId),
        eq(oauth2TokenFamilies.sessionId, params.sessionId),
        eq(oauth2Clients.status, 'enabled'),
      ),
    );

  const targets = rows.filter(
    (row): row is { clientId: string; backchannelLogoutUri: string } =>
      typeof row.backchannelLogoutUri === 'string' && row.backchannelLogoutUri.length > 0,
  );
  await Promise.all(
    targets.map(async (target) => {
      try {
        const now = Math.floor(Date.now() / 1000);
        const logoutToken = await signJwt({
          iss: config.oidc.issuer,
          aud: target.clientId,
          iat: now,
          exp: now + 120,
          jti: crypto.randomUUID(),
          events: { [BACKCHANNEL_LOGOUT_EVENT]: {} },
          sid: params.sessionId!,
          sub: String(params.userId),
        });
        const body = new URLSearchParams({ logout_token: logoutToken }).toString();
        const response = await httpPost(target.backchannelLogoutUri, body, {
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          timeout: config.oidc.backchannelTimeoutMs,
          retries: 1,
        });
        if (!response.ok) {
          logger.warn(`[OIDC] Back-Channel Logout 推送失败 client=${target.clientId} status=${response.status}`);
        }
      } catch (err) {
        logger.warn(
          `[OIDC] Back-Channel Logout 推送异常 client=${target.clientId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }),
  );
}

registerOidcLogoutHandler((event) => notifyBackchannelLogout(event));
