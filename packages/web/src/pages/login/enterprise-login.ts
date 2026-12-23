import { enterpriseAuthContract } from '@zenith/shared/identity';
import type { TenantIdentityProviderSummary } from '@zenith/shared/identity';
import { api } from '@/lib/contract-query';
import { rememberEnterprisePending } from '@/lib/enterprise-pending';

/** 发起企业 OIDC / SAML 跳转：取授权链接并记录当前标签页的 state，供回调页校验登录 CSRF */
export async function beginEnterpriseLogin(
  provider: TenantIdentityProviderSummary,
  options: { tenantCode?: string; redirectTo: string },
): Promise<string> {
  const { authUrl, state } = await api(
    enterpriseAuthContract.authUrl,
    {
      params: { id: provider.id },
      query: { redirect: options.redirectTo, tenantCode: options.tenantCode },
    },
    { silent: true },
  );
  if (!state) throw new Error('该企业登录方式暂不可用，请联系管理员配置');
  rememberEnterprisePending({
    state,
    providerId: provider.id,
    tenantCode: options.tenantCode,
    redirectTo: options.redirectTo,
  });
  return authUrl;
}
