import { useEffect, useRef, useState } from 'react';
import { getRouteApi } from '@tanstack/react-router';
import { Card, Spin, Typography } from '@douyinfe/semi-ui';
import { ShieldCheck } from 'lucide-react';
import { samlIdpContract } from '@zenith/shared/open-platform';
import { api } from '@/lib/contract-query';
import { logoutBrowserAccounts } from '@/lib/browser-logout';

const { Title, Paragraph } = Typography;
const samlLogoutRoute = getRouteApi('/saml/logout');

interface SamlLogoutPayload {
  sloUrl: string;
  samlResponse: string;
  relayState: string | null;
}

/** SAML IdP 单点登出完成页：清理本地会话后自动提交 LogoutResponse 到 SP SLO 地址 */
export default function SamlLogoutPage() {
  const search = samlLogoutRoute.useSearch();
  const ticket = search.ticket ?? '';
  const startedRef = useRef(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const [payload, setPayload] = useState<SamlLogoutPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    if (!ticket) {
      setError('缺少 SAML 登出票据');
      return;
    }
    void (async () => {
      try {
        await logoutBrowserAccounts();
        setPayload(await api(samlIdpContract.logoutRespond, { body: { ticket } }, { silent: true }));
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : 'SAML 登出失败');
      }
    })();
  }, [ticket]);

  useEffect(() => {
    if (payload) formRef.current?.submit();
  }, [payload]);

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', padding: 24 }}>
      <Card style={{ maxWidth: 440, textAlign: 'center' }}>
        {error ? (
          <>
            <Title heading={4}>SAML 登出失败</Title>
            <Paragraph type="danger" style={{ marginTop: 12 }}>
              {error}
            </Paragraph>
          </>
        ) : (
          <>
            <ShieldCheck size={36} color="var(--semi-color-primary)" style={{ marginBottom: 8 }} />
            <Title heading={4} style={{ marginBottom: 12 }}>
              正在完成 SAML 单点登出
            </Title>
            <Spin size="large" />
            {payload ? (
              <form ref={formRef} action={payload.sloUrl} method="post" style={{ display: 'none' }}>
                <input type="hidden" name="SAMLResponse" value={payload.samlResponse} />
                {payload.relayState ? <input type="hidden" name="RelayState" value={payload.relayState} /> : null}
              </form>
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}
