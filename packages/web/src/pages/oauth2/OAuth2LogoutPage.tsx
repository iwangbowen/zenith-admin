import { useEffect, useRef, useState } from 'react';
import { getRouteApi } from '@tanstack/react-router';
import { Button, Card, Spin, Typography } from '@douyinfe/semi-ui';
import { RefreshCcw, ShieldCheck } from 'lucide-react';
import { REFRESH_TOKEN_KEY, TOKEN_KEY } from '@zenith/shared/core';
import { authContract } from '@zenith/shared/identity';
import { oauth2AuthContract } from '@zenith/shared/open-platform';
import { api, apiRaw } from '@/lib/contract-query';
import { clearParkedAccounts, listParkedAccounts } from '@/lib/account-store';

const { Title, Paragraph } = Typography;
const oauth2LogoutRoute = getRouteApi('/oauth2/logout');

/** OIDC RP-Initiated Logout 前端完成页：退出当前浏览器登录态后完成 ticket 并回跳 */
export default function OAuth2LogoutPage() {
  const search = oauth2LogoutRoute.useSearch();
  const ticket = search.ticket ?? '';
  const startedRef = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    if (!ticket) {
      setError('缺少登出请求票据');
      return;
    }
    void (async () => {
      try {
        const parked = listParkedAccounts();
        const token = localStorage.getItem(TOKEN_KEY);
        const logoutCalls: Promise<unknown>[] = parked.map((account) =>
          apiRaw(
            authContract.logoutByRefresh,
            { body: { refreshToken: account.refreshToken } },
            { silent: true, skipAuth: true },
          ),
        );
        if (token) {
          logoutCalls.push(apiRaw(authContract.logout, { silent: true, skipAuth: true }));
        }
        await Promise.allSettled(logoutCalls);
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(REFRESH_TOKEN_KEY);
        clearParkedAccounts();
        const result = await api(oauth2AuthContract.logoutComplete, { body: { ticket } }, { silent: true });
        globalThis.location.replace(result.redirectUrl);
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : '登出失败，请返回登录页重试');
      }
    })();
  }, [ticket]);

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '100vh',
        background: 'var(--semi-color-bg-2)',
        padding: 24,
      }}
    >
      <Card
        style={{ width: '100%', maxWidth: 420, textAlign: 'center', borderRadius: 'var(--semi-border-radius-large)' }}
      >
        {error ? (
          <>
            <Title heading={4} style={{ marginBottom: 12 }}>
              无法完成登出
            </Title>
            <Paragraph type="danger" style={{ marginBottom: 20 }}>
              {error}
            </Paragraph>
            <Button
              type="primary"
              icon={<RefreshCcw size={14} />}
              onClick={() => {
                globalThis.location.href = '/login';
              }}
            >
              返回登录页
            </Button>
          </>
        ) : (
          <>
            <ShieldCheck size={40} color="var(--semi-color-primary)" style={{ marginBottom: 12 }} />
            <Title heading={4} style={{ marginBottom: 12 }}>
              正在退出登录
            </Title>
            <Spin size="large" />
          </>
        )}
      </Card>
    </div>
  );
}
