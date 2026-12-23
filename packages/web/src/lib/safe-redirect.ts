import { isRootRelativePath } from '@zenith/shared/core';

const AUTH_LOOP_PATH_RE = /^\/(?:login|enterprise\/callback|oauth\/callback)(?:[/?#]|$)/;

/**
 * 登录成功后的站内落地地址归一：只接受根相对路径，拒绝外链、协议相对地址与登录/回调回路，
 * 不合法时回退 `/`。用于登录页 redirect query 与 SSO/OAuth 回调页目标校验。
 */
export function resolveSafeInternalPath(target: string | null | undefined, fallback = '/'): string {
  if (typeof target !== 'string') return fallback;
  const value = target.trim();
  if (!value || !isRootRelativePath(value) || AUTH_LOOP_PATH_RE.test(value)) return fallback;
  return value;
}
