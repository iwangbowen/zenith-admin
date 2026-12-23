/**
 * OAuth2 / OIDC 授权同意页（独立页面，不套 AdminLayout）
 * 路由：/oauth2/authorize
 * - 未登录：跳转 /login?redirect=当前完整授权 URL
 * - prompt=none：不展示 UI，已授权直接签发，未登录/未同意按 OIDC 错误回跳
 * - 已授权且非 prompt=consent：自动完成授权
 * - prompt=login：跳转登录页重新认证后回到去掉 login 的授权 URL
 */
import { useEffect, useRef, useState } from 'react';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { Spin, Card, Avatar, Tag, Button, Space, Typography, Divider, Toast } from '@douyinfe/semi-ui';
import { ShieldCheck, X } from 'lucide-react';
import { TOKEN_KEY } from '@zenith/shared/core';
import { isSafeOAuthRedirectUri } from '@zenith/shared/identity';
import { oauth2AuthContract } from '@zenith/shared/open-platform';
import type { OAuth2AuthorizeInfo } from '@zenith/shared/open-platform';
import { api } from '@/lib/contract-query';

const { Title, Text, Paragraph } = Typography;
const oauth2AuthorizeRoute = getRouteApi('/oauth2/authorize');

function parsePromptList(prompt: string): string[] {
  return prompt
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function redirectWithOAuthError(redirectUri: string, state: string, error: string, description?: string): boolean {
  if (!isSafeOAuthRedirectUri(redirectUri)) return false;
  try {
    const url = new URL(redirectUri);
    url.searchParams.set('error', error);
    if (description) url.searchParams.set('error_description', description);
    if (state) url.searchParams.set('state', state);
    globalThis.location.href = url.toString();
    return true;
  } catch {
    return false;
  }
}

function buildAuthorizeUrlForReauth(): string {
  const url = new URL(globalThis.location.href);
  const prompt = url.searchParams.get('prompt');
  if (prompt) {
    const remaining = parsePromptList(prompt).filter((item) => item !== 'login');
    if (remaining.length > 0) url.searchParams.set('prompt', remaining.join(' '));
    else url.searchParams.delete('prompt');
  }
  url.searchParams.delete('max_age');
  return `${url.pathname}${url.search}`;
}

export default function OAuth2AuthorizePage() {
  const navigate = useNavigate();
  const search = oauth2AuthorizeRoute.useSearch();
  const autoTriggeredRef = useRef(false);

  const clientId = search.client_id ?? '';
  const redirectUri = search.redirect_uri ?? '';
  const responseType = search.response_type ?? 'code';
  const scope = search.scope ?? 'openid';
  const state = search.state ?? '';
  const nonce = search.nonce ?? '';
  const prompt = search.prompt ?? '';
  const maxAge = search.max_age ?? '';
  const loginHint = search.login_hint ?? '';
  const codeChallenge = search.code_challenge ?? '';
  const codeChallengeMethod = search.code_challenge_method ?? '';

  const [info, setInfo] = useState<OAuth2AuthorizeInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const authorize = async (nextInfo: OAuth2AuthorizeInfo, auto: boolean) => {
    if (autoTriggeredRef.current) return;
    autoTriggeredRef.current = true;
    setSubmitting(true);
    const prompts = parsePromptList(prompt);
    try {
      const { redirectUrl } = await api(
        oauth2AuthContract.authorize,
        {
          body: {
            client_id: clientId,
            redirect_uri: redirectUri,
            response_type: 'code',
            scope,
            state: state || undefined,
            nonce: nonce || undefined,
            prompt: prompts.includes('none') ? 'none' : prompts.includes('consent') ? 'consent' : undefined,
            max_age: maxAge ? Number(maxAge) : undefined,
            code_challenge: codeChallenge,
            code_challenge_method: 'S256',
          },
        },
        { silent: true },
      );
      if (!isSafeOAuthRedirectUri(redirectUrl)) {
        Toast.error('授权服务返回了不安全的跳转地址');
        autoTriggeredRef.current = false;
        setSubmitting(false);
        return;
      }
      globalThis.location.href = redirectUrl;
    } catch (err) {
      autoTriggeredRef.current = false;
      setSubmitting(false);
      const message = err instanceof Error && err.message ? err.message : '授权失败，请稍后重试';
      if (message === 'consent_required' || message === 'login_required') {
        redirectWithOAuthError(redirectUri, state, message, message.replace('_', ' '));
        return;
      }
      if (message.includes('重新登录') || message.includes('max_age')) {
        const target = buildAuthorizeUrlForReauth();
        void navigate({
          to: '/login',
          search: { redirect: target, username: loginHint || undefined, reauth: '1' },
          replace: true,
        });
        return;
      }
      if (auto && prompts.includes('none')) {
        redirectWithOAuthError(redirectUri, state, 'server_error', message);
        return;
      }
      setError(message);
      Toast.error(message);
      void nextInfo;
    }
  };

  useEffect(() => {
    autoTriggeredRef.current = false;
    const token = localStorage.getItem(TOKEN_KEY);
    const prompts = parsePromptList(prompt);

    if (!clientId || !redirectUri) {
      setError('缺少必要的授权参数（client_id / redirect_uri）');
      setLoading(false);
      return;
    }
    if (!isSafeOAuthRedirectUri(redirectUri)) {
      setError('redirect_uri 使用了不安全的协议');
      setLoading(false);
      return;
    }
    if (responseType !== 'code') {
      setError('仅支持 OAuth 2.1 授权码模式（response_type=code）');
      setLoading(false);
      return;
    }
    if (!codeChallenge) {
      setError('授权请求缺少 code_challenge，平台要求授权码流程必须使用 PKCE（S256）');
      setLoading(false);
      return;
    }
    if (codeChallengeMethod !== 'S256') {
      setError('仅支持 PKCE S256，请携带 code_challenge_method=S256');
      setLoading(false);
      return;
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) {
      setError('code_challenge 格式无效，应为 base64url 编码的 SHA-256 摘要（43 个字符）');
      setLoading(false);
      return;
    }
    if (prompts.includes('none') && prompts.length > 1) {
      setError('prompt=none 不能与其他 prompt 组合使用');
      setLoading(false);
      return;
    }
    if (!token) {
      if (prompts.includes('none')) {
        redirectWithOAuthError(redirectUri, state, 'login_required', 'User is not logged in');
        return;
      }
      const target =
        prompts.includes('login') || maxAge
          ? buildAuthorizeUrlForReauth()
          : `${globalThis.location.pathname}${globalThis.location.search}`;
      void navigate({
        to: '/login',
        search: { redirect: target, username: loginHint || undefined },
        replace: true,
      });
      return;
    }
    if (prompts.includes('login')) {
      const target = buildAuthorizeUrlForReauth();
      void navigate({
        to: '/login',
        search: { redirect: target, username: loginHint || undefined, reauth: '1' },
        replace: true,
      });
      return;
    }

    api(oauth2AuthContract.authorizeInfo, {
      query: {
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: responseType,
        scope,
        state: state || undefined,
        nonce: nonce || undefined,
        prompt: prompt || undefined,
        max_age: maxAge || undefined,
        login_hint: loginHint || undefined,
      },
    })
      .then((authorizeInfo) => {
        setInfo(authorizeInfo);
        setLoading(false);
        if (prompts.includes('none')) {
          if (authorizeInfo.consentRequired) {
            redirectWithOAuthError(redirectUri, state, 'consent_required', 'User consent is required');
            return;
          }
          void authorize(authorizeInfo, true);
          return;
        }
        if (!authorizeInfo.consentRequired && !prompts.includes('consent')) {
          void authorize(authorizeInfo, true);
        }
      })
      .catch((err: Error) => {
        setError(err.message || '应用信息加载失败');
        setLoading(false);
      });
    // search 参数在一次页面加载期间不变；仅在首次进入时加载授权信息
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleApprove = () => {
    if (!info) return;
    autoTriggeredRef.current = false;
    void authorize(info, false);
  };

  const handleDeny = () => {
    if (!redirectWithOAuthError(redirectUri, state, 'access_denied', 'User denied access')) {
      setError('拒绝授权的跳转地址不安全');
    }
  };

  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh' }}>
        <Spin size="large" />
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh' }}>
        <Card style={{ maxWidth: 400, textAlign: 'center' }}>
          <X size={48} color="var(--semi-color-danger)" style={{ marginBottom: 16 }} />
          <Title heading={4}>授权请求无效</Title>
          <Paragraph type="tertiary">{error}</Paragraph>
        </Card>
      </div>
    );
  }

  if (!info) return null;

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
      <Card style={{ width: '100%', maxWidth: 460, borderRadius: 'var(--semi-border-radius-large)' }}>
        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          {info.logoUrl ? (
            <Avatar src={info.logoUrl} size="extra-large" style={{ marginBottom: 12 }} />
          ) : (
            <div
              style={{
                width: 64,
                height: 64,
                borderRadius: '50%',
                background: 'var(--semi-color-primary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 12px',
              }}
            >
              <ShieldCheck size={32} color="#fff" />
            </div>
          )}
          <Title heading={4} style={{ marginBottom: 4 }}>
            {info.name}
          </Title>
          {info.description && <Text type="tertiary">{info.description}</Text>}
        </div>

        <Divider />

        <div style={{ margin: '16px 0' }}>
          <Text strong>该应用申请以下权限：</Text>
          <div style={{ marginTop: 12 }}>
            {info.scopeDetails.map((item) => (
              <div
                key={item.code}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 8,
                  padding: '8px 0',
                  borderBottom: '1px solid var(--semi-color-border)',
                }}
              >
                <Tag color="blue" size="small" style={{ marginTop: 2, flexShrink: 0 }}>
                  {item.code}
                </Tag>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <Text style={{ fontSize: 13 }}>{item.name}</Text>
                  {item.description && (
                    <Text type="tertiary" size="small">
                      {item.description}
                    </Text>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {info.alreadyGranted && (
          <div
            style={{
              marginBottom: 12,
              padding: '8px 12px',
              background: 'var(--semi-color-success-light-default)',
              borderRadius: 'var(--semi-border-radius-medium)',
            }}
          >
            <Text type="success" size="small">
              您已授权过相同权限，确认后即可继续
            </Text>
          </div>
        )}

        <Divider />

        <div style={{ marginTop: 16, textAlign: 'center' }}>
          <Text type="tertiary" size="small">
            授权即允许该应用按上述权限访问您的账户信息
          </Text>
        </div>

        <Space style={{ width: '100%', justifyContent: 'center', marginTop: 20 }}>
          <Button type="danger" theme="light" onClick={handleDeny} style={{ minWidth: 120 }}>
            拒绝
          </Button>
          <Button type="primary" loading={submitting} onClick={handleApprove} style={{ minWidth: 120 }}>
            同意授权
          </Button>
        </Space>
      </Card>
    </div>
  );
}
