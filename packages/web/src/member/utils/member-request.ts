import { MEMBER_TOKEN_KEY, MEMBER_REFRESH_TOKEN_KEY } from '@zenith/shared/core';
import { memberAuthContract } from '@zenith/shared/member';
import { config } from '@/config';
import { HttpClient, type HttpRequestOptions } from '@/utils/http-client';
import { MEMBER_SESSION_INVALIDATED_EVENT, memberAuthSearch, memberReturnFromHash } from './member-auth-return';

/**
 * 会员前台专用 HTTP 客户端（与后台 admin request 完全隔离）。
 * - 携带独立的会员 token（MEMBER_TOKEN_KEY）
 * - 401 自动走会员令牌刷新接口（memberAuthContract.refresh），失败跳转会员登录页
 * - HashRouter 入口：登录页为 /member.html#/login
 *
 * 通用逻辑见 @/utils/http-client.ts。
 */

export type MemberRequestOptions = HttpRequestOptions;
function memberLoginUrl(): string {
  const url = new URL(globalThis.location.href);
  url.hash = `/login${memberAuthSearch(memberReturnFromHash(url.hash))}`;
  return url.href;
}

export const memberRequest = new HttpClient({
  baseUrl: config.apiBaseUrl,
  handleMaintenance: true,
  tokenKey: MEMBER_TOKEN_KEY,
  refreshTokenKey: MEMBER_REFRESH_TOKEN_KEY,
  refreshPath: memberAuthContract.refresh.fullPath,
  loginUrl: memberLoginUrl,
  onUnauthorized: () => {
    globalThis.dispatchEvent(new Event(MEMBER_SESSION_INVALIDATED_EVENT));
    globalThis.location.replace(memberLoginUrl());
  },
});
