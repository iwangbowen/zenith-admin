import { OAUTH_PROVIDERS } from '@zenith/shared/identity';
/** Method + complete route patterns, never broad URL-prefix exemptions. */
export const MAINTENANCE_EXCEPTIONS = [
  ...[
    '/api/health',
    '/api/health/livez',
    '/api/health/readyz',
    '/api/health/startupz',
    '/api/maintenance/status',
    '/api/settings/public',
  ].map((path) => ({ method: 'GET', path, reason: '状态探测或认证所需公开配置' })),
  ...[
    '/api/auth/login',
    '/api/auth/refresh',
    '/api/auth/logout',
    '/api/auth/logout-by-refresh',
    '/api/auth/mfa/verify',
    '/api/auth/session-conflict/resolve',
    '/api/auth/forgot-password',
    '/api/auth/reset-password',
    '/api/auth/enterprise/ldap/login',
    '/api/auth/enterprise/callback',
    '/api/auth/enterprise/saml/acs',
    '/api/auth/enterprise/saml/exchange',
  ].map((path) => ({ method: 'POST', path, reason: '认证或账号恢复，仍执行原有验证' })),
  ...[
    '/api/auth/me',
    '/api/auth/captcha',
    '/api/auth/oauth/providers',
    '/api/auth/enterprise/providers',
    '/api/auth/enterprise/{id}',
  ].map((path) => ({ method: 'GET', path, reason: '认证与当前身份' })),
  ...OAUTH_PROVIDERS.flatMap((provider) => [
    { method: 'GET', path: '/api/auth/oauth/' + provider, reason: '第三方认证授权入口' },
    {
      method: 'POST',
      path: '/api/auth/oauth/' + provider + '/callback',
      reason: '第三方登录，仍校验 OAuth 状态与凭证',
    },
  ]),
  { method: 'GET', path: '/api/maintenance/access', reason: '当前主体维护能力，仍执行认证' },
  { method: 'GET', path: '/api/ws', reason: '控制通道保留，业务帧另行检查维护策略' },
  {
    method: 'POST',
    path: '/api/public/payment/notify/{channel}/{callbackToken}',
    reason: '支付结果接收，仍执行验签与幂等',
  },
  {
    method: 'POST',
    path: '/api/public/payment/notify/wechat/{callbackToken}/complaints',
    reason: '微信投诉通知接收，仍执行商户绑定与验签',
  },
] as const;
export function maintenancePathMatches(pattern: string, path: string) {
  const a = pattern.split('/');
  const b = path.split('/');
  return (
    a.length === b.length &&
    a.every((part, index) => (/^\{\w+\}$/.test(part) ? b[index].length > 0 : part === b[index]))
  );
}
export function maintenanceException(method: string, path: string) {
  return MAINTENANCE_EXCEPTIONS.find((entry) => entry.method === method && maintenancePathMatches(entry.path, path));
}
export function maintenanceDecision(
  enabled: boolean,
  method: string,
  path: string,
  access?: { canView: boolean; canManage: boolean; canViewLogs: boolean; canBypass: boolean },
) {
  if (!enabled) return { allowed: true, reason: '未处于维护中' };
  const exception = maintenanceException(method, path);
  if (exception) return { allowed: true, reason: exception.reason };
  if (access?.canBypass) return { allowed: true, reason: '主体具有维护业务通行权限，业务权限仍需验证' };
  const managementPath = /^\/api\/maintenance(?:\/|$)/.test(path);
  const shellPath =
    method === 'GET' && ['/api/menus/user', '/api/settings/me', '/api/auth/me', '/api/auth/preferences'].includes(path);
  if ((managementPath || shellPath) && access && (access.canView || access.canManage || access.canViewLogs))
    return { allowed: true, reason: '维护管理恢复通路，仍需对应操作权限' };
  return { allowed: false, reason: '维护策略拒绝' };
}
export const MAINTENANCE_BOUNDARIES = [
  '仅控制 API 与实时业务入口，不是数据库只读锁',
  '已有 HTTP 请求、后台任务和关键回调可能继续写入',
  '非 API 的 CMS、短链和静态资源由部署层控制',
];
