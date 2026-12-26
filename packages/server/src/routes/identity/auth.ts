import { OpenAPIHono } from '@hono/zod-openapi';
import { authContract } from '@zenith/shared/identity';
import { authRateLimit, captchaRateLimit, sensitiveRateLimit } from '../../middleware/rate-limit';
import {
  generateCaptcha,
  resolveCaptchaComplexity,
  resolveCaptchaProvider,
  verifySliderCaptchaAndIssueToken,
} from '../../lib/captcha';
import { getSettings } from '../../lib/settings';
import { defineContractRoute } from '../../lib/contract-route';
import { validationHook, okBody } from '../../lib/openapi-schemas';

import { getClientInfo } from '../../lib/request-helpers';

import { signatureRoutes } from './signatures';
import { lazyService } from '../../lib/lazy-service';

const {
  login,
  register,
  refreshAccessToken,
  logoutSession,
  logoutByRefreshToken,
  getMyProfile,
  updateMyProfile,
  changeMyPassword,
  verifyMyPassword,
  listMyLoginLogs,
  listMyOperationLogs,
  listMySessions,
  deleteMyOtherSessions,
  deleteMySession,
  switchTenantView,
  listSwitchableTenants,
  forgotPassword,
  resetPassword,
  getMyPreferences,
  saveMyPreferences,
  getMyFavoriteMenus,
  saveMyFavoriteMenus,
  verifyMfaLogin,
  resolveSessionConflict,
} = lazyService(() => import('../../services/identity/auth.service'));
const {
  beginTotpSetup,
  beginMfaEnrollment,
  deleteMyMfaFactor,
  disableMyMfaFactor,
  listMyMfaFactors,
  listMyTrustedDevices,
  removeMyTrustedDevice,
  verifyTotpSetup,
} = lazyService(() => import('../../services/identity/identity-security.service'));

const auth = new OpenAPIHono({ defaultHook: validationHook });

const captchaRoute = defineContractRoute(authContract.captcha, {
  middleware: [captchaRateLimit] as const,
  handler: async (c) => {
    const { captchaEnabled, captchaComplexity, captchaProvider } = await getSettings('auth');
    const provider = resolveCaptchaProvider(captchaProvider);
    c.header('Cache-Control', 'no-store');
    if (!captchaEnabled) {
      return c.json(okBody({ enabled: false, provider, captchaId: '', svg: '', slider: null }), 200);
    }
    const result = await generateCaptcha(provider, resolveCaptchaComplexity(captchaComplexity));
    return c.json(okBody({ enabled: true, ...result }), 200);
  },
});

const verifyCaptchaRoute = defineContractRoute(authContract.verifyCaptcha, {
  middleware: [captchaRateLimit] as const,
  handler: async (c) => {
    c.header('Cache-Control', 'no-store');
    const token = await verifySliderCaptchaAndIssueToken(c.req.valid('json'));
    if (token) return c.json(okBody({ verified: true, captchaToken: token }), 200);
    const { captchaComplexity, captchaProvider } = await getSettings('auth');
    const challenge = await generateCaptcha(
      resolveCaptchaProvider(captchaProvider),
      resolveCaptchaComplexity(captchaComplexity),
    );
    return c.json(okBody({ verified: false, challenge, message: '验证码错误或已过期' }, '验证码错误或已过期'), 200);
  },
});

const loginRoute = defineContractRoute(authContract.login, {
  middleware: [authRateLimit] as const,
  handler: async (c) => {
    const result = await login({ ...c.req.valid('json'), ...getClientInfo(c) });
    // 失败防护命中时返回的是验证码挑战（不是一次成功登录，也不要求重输密码）
    if ('captchaRequired' in result) return c.json(okBody(result, result.message), 200);
    return c.json(okBody(result, '登录成功'), 200);
  },
});

const registerRoute = defineContractRoute(authContract.register, {
  middleware: [sensitiveRateLimit] as const,
  handler: async (c) => {
    const { ip, ua } = getClientInfo(c);
    const result = await register({ ...c.req.valid('json'), ip, ua });
    return c.json(okBody(result, '注册成功'), 200);
  },
});

