import { mpOAuthContract } from '@zenith/shared/mp';
import { mock } from '@/mocks/utils/contract';
import { requireItem } from '@/mocks/utils/crud';
import { mockMpAccounts } from '@/mocks/data/mp-accounts';

/** 网页授权链接生成 + JS-SDK 签名（Demo 模式纯计算，不访问微信） */
export const mpOAuthHandlers = [
  mock(mpOAuthContract.buildUrl, ({ body, ok }) => {
    const a = requireItem(mockMpAccounts, body.accountId, '公众号不存在', { status: 404 });
    const params = new URLSearchParams({
      appid: a.appId,
      redirect_uri: body.redirectUri,
      response_type: 'code',
      scope: body.scope,
      ...(body.state ? { state: body.state } : {}),
    });
    return ok({ url: `https://open.weixin.qq.com/connect/oauth2/authorize?${params.toString()}#wechat_redirect` });
  }),
];
