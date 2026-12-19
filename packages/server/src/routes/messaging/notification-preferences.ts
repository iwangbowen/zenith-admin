/**
 * 个人通知偏好路由：矩阵、全局设置。
 * 全部为登录用户自助操作，不挂权限码（与「我的站内信」同规格）。
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { notificationPreferenceContract } from '@zenith/shared/messaging';
import { defineContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { lazyService } from '../../lib/lazy-service';
const { getMyNotificationMatrix, getMyNotificationSettings, saveMyNotificationPreferences, saveMyNotificationSettings } = lazyService(() => import('../../services/messaging/notification-preferences.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

const matrixRoute = defineContractRoute(notificationPreferenceContract.matrix, {
  handler: async (c) => c.json(okBody(await getMyNotificationMatrix()), 200),
});

const saveMatrixRoute = defineContractRoute(notificationPreferenceContract.saveMatrix, {
  handler: async (c) => {
    await saveMyNotificationPreferences(c.req.valid('json'));
    return c.json(okBody(null, '保存成功'), 200);
  },
});

const settingsRoute = defineContractRoute(notificationPreferenceContract.settings, {
  handler: async (c) => c.json(okBody(await getMyNotificationSettings()), 200),
});

const saveSettingsRoute = defineContractRoute(notificationPreferenceContract.saveSettings, {
  handler: async (c) => c.json(okBody(await saveMyNotificationSettings(c.req.valid('json')), '保存成功'), 200),
});

router.openapiRoutes([
  matrixRoute,
  saveMatrixRoute,
  settingsRoute,
  saveSettingsRoute,
] as const);

export default router;