const refreshRoute = defineContractRoute(authContract.refresh, {
  middleware: [] as const,
  handler: async (c) => {
    const { refreshToken } = c.req.valid('json');
    return c.json(okBody(await refreshAccessToken(refreshToken, getClientInfo(c))), 200);
  },
});

const mfaVerifyRoute = defineContractRoute(authContract.mfaVerify, {
  middleware: [authRateLimit] as const,
  handler: async (c) => {
    const { challengeId, code, rememberDevice } = c.req.valid('json');
    const result = await verifyMfaLogin(challengeId, code, rememberDevice);
    return c.json(okBody(result, '登录成功'), 200);
  },
});

const mfaEnrollmentSetupRoute = defineContractRoute(authContract.mfaEnrollmentSetup, {
  middleware: [authRateLimit] as const,
  handler: async (c) => {
    const { challengeId } = c.req.valid('json');
    return c.json(okBody(await beginMfaEnrollment(challengeId), '获取成功'), 200);
  },
});

const resolveSessionConflictRoute = defineContractRoute(authContract.resolveSessionConflict, {
  middleware: [authRateLimit] as const,
  handler: async (c) => {
    const result = await resolveSessionConflict(c.req.valid('json').ticket);
    return c.json(okBody(result, 'mfaRequired' in result ? '请完成多因素认证' : '登录成功'), 200);
  },
});

const logoutRoute = defineContractRoute(authContract.logout, {
  handler: async (c) => {
    const { ip, ua } = getClientInfo(c);
    await logoutSession({ ip, ua });
    return c.json(okBody(null, '已退出登录'), 200);
  },
});

const logoutByRefreshRoute = defineContractRoute(authContract.logoutByRefresh, {
  middleware: [authRateLimit] as const,
  handler: async (c) => {
    const { ip, ua } = getClientInfo(c);
    await logoutByRefreshToken(c.req.valid('json').refreshToken, { ip, ua });
    return c.json(okBody(null, '已退出登录'), 200);
  },
});

const meRoute = defineContractRoute(authContract.me, {
  handler: async (c) => c.json(okBody(await getMyProfile()), 200),
});

const profileRoute = defineContractRoute(authContract.updateProfile, {
  handler: async (c) => c.json(okBody(await updateMyProfile(c.req.valid('json')), '资料已更新'), 200),
});

const passwordRoute = defineContractRoute(authContract.changePassword, {
  handler: async (c) => {
    const { oldPassword, newPassword } = c.req.valid('json');
    await changeMyPassword(oldPassword, newPassword);
    return c.json(okBody(null, '密码修改成功'), 200);
  },
});

const myLoginLogsRoute = defineContractRoute(authContract.myLoginLogs, {
  handler: async (c) => c.json(okBody(await listMyLoginLogs(c.req.valid('query'))), 200),
});

const myOperationLogsRoute = defineContractRoute(authContract.myOperationLogs, {
  handler: async (c) => c.json(okBody(await listMyOperationLogs(c.req.valid('query'))), 200),
});

const mySessionsRoute = defineContractRoute(authContract.mySessions, {
  handler: async (c) => c.json(okBody(await listMySessions()), 200),
});

const deleteOtherSessionsRoute = defineContractRoute(authContract.deleteOtherSessions, {
  handler: async (c) => {
    const count = await deleteMyOtherSessions();
    return c.json(okBody({ count }, `已退出 ${count} 个其他设备`), 200);
  },
});

const deleteSessionRoute = defineContractRoute(authContract.deleteSession, {
  handler: async (c) => {
    await deleteMySession(c.req.valid('param').tokenId);
    return c.json(okBody(null, '已退出该设备'), 200);
  },
});

const switchTenantRoute = defineContractRoute(authContract.switchTenant, {
  handler: async (c) => {
    const { tenantId } = c.req.valid('json');
    const { ip, ua } = getClientInfo(c);
    const { message, ...data } = await switchTenantView(tenantId, ip, ua);
    return c.json(okBody(data, message), 200);
  },
});

const authTenantsRoute = defineContractRoute(authContract.tenants, {
  handler: async (c) => c.json(okBody(await listSwitchableTenants()), 200),
});

const forgotPasswordRoute = defineContractRoute(authContract.forgotPassword, {
  middleware: [sensitiveRateLimit] as const,
  handler: async (c) => {
    await forgotPassword(c.req.valid('json').email);
    return c.json(okBody(null, '如邮箱已注册，重置链接已发送至您的邮箱'), 200);
  },
});

