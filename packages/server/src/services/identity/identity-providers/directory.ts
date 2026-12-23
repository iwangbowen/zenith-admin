/** LDAP/AD 目录客户端、搜索与批量同步（原 identity-providers.service.ts）。 */
import { db } from '../../../db';
import { identityProviderSyncLogs, tenantIdentityProviders } from '../../../db/schema';
import { getManageableUsableProvider } from './discovery';
import { getErrorMessage, normalizeExternalProfile, syncUserForProvider } from './enterprise';
import {
  normalizeMapping,
  readMappedString,
  DEFAULT_LDAP_USER_FILTER,
  DEFAULT_LDAP_USER_SEARCH_FILTER,
  DEFAULT_LDAP_SYNC_FILTER,
} from './shared';
import type {
  IdentityProviderConnectionTestResult,
  IdentityProviderSyncResult,
  IdentityProviderType,
  LdapDirectoryUser,
} from '@zenith/shared/identity';
import { eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { Client, Entry } from 'ldapts';

export function isDirectoryProviderType(type: IdentityProviderType): type is 'ldap' | 'ad' {
  return type === 'ldap' || type === 'ad';
}

export function ensureDirectoryProvider(provider: typeof tenantIdentityProviders.$inferSelect) {
  if (!isDirectoryProviderType(provider.type)) throw new HTTPException(400, { message: '该身份源不是 LDAP/AD 类型' });
  if (!provider.ldapUrl?.trim()) throw new HTTPException(400, { message: 'LDAP URL 未配置' });
  if (!provider.ldapBaseDn?.trim()) throw new HTTPException(400, { message: 'LDAP Base DN 未配置' });
}

export function isLdapsUrl(url: string): boolean {
  try {
    return new URL(url.trim()).protocol === 'ldaps:';
  } catch {
    return false;
  }
}

async function createDirectoryClient(provider: typeof tenantIdentityProviders.$inferSelect): Promise<Client> {
  ensureDirectoryProvider(provider);
  const url = provider.ldapUrl!.trim();
  // ldapts 9 只要 tlsOptions 含任何非 undefined 值就会对 ldap:// 也直接做隐式 TLS；
  // 因此仅 ldaps:// 传 tlsOptions，ldap:// 明文连接，StartTLS 由 startTLS() 显式升级。
  const ldapts = await import('ldapts');
  return new ldapts.Client({
    url,
    timeout: provider.ldapTimeoutMs,
    connectTimeout: provider.ldapTimeoutMs,
    ...(isLdapsUrl(url) ? { tlsOptions: { rejectUnauthorized: !provider.ldapSkipTlsVerify } } : {}),
  });
}

export async function prepareDirectoryClient(provider: typeof tenantIdentityProviders.$inferSelect): Promise<Client> {
  const client = await createDirectoryClient(provider);
  if (provider.ldapStartTls && !isLdapsUrl(provider.ldapUrl ?? '')) {
    await client.startTLS({ rejectUnauthorized: !provider.ldapSkipTlsVerify });
  }
  return client;
}

async function bindDirectoryServiceAccount(client: Client, provider: typeof tenantIdentityProviders.$inferSelect) {
  if (provider.ldapBindDn?.trim()) {
    await client.bind(provider.ldapBindDn.trim(), provider.ldapBindPassword ?? '');
  }
}

async function withDirectoryClient<T>(
  provider: typeof tenantIdentityProviders.$inferSelect,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = await prepareDirectoryClient(provider);
  try {
    await bindDirectoryServiceAccount(client, provider);
    return await fn(client);
  } finally {
    await client.unbind().catch(() => undefined);
  }
}

function escapeLdapFilterValue(value: string): string {
  return value.replace(/[\0()*\\]/g, (char) => {
    switch (char) {
      case '\0':
        return '\\00';
      case '(':
        return '\\28';
      case ')':
        return '\\29';
      case '*':
        return '\\2a';
      case '\\':
        return '\\5c';
      default:
        return char;
    }
  });
}

function renderLdapFilter(template: string, variables: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => escapeLdapFilterValue(variables[key] ?? ''));
}

function normalizeEntryValue(attribute: string, value: Entry[string]): string | string[] | undefined {
  const normalizeOne = (item: Buffer | string): string => {
    if (Buffer.isBuffer(item))
      return item.toString(attribute.toLowerCase() === 'objectguid' ? 'base64' : 'utf8').trim();
    return item.trim();
  };
  if (Buffer.isBuffer(value) || typeof value === 'string') {
    const normalized = normalizeOne(value);
    return normalized || undefined;
  }
  if (Array.isArray(value)) {
    const values = value.map((item) => normalizeOne(item)).filter(Boolean);
    if (values.length === 0) return undefined;
    return values.length === 1 ? values[0] : values;
  }
  return undefined;
}

function entryToRecord(entry: Entry): Record<string, unknown> {
  const record: Record<string, unknown> = { dn: entry.dn };
  for (const [key, value] of Object.entries(entry)) {
    if (key === 'dn') continue;
    const normalized = normalizeEntryValue(key, value);
    if (normalized !== undefined) record[key] = normalized;
  }
  return record;
}

function directorySearchAttributes(provider: typeof tenantIdentityProviders.$inferSelect): string[] {
  const mapping = normalizeMapping(provider.attributeMapping, provider.type);
  return Array.from(
    new Set(
      [
        ...Object.values(mapping),
        'cn',
        'displayName',
        'mail',
        'uid',
        'sAMAccountName',
        'telephoneNumber',
        'department',
        'ou',
        'entryUUID',
        'objectGUID',
      ].filter(Boolean),
    ),
  );
}

