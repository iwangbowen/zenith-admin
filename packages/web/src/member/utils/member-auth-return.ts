const PUBLIC_PATHS = new Set(['/', '/features', '/levels', '/promotions', '/about']);
export const MEMBER_SESSION_INVALIDATED_EVENT = 'zenith:member-session-invalidated';
const MEMBER_PATHS = new Set([
  '/home',
  '/points',
  '/wallet',
  '/payment-orders',
  '/coupons',
  '/checkin',
  '/level',
  '/renewal',
  '/messages',
  '/invite',
  '/contributions',
  '/contributions/edit',
  '/favorites',
  '/subscriptions',
  '/my-comments',
  '/view-history',
  '/profile',
  '/profile/edit',
  '/profile/password',
  '/login-history',
]);

function targetPath(target: string): string {
  return target.split(/[?#]/, 1)[0];
}

export function isPublicMemberTarget(target: string): boolean {
  const path = targetPath(target);
  return PUBLIC_PATHS.has(path) || /^\/promotions\/[1-9]\d*$/.test(path);
}

export function safeMemberReturnTo(value: string | null): string | null {
  // eslint-disable-next-line no-control-regex -- URL parsing removes some ASCII control characters.
  if (!value || /[\\\u0000-\u001f\u007f]/.test(value)) return null;
  return isPublicMemberTarget(value) || MEMBER_PATHS.has(targetPath(value)) ? value : null;
}

export function memberAuthSearch(returnTo: string | null): string {
  const target = safeMemberReturnTo(returnTo);
  return target ? `?${new URLSearchParams({ returnTo: target })}` : '';
}

export function memberReturnFromSearch(search: string): string | null {
  return safeMemberReturnTo(new URLSearchParams(search).get('returnTo'));
}

export function memberReturnFromHash(hash: string): string | null {
  const route = hash.replace(/^#/, '');
  const path = targetPath(route);
  if (path === '/login' || path === '/register' || path === '/forgot-password') {
    return memberReturnFromSearch(route.slice(path.length).split('#', 1)[0]);
  }
  return safeMemberReturnTo(route);
}
