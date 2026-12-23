import { httpGet, httpPost, HttpClientError } from '../http-client';
import type { OAuthProvider, OAuthProviderConfig, OAuthTokenResult, OAuthUserInfo } from './types';

const NEW_API = 'https://api.dingtalk.com';

export class DingTalkProvider implements OAuthProvider {
  readonly provider = 'dingtalk' as const;
  constructor(private readonly cfg: OAuthProviderConfig) {}

  getAuthUrl(state: string): string {
    const params = new URLSearchParams({
      client_id: this.cfg.clientId,
      redirect_uri: `${this.cfg.callbackBaseUrl}/oauth/callback/dingtalk`,
      response_type: 'code',
      scope: 'openid',
      prompt: 'consent',
      state,
    });
    return `https://login.dingtalk.com/oauth2/auth?${params}`;
  }

  async getToken(code: string): Promise<OAuthTokenResult> {
    const resp = await httpPost(
      `${NEW_API}/v1.0/oauth2/userAccessToken`,
      {
        clientId: this.cfg.clientId,
        clientSecret: this.cfg.clientSecret,
        code,
        grantType: 'authorization_code',
      },
      {
        timeout: 10_000,
        retries: 1,
      },
    );
    if (!resp.ok) throw new HttpClientError('DingTalk token request failed', { status: resp.status, url: resp.url });
    const data = await resp.json<Record<string, unknown>>();
    if (!data.accessToken) throw new Error(`DingTalk OAuth error: ${JSON.stringify(data)}`);
    return {
      accessToken: data.accessToken as string,
      refreshToken: data.refreshToken as string | undefined,
      expiresIn: data.expireIn as number | undefined,
    };
  }

  async getUserInfo(token: OAuthTokenResult): Promise<OAuthUserInfo> {
    const resp = await httpGet(`${NEW_API}/v1.0/contact/users/me`, {
      headers: { 'x-acs-dingtalk-access-token': token.accessToken },
      timeout: 10_000,
      retries: 1,
    });
    if (!resp.ok) throw new HttpClientError('DingTalk userinfo request failed', { status: resp.status, url: resp.url });
    const data = await resp.json<Record<string, unknown>>();
    const email = data.email as string | undefined;
    return {
      openId: data.openId as string,
      unionId: data.unionId as string | undefined,
      nickname: (data.nick as string) || '',
      avatar: data.avatarUrl as string | undefined,
      email,
      // 邮箱由钉钉企业通讯录维护，视为已验证
      emailVerified: !!email,
    };
  }
}
