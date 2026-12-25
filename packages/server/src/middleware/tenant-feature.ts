import type { MiddlewareHandler, Context } from 'hono';
import { tryGetContext } from 'hono/context-storage';
import { LICENSE_FEATURE_LABELS, type LicenseFeatureKey } from '@zenith/shared/licensing';
import { config } from '../config';
import { errBody } from '../lib/openapi-schemas';
import type { JwtPayload } from './auth';

const featureByPath = new Map<string, LicenseFeatureKey>();

function normalizeMountPath(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  return trimmed || '/';
}

/**
 * 记录路由挂载前缀对应的 License/套餐功能。
 * `defineRouteDomain()` 已保证功能 key 合法，这里只负责运行时路由前缀匹配。
 */
export function registerTenantFeatureMount(path: string, feature: LicenseFeatureKey): void {
  featureByPath.set(normalizeMountPath(path), feature);
}

/** 仅供测试隔离使用。 */
export function resetTenantFeatureMounts(): void {
  featureByPath.clear();
}

export function resolveTenantFeatureByPath(path: string): LicenseFeatureKey | undefined {
  const normalizedPath = normalizeMountPath(path);
  let matched: LicenseFeatureKey | undefined;
  let matchedLength = -1;
  for (const [prefix, feature] of featureByPath) {
    if (normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)) {
      if (prefix.length > matchedLength) {
        matched = feature;
        matchedLength = prefix.length;
      }
    }
  }
  return matched;
}

type ScopeCarrier = {
  get: (key: string) => unknown;
};

function isPlatformAdminPayload(user: JwtPayload): boolean {
  return (user.roles ?? []).includes('super_admin') && (user.tenantId ?? null) === null;
}

function resolveTenantScope(c: Context): { tenantId: number | null; platformAdmin: boolean } {
  const user = c.get('user') as JwtPayload | undefined;
  if (user) {
    if (isPlatformAdminPayload(user)) return { tenantId: null, platformAdmin: true };
    return { tenantId: user.tenantId ?? null, platformAdmin: false };
  }
  const carrier = tryGetContext<never>() as ScopeCarrier | undefined;
  const member = carrier?.get('member') as { tenantId?: number | null } | undefined;
  if (member) return { tenantId: member.tenantId ?? null, platformAdmin: false };
  const openPrincipal = carrier?.get('openPrincipal') as { tenantId?: number | null } | undefined;
  if (openPrincipal) return { tenantId: openPrincipal.tenantId ?? null, platformAdmin: false };
  const iotDevice = carrier?.get('iotDevice') as { tenantId?: number | null } | undefined;
  if (iotDevice) return { tenantId: iotDevice.tenantId ?? null, platformAdmin: false };
  return { tenantId: null, platformAdmin: false };
}

/**
 * 租户套餐功能门控：
 * - 平台管理员（未切换租户视角的超级管理员）不受租户套餐限制；
 * - 未绑定套餐（featureSet === null）按现有语义视为不限功能；
 * - 套餐已禁用返回空集合，所有功能路由 fail-closed；
 * - 根据路由挂载前缀或操作显式 feature 校验当前主体所属租户的套餐功能。
 *
 * 该中间件必须挂在认证中间件之后，确保能够解析当前用户/会员/开放平台主体。
 */
export function tenantFeatureGate(explicitFeature?: LicenseFeatureKey): MiddlewareHandler {
  return async (c, next) => {
    if (!config.multiTenantMode) return next();
    const feature = explicitFeature ?? resolveTenantFeatureByPath(c.req.path);
    if (!feature) return next();
    const { tenantId, platformAdmin } = resolveTenantScope(c);
    if (platformAdmin || tenantId == null) return next();
    const { getTenantPackageFeatureSet } = await import('../lib/tenant-package');
    const features = await getTenantPackageFeatureSet(tenantId);
    if (features === null || features.has(feature)) return next();
    const label = LICENSE_FEATURE_LABELS[feature] ?? feature;
    return c.json(errBody(`当前租户套餐未包含「${label}」功能`, 403), 403);
  };
}
