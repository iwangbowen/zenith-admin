import { useEffect, useState } from 'react';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { Spin, Toast } from '@douyinfe/semi-ui';
import { REFRESH_TOKEN_KEY, TOKEN_KEY } from '@zenith/shared/core';
import { enterpriseAuthContract } from '@zenith/shared/identity';
import { api } from '@/lib/contract-query';
import { ApiError } from '@/lib/query';
import { markPostLoginHome } from '@/lib/post-login';
import { handoffFromLoginResult, toHistoryState } from '@/lib/mfa-handoff';
import { takeEnterprisePending } from '@/lib/enterprise-pending';
import { resolveSafeInternalPath } from '@/lib/safe-redirect';

const enterpriseCallbackRoute = getRouteApi('/enterprise/callback');

export default function EnterpriseCallbackPage() {
  const { samlTicket, code, state } = enterpriseCallbackRoute.useSearch();
  const navigate = useNavigate();
  const [message, setMessage] = useState('正在处理企业登录...');

  useEffect(() => {
    const fail = (text: string) => {
      setMessage(text);
      Toast.error(text);
      setTimeout(() => {
        void navigate({ to: '/login', replace: true }).catch(() => {});
      }, 2000);
    };

    // 校验跳转前保存在当前标签页的 state，避免消费他人 IdP 账号的 code / SAML 票据（登录 CSRF）
    const pending = takeEnterprisePending();
    if (!pending || !state || pending.state !== state) {
      fail('企业登录状态已失效，请从登录页重新发起登录');
      return;
    }

    const callback = samlTicket
      ? api(enterpriseAuthContract.samlExchange, { body: { ticket: samlTicket } }, { silent: true })
      : code && state
        ? api(enterpriseAuthContract.callback, { body: { code, state } }, { silent: true })
        : null;
    if (!callback) {
      fail('企业登录参数不完整');
      return;
    }

    callback
      .then(({ loginResult, redirectTo }) => {
        // 企业 SSO 与密码登录共用 MFA 策略与会话并发判定：命中挑战 / 冲突时交给登录页的验证表单 / 确认弹层
        const target = resolveSafeInternalPath(redirectTo ?? pending.redirectTo);
        const handoff = handoffFromLoginResult(loginResult, target);
        if (handoff) {
          void navigate({ to: '/login', replace: true, state: toHistoryState(handoff) }).catch(() => {});
          return;
        }
        if (!('token' in loginResult)) return;
        localStorage.setItem(TOKEN_KEY, loginResult.token.accessToken);
        localStorage.setItem(REFRESH_TOKEN_KEY, loginResult.token.refreshToken);
        Toast.success('登录成功');
        if (target === '/') markPostLoginHome();
        // 整页加载目标地址：AuthProvider 重新读取会话，同时保留登录前要回跳的站内路径
        globalThis.location.replace(target);
      })
      .catch((err: unknown) => {
        fail((err instanceof ApiError && err.message) || '企业登录失败');
      });
  }, [code, navigate, samlTicket, state]);

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100vh',
        gap: 16,
      }}
    >
      <Spin size="large" />
      <span>{message}</span>
    </div>
  );
}
