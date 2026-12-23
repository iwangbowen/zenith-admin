/** 身份源配置 CRUD（原 identity-providers.service.ts）。 */
import { db } from '../../../db';
import { tenantIdentityProviders, tenants } from '../../../db/schema';
import { formatTimestamps } from '../../../lib/datetime';
import { requireRow } from '../../../lib/db-assert';
import { rethrowPgUniqueViolation } from '../../../lib/db-errors';
import { listOrderBy } from '../../../lib/list-order';
import { buildListResult } from '../../../lib/list-query';
import { pageOffset } from '../../../lib/pagination';
import { exactTenantCondition, isTenantExpired, resolveManagedTenantId, tenantScope } from '../../../lib/tenant';
import { buildWhere, keywordCondition } from '../../../lib/where-helpers';
import { assertDefaultRolesGrantable } from '../role-grant';
import { maskSecret, normalizeMapping, SECRET_MASK, type ProviderRow } from './shared';
import type { QueryOutputOf } from '@zenith/shared/core';
import type {
  CreateTenantIdentityProviderInput,
  IdentityProviderType,
  UpdateTenantIdentityProviderInput,
  identityProviderContract,
} from '@zenith/shared/identity';
import { and, desc, eq, ne } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';

export function mapIdentityProvider(row: ProviderRow) {
  return {
    id: row.id,
    tenantId: row.tenantId ?? null,
    tenantName: row.tenant?.name ?? null,
    name: row.name,
    code: row.code,
    type: row.type,
    status: row.status,
    issuer: row.issuer,
    authorizationEndpoint: row.authorizationEndpoint,
    tokenEndpoint: row.tokenEndpoint,
    userinfoEndpoint: row.userinfoEndpoint,
    jwksUri: row.jwksUri,
    clientId: row.clientId,
    clientSecret: maskSecret(row.clientSecret),
    scopes: row.scopes,
    samlSsoUrl: row.samlSsoUrl,
    samlEntityId: row.samlEntityId,
    samlCertificate: maskSecret(row.samlCertificate),
    ldapUrl: row.ldapUrl,
    ldapStartTls: row.ldapStartTls,
    ldapSkipTlsVerify: row.ldapSkipTlsVerify,
    ldapBaseDn: row.ldapBaseDn,
    ldapBindDn: row.ldapBindDn,
    ldapBindPassword: maskSecret(row.ldapBindPassword),
    ldapUserFilter: row.ldapUserFilter,
    ldapUserSearchFilter: row.ldapUserSearchFilter,
    ldapSyncFilter: row.ldapSyncFilter,
    ldapGroupBaseDn: row.ldapGroupBaseDn,
    ldapGroupFilter: row.ldapGroupFilter,
    ldapTimeoutMs: row.ldapTimeoutMs,
    attributeMapping: normalizeMapping(row.attributeMapping, row.type),
    jitEnabled: row.jitEnabled,
    autoLinkByEmail: row.autoLinkByEmail,
    defaultRoleIds: row.defaultRoleIds,
    remark: row.remark,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    ...formatTimestamps(row),
  };
}

async function ensureTenantUsable(tenantId: number | null | undefined) {
  if (tenantId == null) return null;
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  requireRow(tenant, '租户不存在');
  if (tenant.status !== 'enabled') throw new HTTPException(403, { message: '租户已禁用' });
  if (isTenantExpired(tenant)) throw new HTTPException(403, { message: '租户已过期' });
  return tenant;
}

const PROVIDER_TENANT_SCOPE_MESSAGE = '无权为其他租户或平台配置身份源';

/**
 * 管理侧读取：id + 调用者租户作用域，越界一律 404（不暴露存在性）。
 * 公开登录流程请用 `getUsableProvider`（不依赖请求用户）。
 */
export async function getManageableProvider(id: number): Promise<ProviderRow> {
  const row = requireRow(
    await db.query.tenantIdentityProviders.findFirst({
      where: and(eq(tenantIdentityProviders.id, id), tenantScope(tenantIdentityProviders)),
      with: { tenant: { columns: { name: true, code: true, status: true, expireAt: true } } },
    }),
    '身份源不存在',
  );
  return row;
}

function buildProviderValues(
  data: CreateTenantIdentityProviderInput | UpdateTenantIdentityProviderInput,
  existing?: typeof tenantIdentityProviders.$inferSelect,
) {
  const values: Partial<typeof tenantIdentityProviders.$inferInsert> = {};
  for (const key of [
    'tenantId',
    'name',
    'code',
    'type',
    'status',
    'issuer',
    'authorizationEndpoint',
    'tokenEndpoint',
    'userinfoEndpoint',
    'jwksUri',
    'clientId',
    'scopes',
    'samlSsoUrl',
    'samlEntityId',
    'ldapUrl',
    'ldapStartTls',
    'ldapSkipTlsVerify',
    'ldapBaseDn',
    'ldapBindDn',
    'ldapUserFilter',
    'ldapUserSearchFilter',
    'ldapSyncFilter',
    'ldapGroupBaseDn',
    'ldapGroupFilter',
    'ldapTimeoutMs',
    'attributeMapping',
    'jitEnabled',
    'autoLinkByEmail',
    'defaultRoleIds',
    'remark',
  ] as const) {
    if (key in data) {
      values[key] = data[key] as never;
    }
  }
  if ('clientSecret' in data && data.clientSecret !== SECRET_MASK) {
    values.clientSecret = data.clientSecret || null;
  } else if (!existing && !('clientSecret' in data)) {
    values.clientSecret = null;
  }
  if ('samlCertificate' in data && data.samlCertificate !== SECRET_MASK) {
    values.samlCertificate = data.samlCertificate || null;
  } else if (!existing && !('samlCertificate' in data)) {
    values.samlCertificate = null;
  }
  if ('ldapBindPassword' in data && data.ldapBindPassword !== SECRET_MASK) {
    values.ldapBindPassword = data.ldapBindPassword || null;
  } else if (!existing && !('ldapBindPassword' in data)) {
    values.ldapBindPassword = null;
  }
  if (!existing) {
    const providerType = (values.type ?? data.type ?? 'oidc') as IdentityProviderType;
    values.attributeMapping = normalizeMapping(values.attributeMapping, providerType);
  } else if (values.attributeMapping) {
    const providerType = (values.type ?? existing.type ?? 'oidc') as IdentityProviderType;
    values.attributeMapping = normalizeMapping(values.attributeMapping, providerType);
  }
  if (values.defaultRoleIds) values.defaultRoleIds = Array.from(new Set(values.defaultRoleIds));
  return values;
}

