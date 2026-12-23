/**
 * OIDC / SAML 共享用户 claims 解析：按 scope 输出最小必要信息。
 */
import { and, eq } from 'drizzle-orm';
import type { OAuth2UserInfo } from '@zenith/shared/open-platform';
import { db } from '../../db';
import { roles, tenants, userGroupMembers, userGroups, userRoles, users } from '../../db/schema';
import { exactTenantCondition } from '../../lib/tenant';

const RESERVED_ROLE_CODE = 'super_admin';

interface OidcClaimUser {
  id: number;
  username: string;
  nickname: string;
  email: string | null;
  avatar: string | null;
  tenantId: number | null;
}

export async function buildOidcClaims(user: OidcClaimUser, scopes: string[]): Promise<OAuth2UserInfo> {
  const scopeSet = new Set(scopes);
  const displayName = user.nickname || user.username;
  const claims: OAuth2UserInfo = { sub: String(user.id) };

  if (scopeSet.has('profile')) {
    claims.name = displayName;
    claims.nickname = user.nickname;
    claims.preferred_username = user.username;
    if (user.avatar) claims.picture = user.avatar;
  }

  if (scopeSet.has('email') && user.email) {
    claims.email = user.email;
  }

  if (scopeSet.has('roles')) {
    const roleRows = await db
      .select({ code: roles.code })
      .from(userRoles)
      .innerJoin(roles, eq(userRoles.roleId, roles.id))
      .where(
        and(
          eq(userRoles.userId, user.id),
          eq(roles.status, 'enabled'),
          exactTenantCondition(roles.tenantId, user.tenantId ?? null),
        ),
      );
    claims.roles = [...new Set(roleRows.map((row) => row.code).filter((code) => code !== RESERVED_ROLE_CODE))];
  }

  if (scopeSet.has('groups')) {
    const groupRows = await db
      .select({ code: userGroups.code })
      .from(userGroupMembers)
      .innerJoin(userGroups, eq(userGroupMembers.groupId, userGroups.id))
      .where(
        and(
          eq(userGroupMembers.userId, user.id),
          eq(userGroups.status, 'enabled'),
          exactTenantCondition(userGroups.tenantId, user.tenantId ?? null),
        ),
      );
    claims.groups = [...new Set(groupRows.map((row) => row.code))];
  }

  if (scopeSet.has('tenant')) {
    if (user.tenantId) {
      const [tenant] = await db
        .select({ id: tenants.id, code: tenants.code, name: tenants.name })
        .from(tenants)
        .where(eq(tenants.id, user.tenantId))
        .limit(1);
      claims.tenant = tenant ?? null;
    } else {
      claims.tenant = null;
    }
  }

  return claims;
}

/** 按 userId 加载并解析 claims；不存在返回 null */
export async function resolveOidcClaimsByUserId(userId: number, scopes: string[]): Promise<OAuth2UserInfo | null> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) return null;
  return buildOidcClaims(user, scopes);
}
