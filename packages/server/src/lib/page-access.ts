import { ALL_PERMISSIONS } from '@zenith/shared/permissions';
import { isPageReadPermission, permissionFeatureKeys } from '@zenith/shared/permission-features';
import { listPermissionCatalog } from '@zenith/shared/permission-catalog';
import { SEED_MENUS } from '@zenith/shared/seed/menus';
import { SETTINGS_MODULES } from '@zenith/shared/settings';
import { config } from '../config';
import { menus } from '../db/schema';
import type { DbExecutor } from '../db/types';

type PageRow = Pick<
  typeof menus.$inferSelect,
  'id' | 'parentId' | 'title' | 'type' | 'status' | 'featureKey' | 'path' | 'permission'
>;

const platformPaths = new Set([
  '/ai/providers',
  '/ai/tools',
  '/open-platform/stats',
  '/system/maintenance',
  '/system/channels',
  '/system/channel-cs',
  '/system/channel-dashboard',
  '/system/tenants',
  '/system/tenant-packages',
  '/system/license',
  '/system/oauth-config',
  '/system/console-logs',
  '/system/sql-monitor',
  '/system/exception-logs',
  '/system/api-access-logs',
  '/system/rate-limit',
  '/system/cache',
  '/system/file-configs',
  '/system/job-monitor',
  '/system/monitor',
  '/system/monitor/websocket',
  '/system/cron-jobs',
  '/system/ip-access',
  '/system/email-config',
  '/system/push-configs',
  '/system/retention',
  '/system/app-releases',
  '/system/db-admin',
  '/system/scheduler',
  '/system/ops-overview',
  '/system/hosts',
  '/system/terminal',
  '/system/terminal/sessions',
  '/system/terminal/recordings',
  '/system/processes',
  '/system/ports',
  '/system/docker',
  '/system/services',
  '/system/log-files',
  '/system/log-viewer',
  '/system/network-diag',
  '/system/firewall',
  '/system/nginx-sites',
  '/system/ssl-certificates',
  '/system/deploy',
  ...Object.values(SETTINGS_MODULES).flatMap((setting) => (setting.platformOnly && setting.page ? [setting.page] : [])),
]);

/** 平台专属页面的菜单名：租户角色/用户不得通过显式权限码绕过菜单隐藏。 */
const platformMenuNames = new Set(
  SEED_MENUS.flatMap((menu) => (menu.name && menu.path && platformPaths.has(menu.path) ? [menu.name] : [])),
);

/**
 * 仅被平台限定接口引用的权限码（如菜单写操作、地区写操作、异步任务清理/策略配置）：
 * 即便所属页面仍对租户开放（只读查看），这些操作权限也不应授予租户角色。
 */
const platformOnlyPermissionCodes = (() => {
  const limitedByCode = new Map<string, boolean>();
  for (const entry of listPermissionCatalog()) {
    const limited = entry.platformOnly === true || entry.platformOnly === 'multi-tenant';
    for (const code of entry.permissions) {
      limitedByCode.set(code, (limitedByCode.get(code) ?? true) && limited);
    }
  }
  // data-mask 写操作同样仅平台超管可执行；该码被权限目录只读接口作为备选权限引用，无法仅靠接口清单判定
  limitedByCode.set('system:data-mask:update', true);
  return new Set([...limitedByCode.entries()].filter(([, limited]) => limited).map(([code]) => code));
})();

export function isPermissionAvailable(code: string, features: ReadonlySet<string> | null, platform = true): boolean {
  if (!Object.hasOwn(ALL_PERMISSIONS, code)) return false;
  if (config.multiTenantMode && !platform) {
    if (platformOnlyPermissionCodes.has(code)) return false;
    const meta = ALL_PERMISSIONS[code];
    const names = typeof meta.menu === 'string' ? [meta.menu] : (meta.menu ?? []);
    if (names.some((name) => platformMenuNames.has(name))) return false;
  }
  const keys = permissionFeatureKeys(code);
  return features === null || keys.size === 0 || [...keys].some((key) => key === null || features.has(key));
}

/** Pages and their ancestors must be enabled and available in the same tenant. */
export function availableNavigation<T extends PageRow>(
  rows: readonly T[],
  features: ReadonlySet<string> | null,
  platform: boolean,
): T[] {
  const allowed = new Map(
    rows
      .filter(
        (row) =>
          row.status === 'enabled' &&
          (!features || !row.featureKey || features.has(row.featureKey)) &&
          (!config.multiTenantMode || platform || !row.path || !platformPaths.has(row.path)),
      )
      .map((row) => [row.id, row]),
  );
  return [...allowed.values()].filter((row) => {
    const seen = new Set([row.id]);
    let parentId = row.parentId;
    while (parentId !== 0) {
      const parent = allowed.get(parentId);
      if (!parent || seen.has(parentId)) return false;
      seen.add(parentId);
      parentId = parent.parentId;
    }
    return true;
  });
}

export function readPageAccessRows(executor: DbExecutor): PromiseLike<PageRow[]> {
  return executor
    .select({
      id: menus.id,
      parentId: menus.parentId,
      title: menus.title,
      type: menus.type,
      status: menus.status,
      featureKey: menus.featureKey,
      path: menus.path,
      permission: menus.permission,
    })
    .from(menus);
}

export function getPageReadCode(page: Pick<PageRow, 'type' | 'permission'>): string | null {
  return page.type === 'menu' && page.permission && isPageReadPermission(page.permission) ? page.permission : null;
}
