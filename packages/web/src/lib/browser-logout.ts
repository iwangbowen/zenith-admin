import { REFRESH_TOKEN_KEY, TOKEN_KEY } from '@zenith/shared/core';
import { authContract } from '@zenith/shared/identity';
import { apiRaw } from '@/lib/contract-query';
import { clearParkedAccounts, listParkedAccounts } from '@/lib/account-store';

/** 清理当前浏览器中的全部 Zenith 登录态（含停靠账号），并通知服务端注销会话 */
export async function logoutBrowserAccounts(): Promise<void> {
  const parked = listParkedAccounts();
  const token = localStorage.getItem(TOKEN_KEY);
  const calls: Promise<unknown>[] = parked.map((account) =>
    apiRaw(
      authContract.logoutByRefresh,
      { body: { refreshToken: account.refreshToken } },
      { silent: true, skipAuth: true },
    ),
  );
  if (token) {
    calls.push(apiRaw(authContract.logout, { silent: true, skipAuth: true }));
  }
  await Promise.allSettled(calls);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
  clearParkedAccounts();
}