export function mapDirectoryProfile(
  provider: typeof tenantIdentityProviders.$inferSelect,
  entry: Entry,
): { profile: Record<string, unknown>; user: LdapDirectoryUser } {
  const profile = entryToRecord(entry);
  const external = normalizeExternalProfile(provider, profile);
  const mapping = normalizeMapping(provider.attributeMapping, provider.type);
  const user: LdapDirectoryUser = {
    dn: entry.dn,
    subject: external.subject,
    email: external.email ?? null,
    username: external.username,
    nickname: external.nickname,
    phone: readMappedString(profile, mapping.phone) ?? null,
    department: readMappedString(profile, mapping.department) ?? null,
  };
  return { profile, user };
}

export async function searchDirectoryEntries(
  provider: typeof tenantIdentityProviders.$inferSelect,
  options: { keyword?: string; username?: string; limit: number; mode: 'login' | 'search' | 'sync' },
): Promise<Entry[]> {
  ensureDirectoryProvider(provider);
  const template =
    options.mode === 'login'
      ? provider.ldapUserFilter || DEFAULT_LDAP_USER_FILTER
      : options.mode === 'sync'
        ? provider.ldapSyncFilter || DEFAULT_LDAP_SYNC_FILTER
        : provider.ldapUserSearchFilter || DEFAULT_LDAP_USER_SEARCH_FILTER;
  const filter = renderLdapFilter(template, {
    username: options.username ?? '',
    keyword: options.keyword ?? '',
  });
  return withDirectoryClient(provider, async (client) => {
    const { searchEntries } = await client.search(provider.ldapBaseDn!.trim(), {
      scope: 'sub',
      filter,
      attributes: directorySearchAttributes(provider),
      sizeLimit: options.limit,
      timeLimit: Math.ceil(provider.ldapTimeoutMs / 1000),
    });
    return searchEntries;
  });
}

export async function testIdentityProviderConnection(id: number): Promise<IdentityProviderConnectionTestResult> {
  const provider = await getManageableUsableProvider(id);
  ensureDirectoryProvider(provider);
  try {
    const entries = await searchDirectoryEntries(provider, { mode: 'sync', limit: 3 });
    return {
      ok: true,
      message: '连接成功',
      sampleUsers: entries.map((entry) => mapDirectoryProfile(provider, entry).user),
    };
  } catch (err) {
    return {
      ok: false,
      message: `连接失败：${getErrorMessage(err, '未知错误')}`,
      sampleUsers: [],
    };
  }
}

export async function searchIdentityProviderUsers(
  id: number,
  query: { keyword?: string; limit?: number },
): Promise<LdapDirectoryUser[]> {
  const provider = await getManageableUsableProvider(id);
  ensureDirectoryProvider(provider);
  const entries = await searchDirectoryEntries(provider, {
    mode: query.keyword ? 'search' : 'sync',
    keyword: query.keyword,
    limit: query.limit ?? 20,
  });
  return entries.map((entry) => mapDirectoryProfile(provider, entry).user);
}

export async function syncIdentityProviderUsers(
  id: number,
  input: { limit?: number },
): Promise<IdentityProviderSyncResult> {
  const provider = await getManageableUsableProvider(id);
  ensureDirectoryProvider(provider);
  const startedAt = new Date();
  const [log] = await db
    .insert(identityProviderSyncLogs)
    .values({
      providerId: provider.id,
      status: 'failed',
      triggerType: 'manual',
      startedAt,
      message: '同步中',
    })
    .returning();
  const stats = {
    total: 0,
    created: 0,
    linked: 0,
    updated: 0,
    skipped: 0,
    failed: 0,
  };
  const failures: Array<Record<string, unknown>> = [];
  try {
    const entries = await searchDirectoryEntries(provider, {
      mode: 'sync',
      limit: input.limit ?? 500,
    });
    stats.total = entries.length;
    for (const entry of entries) {
      try {
        const { profile, user } = mapDirectoryProfile(provider, entry);
        const action = await syncUserForProvider(provider, profile);
        stats[action] += 1;
        if (action === 'skipped' && failures.length < 50) {
          failures.push({ dn: user.dn, username: user.username, reason: '未匹配本地账号，且未启用 JIT 或缺少邮箱' });
        }
      } catch (err) {
        stats.failed += 1;
        if (failures.length < 50) failures.push({ dn: entry.dn, reason: getErrorMessage(err, '同步失败') });
      }
    }
    const status: IdentityProviderSyncResult['status'] = stats.failed > 0 ? 'partial' : 'success';
    const message = `同步完成：创建 ${stats.created}，绑定 ${stats.linked}，更新 ${stats.updated}，跳过 ${stats.skipped}，失败 ${stats.failed}`;
    await db
      .update(identityProviderSyncLogs)
      .set({
        ...stats,
        status,
        message,
        details: failures,
        completedAt: new Date(),
      })
      .where(eq(identityProviderSyncLogs.id, log.id));
    return { logId: log.id, status, ...stats, message };
  } catch (err) {
    const message = `同步失败：${getErrorMessage(err, '未知错误')}`;
    await db
      .update(identityProviderSyncLogs)
      .set({
        ...stats,
        status: 'failed',
        message,
        errorMessage: getErrorMessage(err, '未知错误'),
        details: failures,
        completedAt: new Date(),
      })
      .where(eq(identityProviderSyncLogs.id, log.id));
    return { logId: log.id, status: 'failed', ...stats, message };
  }
}
