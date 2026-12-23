/** 企业登录身份源发现与可用性判定（原 identity-providers.service.ts）。 */
import { db } from '../../../db';
import { tenantIdentityProviders, tenants } from '../../../db/schema';
import { requireRow } from '../../../lib/db-assert';
import { exactTenantCondition, isTenantActive, isTenantExpired } from '../../../lib/tenant';
import { getManageableProvider } from './crud';
import { ensureDirectoryProvider } from './directory';
import type { ProviderRow } from './shared';
import { and, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';

async function findEnterpriseLoginTenant(tenantCode?: string | null): Promise<number | null | undefined> {
  if (!tenantCode) return null;
  const [tenant] = await db
    .select({ id: tenants.id, status: tenants.status, expireAt: tenants.expireAt })
    .from(tenants)
    .where(eq(tenants.code, tenantCode))
    .limit(1);
  return tenant && isTenantActive(tenant) ? tenant.id : undefined;
}

export async function discoverEnterpriseIdentityProviders(tenantCode?: string | null) {
  const tenantId = await findEnterpriseLoginTenant(tenantCode);
  if (tenantId === undefined) return { tenantCode, providers: [] };

  const rows = await db
    .select({
      id: tenantIdentityProviders.id,
      name: tenantIdentityProviders.name,
      code: tenantIdentityProviders.code,
      type: tenantIdentityProviders.type,
    })
    .from(tenantIdentityProviders)
    .where(
      and(
        eq(tenantIdentityProviders.status, 'enabled'),
        exactTenantCondition(tenantIdentityProviders.tenantId, tenantId),
      ),
    )
    .orderBy(tenantIdentityProviders.id);
  return { tenantCode: tenantCode ?? null, providers: rows };
}

export function assertProviderUsable(row: ProviderRow): ProviderRow {
  if (row.status !== 'enabled') throw new HTTPException(400, { message: '身份源未启用' });
  if (row.tenant && row.tenant.status !== 'enabled') throw new HTTPException(403, { message: '租户已禁用' });
  if (row.tenant && isTenantExpired(row.tenant)) throw new HTTPException(403, { message: '租户已过期' });
  return row;
}

/** 按登录状态或同步源的租户归属加载可用身份源。 */
export async function getUsableProvider(id: number, tenantId: number | null) {
  const row = requireRow(
    await db.query.tenantIdentityProviders.findFirst({
      where: and(eq(tenantIdentityProviders.id, id), exactTenantCondition(tenantIdentityProviders.tenantId, tenantId)),
      with: { tenant: { columns: { name: true, code: true, status: true, expireAt: true } } },
    }),
    '身份源不存在',
  );
  return assertProviderUsable(row);
}

/** 公开登录与身份源发现使用同一个租户编码。空编码表示平台登录。 */
export async function getEnterpriseLoginProvider(id: number, tenantCode?: string | null) {
  const tenantId = await findEnterpriseLoginTenant(tenantCode);
  if (tenantId === undefined) throw new HTTPException(404, { message: '身份源不存在' });
  return getUsableProvider(id, tenantId);
}

/** 管理侧操作（测试连接 / 目录搜索 / 同步）用：先限定调用者租户作用域，再校验可用 */
export async function getManageableUsableProvider(id: number) {
  return assertProviderUsable(await getManageableProvider(id));
}

/** 通讯录同步连接器只加载与同步源同租户的 LDAP/AD 身份源。 */
export async function getUsableDirectoryProvider(id: number, tenantId: number | null) {
  const provider = await getUsableProvider(id, tenantId);
  ensureDirectoryProvider(provider);
  return provider;
}