export async function listIdentityProviders(query: QueryOutputOf<typeof identityProviderContract.list>) {
  const { page, pageSize, keyword, tenantId, type, status } = query;
  // 调用者租户作用域先行；query.tenantId 只是平台管理员的筛选项（租户用户传他租户 → 与作用域取交为空集）
  const where = buildWhere(
    tenantScope(tenantIdentityProviders),
    keywordCondition(keyword, [tenantIdentityProviders.name, tenantIdentityProviders.code], 'ilike'),
    tenantId ? eq(tenantIdentityProviders.tenantId, tenantId) : undefined,
    type ? eq(tenantIdentityProviders.type, type) : undefined,
    status ? eq(tenantIdentityProviders.status, status) : undefined,
  );

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(tenantIdentityProviders, where),
    rows: () =>
      db.query.tenantIdentityProviders.findMany({
        where,
        with: { tenant: { columns: { name: true, code: true, status: true, expireAt: true } } },
        orderBy: listOrderBy(query.sortBy ? tenantIdentityProviders[query.sortBy] : undefined, query.sortOrder, [
          desc(tenantIdentityProviders.id),
        ]),
        limit: pageSize,
        offset: pageOffset(page, pageSize),
      }),
    map: mapIdentityProvider,
  });
}

export async function getIdentityProvider(id: number) {
  return mapIdentityProvider(await getManageableProvider(id));
}

export async function createIdentityProvider(data: CreateTenantIdentityProviderInput) {
  const tenantId = resolveManagedTenantId(data.tenantId, PROVIDER_TENANT_SCOPE_MESSAGE);
  await ensureTenantUsable(tenantId);
  await assertDefaultRolesGrantable(data.defaultRoleIds ?? [], tenantId);
  const values = buildProviderValues({ ...data, tenantId });
  try {
    const [created] = await db
      .insert(tenantIdentityProviders)
      .values(values as typeof tenantIdentityProviders.$inferInsert)
      .returning();
    return getIdentityProvider(created.id);
  } catch (err) {
    rethrowPgUniqueViolation(err, '身份源编码已存在');
    throw err;
  }
}

export async function updateIdentityProvider(id: number, data: UpdateTenantIdentityProviderInput) {
  const existing = await getManageableProvider(id);
  // 归属迁移只对平台管理员开放；其他人未传则沿用，传了不一致的值由 resolveManagedTenantId 拒绝
  const tenantId =
    data.tenantId === undefined
      ? existing.tenantId
      : resolveManagedTenantId(data.tenantId, PROVIDER_TENANT_SCOPE_MESSAGE);
  await ensureTenantUsable(tenantId);
  await assertDefaultRolesGrantable(data.defaultRoleIds ?? existing.defaultRoleIds, tenantId);
  if (data.code) {
    const [dup] = await db
      .select({ id: tenantIdentityProviders.id })
      .from(tenantIdentityProviders)
      .where(
        and(
          exactTenantCondition(tenantIdentityProviders.tenantId, tenantId),
          eq(tenantIdentityProviders.code, data.code),
          ne(tenantIdentityProviders.id, id),
        ),
      )
      .limit(1);
    if (dup) throw new HTTPException(400, { message: '身份源编码已存在' });
  }
  const values = buildProviderValues({ ...data, tenantId }, existing);
  const [updated] = await db
    .update(tenantIdentityProviders)
    .set(values)
    .where(and(eq(tenantIdentityProviders.id, id), tenantScope(tenantIdentityProviders)))
    .returning();
  requireRow(updated, '身份源不存在');
  return getIdentityProvider(id);
}

export async function deleteIdentityProvider(id: number) {
  const [row] = await db
    .delete(tenantIdentityProviders)
    .where(and(eq(tenantIdentityProviders.id, id), tenantScope(tenantIdentityProviders)))
    .returning();
  requireRow(row, '身份源不存在');
}

export async function getIdentityProviderBeforeAudit(id: number) {
  const row = await db.query.tenantIdentityProviders.findFirst({
    where: and(eq(tenantIdentityProviders.id, id), tenantScope(tenantIdentityProviders)),
    with: { tenant: { columns: { name: true, code: true, status: true, expireAt: true } } },
  });
  return row ? mapIdentityProvider(row) : null;
}
