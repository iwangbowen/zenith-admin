import { createMiddleware } from 'hono/factory';
import { OPEN_SIGNATURE_HEADERS } from '@zenith/shared/open-platform';
import { authMiddleware } from './auth';
import { memberAuthMiddleware } from './member-auth';
import { openGatewayAuth } from './open-gateway';

/** 只解析 JWT payload 的 type 以选择校验器，不信任未校验内容。 */
function isMemberJwt(token: string): boolean {
  const segment = token.split('.')[1];
  if (!segment) return false;
  try {
    const padded = segment
      .replace(/-/g, '+')
      .replace(/_/g, '/')
      .padEnd(Math.ceil(segment.length / 4) * 4, '=');
    const payload = JSON.parse(atob(padded)) as { type?: unknown };
    return payload.type === 'member';
  } catch {
    return false;
  }
}

/**
 * 命令状态查询的复合鉴权：
 * - 管理端 JWT / API Token -> authMiddleware
 * - 会员 JWT（type=member）-> memberAuthMiddleware
 * - 开放平台 OAuth2 Bearer / AppKey 签名 -> openGatewayAuth
 * - 无凭证 -> 由 resolveCommandContext 解析为 public，仅允许查询 public scope 命令
 */
export const commandStatusAuthMiddleware = createMiddleware(async (c, next) => {
  const authorization = c.req.header('Authorization');
  if (c.req.header(OPEN_SIGNATURE_HEADERS.appKey) || authorization?.startsWith('Bearer oat_')) {
    return openGatewayAuth(c, next);
  }
  if (authorization?.startsWith('Bearer ')) {
    const token = authorization.slice('Bearer '.length);
    if (isMemberJwt(token)) return memberAuthMiddleware(c, next);
    return authMiddleware(c, next);
  }
  await next();
});
