// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { setMemberToken } from '../test-utils';
import { clearMemberTokens, isAuthenticatedMemberDocument, readMemberToken, renderMemberDocument } from './member';

afterEach(() => {
  document.head.replaceChildren();
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('replaces the public document only when the server authenticates this deployment’s member', async () => {
  setMemberToken('current-deployment-token');
  const marker = document.createElement('meta');
  marker.name = 'cms-member-audience';
  marker.content = 'guest';
  document.head.append(marker);
  const send = vi.fn()
    .mockResolvedValueOnce(new Response('<p>Still public</p>'))
    .mockResolvedValueOnce(new Response(
      '<meta name="cms-member-audience" content="authenticated"><p>Member content</p>',
    ));
  vi.stubGlobal('fetch', send);

  await renderMemberDocument();
  expect(isAuthenticatedMemberDocument(document)).toBe(false);
  await renderMemberDocument();
  expect(isAuthenticatedMemberDocument(document)).toBe(true);
  expect(document.body.textContent).toBe('Member content');
  await renderMemberDocument();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledWith(location.href, expect.objectContaining({
    headers: { Authorization: 'Bearer current-deployment-token' }, cache: 'no-store', redirect: 'error',
  }));
});

it('reads and removes credentials for the CMS deployment only', () => {
  setMemberToken('current-deployment-token');
  localStorage.setItem('zenith:island-tests:zenith_member_refresh_token', 'current-refresh-token');
  localStorage.setItem('zenith:other:zenith_member_token', 'other-deployment-token');
  expect(readMemberToken()).toBe('current-deployment-token');

  clearMemberTokens();
  expect(readMemberToken()).toBeNull();
  expect(localStorage.getItem('zenith:island-tests:zenith_member_refresh_token')).toBeNull();
  expect(localStorage.getItem('zenith:other:zenith_member_token')).toBe('other-deployment-token');
});

it('ignores a bare key or credentials from other deployments', () => {
  localStorage.setItem('zenith_member_token', 'bare-token');
  localStorage.setItem('zenith:other:zenith_member_token', 'other-deployment-token');
  expect(readMemberToken()).toBeNull();
  setMemberToken(null);
  expect(readMemberToken()).toBeNull();
});
