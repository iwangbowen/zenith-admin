/**
 * OIDC Back-Channel Logout 端口：lib/session-manager 通过端口触发服务实现，
 * 避免 lib 直接依赖 services。
 */
export interface OidcSessionLogoutEvent {
  userId: number;
  sessionId: string;
}

type OidcLogoutHandler = (event: OidcSessionLogoutEvent) => Promise<void>;

let handler: OidcLogoutHandler | null = null;

export function registerOidcLogoutHandler(next: OidcLogoutHandler): void {
  handler = next;
}

export async function emitOidcSessionLogout(event: OidcSessionLogoutEvent): Promise<void> {
  if (!handler) return;
  await handler(event);
}
