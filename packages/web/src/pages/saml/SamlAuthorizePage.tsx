import { useEffect, useRef, useState } from 'react';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { Card, Spin, Typography } from '@douyinfe/semi-ui';
import { ShieldCheck } from 'lucide-react';
import { TOKEN_KEY } from '@zenith/shared/core';
import { samlIdpContract } from '@zenith/shared/open-platform';
import { api } from '@/lib/contract-query';

const { Title, Paragraph } = Typography;
const samlAuthorizeRoute = getRouteApi('/saml/authorize');

interface SamlResponsePayload {
  acsUrl: string;
  samlResponse: string;
  relayState: string | null;
}

/** SAML IdP 授权页：已有 Zenith 登录态时签发签名 Response 并自动 POST 到 SP ACS */
export default function SamlAuthorizePage() {
  const navigate = useNavigate();
  const search = samlAuthorizeRoute.useSearch();
  const ticket = search.ticket ?? '';
  const startedRef = useRef(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const [payload, setPayload] = useState<SamlResponsePayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    if (!ticket) {
      setError('缺少 SAML 授权票据');
      return;
    }
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token) {
      const redirect = `${globalThis.location.pathname}${globalThis.location.search}`;
      void navigate({ to: '/login', search: { redirect }, replace: true });
      return;
    }
    void api(samlIdpContract.authorize, { body: { ticket } }, { silent: true })
      .then(setPayload)
      .catch((err: Error) => {
        setError(err.message || 'SAML 授权失败');
      });
  }, [ticket, navigate]);

  useEffect(() => {
    if (payload) formRef.current?.submit();
  }, [payload]);

  if (error) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', padding: 24 }}>
        <Card style={{ maxWidth: 440, textAlign: 'center' }}>
          <Title heading={4}>SAML 授权失败</Title>
          <Paragraph type="danger" style={{ marginTop: 12 }}>
            {error}
          </Paragraph>
        </Card>
      </div>
    );
  }

  if (!payload) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh' }}>
        <Card style={{ textAlign: 'center' }}>
          <ShieldCheck size={36} color="var(--semi-color-primary)" style={{ marginBottom: 8 }} />
          <Title heading={4} style={{ marginBottom: 12 }}>
            正在完成 SAML 登录
          </Title>
          <Spin size="large" />
        </Card>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', padding: 24 }}>
      <Card style={{ maxWidth: 440, textAlign: 'center' }}>
        <Title heading={4} style={{ marginBottom: 12 }}>
          正在跳转到应用
        </Title>
        <Spin size="large" />
        <form ref={formRef} action={payload.acsUrl} method="post" style={{ display: 'none' }}>
          <input type="hidden" name="SAMLResponse" value={payload.samlResponse} />
          {payload.relayState ? <input type="hidden" name="RelayState" value={payload.relayState} /> : null}
        </form>
      </Card>
    </div>
  );
}