const resetPasswordRoute = defineContractRoute(authContract.resetPassword, {
  middleware: [sensitiveRateLimit] as const,
  handler: async (c) => {
    const { token, newPassword } = c.req.valid('json');
    await resetPassword(token, newPassword);
    return c.json(okBody(null, '密码已重置，请使用新密码登录'), 200);
  },
});

const getPreferencesRoute = defineContractRoute(authContract.preferences, {
  handler: async (c) => c.json(okBody(await getMyPreferences()), 200),
});

const savePreferencesRoute = defineContractRoute(authContract.savePreferences, {
  handler: async (c) => c.json(okBody(await saveMyPreferences(c.req.valid('json'))), 200),
});

const getFavoriteMenusRoute = defineContractRoute(authContract.favoriteMenus, {
  handler: async (c) => c.json(okBody(await getMyFavoriteMenus()), 200),
});

const saveFavoriteMenusRoute = defineContractRoute(authContract.saveFavoriteMenus, {
  handler: async (c) => c.json(okBody(await saveMyFavoriteMenus(c.req.valid('json').menuIds)), 200),
});

const verifyPasswordRoute = defineContractRoute(authContract.verifyPassword, {
  handler: async (c) => {
    await verifyMyPassword(c.req.valid('json').password);
    return c.json(okBody(null, '验证通过'), 200);
  },
});

const myMfaFactorsRoute = defineContractRoute(authContract.mfaFactors, {
  handler: async (c) => c.json(okBody(await listMyMfaFactors()), 200),
});

const beginTotpSetupRoute = defineContractRoute(authContract.beginTotpSetup, {
  handler: async (c) => c.json(okBody(await beginTotpSetup()), 200),
});

const verifyTotpSetupRoute = defineContractRoute(authContract.verifyTotpSetup, {
  handler: async (c) => {
    const { factorId, code } = c.req.valid('json');
    await verifyTotpSetup(factorId, code);
    return c.json(okBody(null, '绑定成功'), 200);
  },
});

const disableMfaFactorRoute = defineContractRoute(authContract.disableMfaFactor, {
  handler: async (c) => {
    await disableMyMfaFactor(c.req.valid('param').id);
    return c.json(okBody(null, '已停用'), 200);
  },
});

const deleteMfaFactorRoute = defineContractRoute(authContract.deleteMfaFactor, {
  handler: async (c) => {
    await deleteMyMfaFactor(c.req.valid('param').id);
    return c.json(okBody(null, '已删除'), 200);
  },
});

const myTrustedDevicesRoute = defineContractRoute(authContract.trustedDevices, {
  handler: async (c) => c.json(okBody(await listMyTrustedDevices()), 200),
});

const deleteTrustedDeviceRoute = defineContractRoute(authContract.removeTrustedDevice, {
  handler: async (c) => {
    await removeMyTrustedDevice(c.req.valid('param').id);
    return c.json(okBody(null, '已移除'), 200);
  },
});

// /my-sessions/others 先于 /my-sessions/{tokenId} 注册，否则 "others" 会被当成 tokenId
auth.openapiRoutes([
  ...signatureRoutes,
  captchaRoute,
  verifyCaptchaRoute,
  loginRoute,
  registerRoute,
  refreshRoute,
  mfaVerifyRoute,
  mfaEnrollmentSetupRoute,
  resolveSessionConflictRoute,
  logoutRoute,
  logoutByRefreshRoute,
  meRoute,
  profileRoute,
  passwordRoute,
  myLoginLogsRoute,
  myOperationLogsRoute,
  mySessionsRoute,
  deleteOtherSessionsRoute,
  deleteSessionRoute,
  switchTenantRoute,
  authTenantsRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  getPreferencesRoute,
  savePreferencesRoute,
  getFavoriteMenusRoute,
  saveFavoriteMenusRoute,
  verifyPasswordRoute,
  myMfaFactorsRoute,
  beginTotpSetupRoute,
  verifyTotpSetupRoute,
  disableMfaFactorRoute,
  deleteMfaFactorRoute,
  myTrustedDevicesRoute,
  deleteTrustedDeviceRoute,
] as const);

export default auth;
