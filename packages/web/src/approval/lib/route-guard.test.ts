import { describe, expect, it } from 'vitest';
import { resolveApprovalGuardRedirect } from './route-guard';

describe('resolveApprovalGuardRedirect', () => {
  it('allows authenticated sessions through without redirecting', () => {
    expect(
      resolveApprovalGuardRedirect(
        { authenticated: true },
        { pathname: '/detail/3', searchStr: '?tab=comments', hash: 'section' },
      ),
    ).toBeNull();
  });

  it('builds login redirect with encoded returnTo including search and hash', () => {
    expect(resolveApprovalGuardRedirect({ authenticated: false }, { pathname: '/', searchStr: '', hash: '' })).toBe(
      '/login?returnTo=%2F',
    );
    expect(
      resolveApprovalGuardRedirect(
        { authenticated: false },
        { pathname: '/detail/3', searchStr: '?tab=comments', hash: 'section' },
      ),
    ).toBe('/login?returnTo=%2Fdetail%2F3%3Ftab%3Dcomments%23section');
  });
});
