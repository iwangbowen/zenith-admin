import type { ApprovalAuthSnapshot } from './session';

export interface ApprovalGuardLocation {
  pathname: string;
  searchStr: string;
  hash: string;
}

/** 审批受保护布局的跳转目标解析：已登录返回 null，未登录返回带 returnTo 的登录地址。 */
export function resolveApprovalGuardRedirect(
  auth: Pick<ApprovalAuthSnapshot, 'authenticated'>,
  location: ApprovalGuardLocation,
): string | null {
  if (auth.authenticated) return null;
  const hash = location.hash ? `#${location.hash}` : '';
  const returnTo = encodeURIComponent(location.pathname + location.searchStr + hash);
  return `/login?returnTo=${returnTo}`;
}
