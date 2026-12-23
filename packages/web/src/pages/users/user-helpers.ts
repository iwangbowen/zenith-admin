import type { Department, Position, Role, User } from '@zenith/shared/identity';

/** 用户管理纯助手与空集合（原 UsersPage.tsx 内嵌）。 */
export const EMPTY_USERS: User[] = [];
export const EMPTY_ROLES: Role[] = [];
export const EMPTY_DEPARTMENTS: Department[] = [];
export const EMPTY_POSITIONS: Position[] = [];
export function isAdminUser(user: Pick<User, 'username'>) {
  return user.username.trim().toLowerCase() === 'admin';
}

export function protectedSuperRoleId(user: User | null) {
  return user && isAdminUser(user) && user.tenantId == null
    ? user.roles.find((role) => role.code === 'super_admin')?.id
    : undefined;
}

/** 平台超管：角色含 super_admin 且归属平台（与服务端 isSuperAdmin 同口径），永不可被模拟 */
export function isPlatformSuperUser(user: Pick<User, 'roles' | 'tenantId'>) {
  return (user.tenantId ?? null) === null && user.roles.some((r) => r.code === 'super_admin');
}
