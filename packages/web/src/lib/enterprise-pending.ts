const STORAGE_KEY = 'zenith_enterprise_pending';

export interface EnterprisePendingState {
  state: string;
  providerId: number;
  tenantCode?: string;
  redirectTo?: string | null;
}

/**
 * 企业 SSO 跳转前写入当前标签页的待校验状态。回调页必须能读到同一条 state 才继续兑换，
 * 防止攻击者把自己 IdP 账号的 code / SAML 票据塞给受害者完成登录 CSRF。
 */
export function rememberEnterprisePending(pending: EnterprisePendingState): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch {
    // sessionStorage 不可用（隐私模式等）时回调页将因缺少待校验状态拒绝登录并提示重新发起
  }
}

/** 取出并消费企业 SSO 待校验状态；任何字段缺失或格式错误均视为无效 */
export function takeEnterprisePending(): EnterprisePendingState | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    sessionStorage.removeItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EnterprisePendingState>;
    if (typeof parsed.state !== 'string' || !parsed.state) return null;
    if (typeof parsed.providerId !== 'number' || !Number.isInteger(parsed.providerId) || parsed.providerId <= 0) {
      return null;
    }
    return {
      state: parsed.state,
      providerId: parsed.providerId,
      tenantCode: typeof parsed.tenantCode === 'string' && parsed.tenantCode ? parsed.tenantCode : undefined,
      redirectTo: typeof parsed.redirectTo === 'string' ? parsed.redirectTo : null,
    };
  } catch {
    return null;
  }
}
