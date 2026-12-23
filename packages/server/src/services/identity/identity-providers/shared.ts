/** 身份源共享常量/映射/类型（原 identity-providers.service.ts 内嵌）。 */
import { config } from '../../../config';
import { tenantIdentityProviders } from '../../../db/schema';
import { SECRET_PLACEHOLDER } from '@zenith/shared/core';
import type { IdentityProviderAttributeMapping, IdentityProviderType } from '@zenith/shared/identity';

/** 凭据字段的展示 / 「未修改」哨兵：`@zenith/shared/core` 的统一占位 */
export const SECRET_MASK = SECRET_PLACEHOLDER;
export const OIDC_STATE_TTL = 5 * 60;
export const OIDC_STATE_PREFIX = `${config.redis.keyPrefix}idp-oidc-state:`;
export const SAML_STATE_TTL = 5 * 60;
export const SAML_STATE_PREFIX = `${config.redis.keyPrefix}idp-saml-state:`;
export const SAML_REQUEST_PREFIX = `${config.redis.keyPrefix}idp-saml-request:`;
export const SAML_LOGIN_TICKET_TTL = 60;
export const SAML_LOGIN_TICKET_PREFIX = `${config.redis.keyPrefix}idp-saml-login-ticket:`;
export const DEFAULT_LDAP_USER_FILTER =
  '(&(objectClass=person)(|(uid={{username}})(sAMAccountName={{username}})(mail={{username}})))';
export const DEFAULT_LDAP_USER_SEARCH_FILTER =
  '(&(objectClass=person)(|(cn=*{{keyword}}*)(displayName=*{{keyword}}*)(uid=*{{keyword}}*)(sAMAccountName=*{{keyword}}*)(mail=*{{keyword}}*)))';
export const DEFAULT_LDAP_SYNC_FILTER = '(&(objectClass=person)(|(uid=*)(sAMAccountName=*)(mail=*)))';

export const DEFAULT_MAPPING: Required<IdentityProviderAttributeMapping> = {
  subject: 'sub',
  email: 'email',
  username: 'preferred_username',
  nickname: 'name',
  phone: 'phone_number',
  department: 'department',
};

export const SAML_DEFAULT_MAPPING: Required<IdentityProviderAttributeMapping> = {
  subject: 'NameID',
  email: 'email',
  username: 'username',
  nickname: 'displayName',
  phone: 'phone',
  department: 'department',
};

export const LDAP_DEFAULT_MAPPING: Required<IdentityProviderAttributeMapping> = {
  subject: 'entryUUID',
  email: 'mail',
  username: 'uid',
  nickname: 'cn',
  phone: 'telephoneNumber',
  department: 'ou',
};

export const AD_DEFAULT_MAPPING: Required<IdentityProviderAttributeMapping> = {
  subject: 'objectGUID',
  email: 'mail',
  username: 'sAMAccountName',
  nickname: 'displayName',
  phone: 'telephoneNumber',
  department: 'department',
};

export type ProviderRow = typeof tenantIdentityProviders.$inferSelect & {
  tenant?: { name: string; code: string; status: 'enabled' | 'disabled'; expireAt: Date | null } | null;
};

export function maskSecret(value: string | null | undefined): string {
  return value ? SECRET_MASK : '';
}

export function normalizeMapping(
  mapping?: IdentityProviderAttributeMapping | null,
  providerType: IdentityProviderType = 'oidc',
): Required<IdentityProviderAttributeMapping> {
  const base =
    providerType === 'saml'
      ? SAML_DEFAULT_MAPPING
      : providerType === 'ldap'
        ? LDAP_DEFAULT_MAPPING
        : providerType === 'ad'
          ? AD_DEFAULT_MAPPING
          : DEFAULT_MAPPING;
  return { ...base, ...(mapping ?? {}) };
}

export function readMappedString(profile: Record<string, unknown>, key: string): string | null {
  if (!key) return null;
  const value = profile[key];
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string' && item.trim()) return item.trim();
      if (typeof item === 'number') return String(item);
    }
  }
  return null;
}
