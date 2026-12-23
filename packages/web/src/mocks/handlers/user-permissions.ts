import { userContract, mostPermissiveDataScope } from '@zenith/shared/identity';
import { mock } from '@/mocks/utils/contract';
import { requireItem } from '@/mocks/utils/crud';
import { mockUsers } from '@/mocks/data/users';
import { mockRoles } from '@/mocks/data/roles';
import { mockUserGroups } from '@/mocks/data/user-groups';
import { mockMenus } from '@/mocks/data/menus';
import {
  mockUserPageIds as userMenuMap,
  mockUserPermissionCodes as userPermissionMap,
  mockUserDataScopes as userDataScopeMap,
  mockUserDeptScopes as userDeptScopeMap,
} from '@/mocks/data/access';
import { mockUserAccess } from '@/mocks/utils/auth';

const getMostPermissive = mostPermissiveDataScope;

/** 用户所在启用用户组继承的角色/菜单/数据权限 */
function getGroupInheritance(userId: number) {
  const memberGroups = mockUserGroups.filter((g) => g.status === 'enabled' && g.memberIds.includes(userId));
  const groupRoles = memberGroups
    .flatMap((g) => g.roleIds)
    .map((rid) => mockRoles.find((r) => r.id === rid))
    .filter((r): r is NonNullable<typeof r> => !!r);
  const groupMenuIds = [...new Set(groupRoles.flatMap((r) => r.menuIds ?? []))];
  const groupDataScope = getMostPermissive(groupRoles.map((r) => r.dataScope ?? null));
  const groupDeptScopeIds = [
    ...new Set(groupRoles.filter((r) => r.dataScope === 'custom').flatMap((r) => r.deptScopeIds ?? [])),
  ];
  const groups = memberGroups.filter((g) => g.roleIds.length > 0).map((g) => ({ id: g.id, name: g.name }));
  const inheritedRoleGroups = new Map<number, { id: number; name: string; code: string; groupNames: Set<string> }>();
  for (const group of memberGroups) {
    for (const roleId of group.roleIds) {
      const role = mockRoles.find((item) => item.id === roleId && item.status === 'enabled');
      if (!role) continue;
      const existing = inheritedRoleGroups.get(role.id);
      if (existing) existing.groupNames.add(group.name);
      else
        inheritedRoleGroups.set(role.id, {
          id: role.id,
          name: role.name,
          code: role.code,
          groupNames: new Set([group.name]),
        });
    }
  }
  const inheritedRoles = [...inheritedRoleGroups.values()].map((role) => ({
    ...role,
    groupNames: [...role.groupNames],
  }));
  return { groupMenuIds, groupDataScope, groupDeptScopeIds, groups, inheritedRoles };
}

/** 用户直接分配的角色（以 mock 角色表为准，保证菜单 / 数据权限字段最新） */
function getUserRoles(roleIds: number[]) {
  return mockRoles.filter((r) => roleIds.includes(r.id));
}

function permissionCodesOfMenus(menuIds: readonly number[]): string[] {
  return [
    ...new Set(
      menuIds.flatMap((id) => {
        const menu = mockMenus.find((item) => item.id === id);
        return menu?.permission ? [menu.permission] : [];
      }),
    ),
  ];
}

export const userPermissionsHandlers = [
  // 用户菜单权限
  mock(userContract.menus, ({ params, ok }) => {
    const userId = params.id;
    const user = requireItem(mockUsers, userId, '用户不存在', { status: 404 });

    const directMenuIds = userMenuMap[userId] ?? [];
    const roleMenuIdSet = new Set<number>();
    for (const role of getUserRoles(user.roles.map((r) => r.id))) {
      for (const id of role.menuIds ?? []) roleMenuIdSet.add(id);
    }
    return ok({
      directMenuIds,
      roleMenuIds: [...roleMenuIdSet],
      directPermissionCodes: userPermissionMap[userId] ?? [],
      rolePermissionCodes: permissionCodesOfMenus([...roleMenuIdSet]),
    });
  }),

  mock(userContract.assignMenus, ({ params, body, ok }) => {
    userMenuMap[params.id] = body.menuIds;
    userPermissionMap[params.id] = body.permissionCodes;
    return ok(null, '保存成功');
  }),

  mock(userContract.dataPermission, ({ params, ok }) => {
    const userId = params.id;
    const user = requireItem(mockUsers, userId, '用户不存在', { status: 404 });

    const userRoles = getUserRoles(user.roles.map((r) => r.id));
    const roleDataScope = getMostPermissive(userRoles.map((r) => r.dataScope ?? null));
    const roleDeptScopeIds = [
      ...new Set(userRoles.filter((r) => r.dataScope === 'custom').flatMap((r) => r.deptScopeIds ?? [])),
    ];
    const { groupDataScope, groupDeptScopeIds, groups } = getGroupInheritance(userId);

    return ok({
      userDataScope: userDataScopeMap[userId] ?? null,
      deptScopeIds: userDeptScopeMap[userId] ?? [],
      roleDataScope,
      roleDeptScopeIds,
      groupDataScope,
      groupDeptScopeIds,
      groups,
    });
  }),

  mock(userContract.updateDataPermission, ({ params, body, ok }) => {
    userDataScopeMap[params.id] = body.dataScope;
    userDeptScopeMap[params.id] = body.dataScope === 'custom' ? body.deptScopeIds : [];
    return ok(null, '保存成功');
  }),

  mock(userContract.effectivePermissions, ({ params, ok }) => {
    const userId = params.id;
    const user = requireItem(mockUsers, userId, '用户不存在', { status: 404 });

    const userRoles = getUserRoles(user.roles.map((r) => r.id));
    const { groupMenuIds, groupDataScope, groupDeptScopeIds, groups, inheritedRoles } = getGroupInheritance(userId);

    const directMenuIds = userMenuMap[userId] ?? [];
    const roleMenuIds = [...new Set(userRoles.flatMap((r) => r.menuIds ?? []))];
    const { menuIds: effectiveMenuIds, permissions } = mockUserAccess(user);
    const menuSources = new Map<number, Set<string>>();
    const addMenuSource = (menuId: number, source: string) => {
      const sources = menuSources.get(menuId) ?? new Set<string>();
      sources.add(source);
      menuSources.set(menuId, sources);
    };
    for (const menuId of directMenuIds) addMenuSource(menuId, '用户直接授权');
    for (const role of userRoles) {
      for (const menuId of role.menuIds ?? []) addMenuSource(menuId, `角色：${role.name}`);
    }
    for (const group of mockUserGroups.filter((item) => item.status === 'enabled' && item.memberIds.includes(userId))) {
      for (const roleId of group.roleIds) {
        const role = mockRoles.find((item) => item.id === roleId && item.status === 'enabled');
        if (!role) continue;
        for (const menuId of role.menuIds ?? []) {
          addMenuSource(menuId, `角色：${role.name}（用户组：${group.name}）`);
        }
      }
    }
    const menuSourcesResult = Object.fromEntries(
      [...menuSources.entries()].map(([menuId, sources]) => [String(menuId), [...sources]]),
    );
    const permissionSources: Record<string, string[]> = {};
    for (const [id, sources] of menuSources) {
      const code = mockMenus.find((menu) => menu.id === id)?.permission;
      if (code) permissionSources[code] = [...new Set([...(permissionSources[code] ?? []), ...sources])];
    }
    for (const code of userPermissionMap[userId] ?? []) {
      permissionSources[code] = [...new Set([...(permissionSources[code] ?? []), '用户直接授权'])];
    }
    for (const role of userRoles.filter((role) => role.status === 'enabled')) {
      for (const code of role.permissionCodes ?? []) {
        permissionSources[code] = [...new Set([...(permissionSources[code] ?? []), `角色：${role.name}`])];
      }
    }

    const userDataScope = userDataScopeMap[userId] ?? null;
    const roleDataScope = getMostPermissive(userRoles.map((r) => r.dataScope ?? null));
    const effectiveDataScope = getMostPermissive([userDataScope, roleDataScope, groupDataScope]) ?? 'self';

    const userDeptScopeIds = userDeptScopeMap[userId] ?? [];
    const roleDeptScopeIds = [
      ...new Set(userRoles.filter((r) => r.dataScope === 'custom').flatMap((r) => r.deptScopeIds ?? [])),
    ];
    const effectiveDeptScopeIds =
      effectiveDataScope === 'custom'
        ? [
            ...new Set([
              ...(userDataScope === 'custom' ? userDeptScopeIds : []),
              ...roleDeptScopeIds,
              ...groupDeptScopeIds,
            ]),
          ]
        : [];

    return ok({
      directMenuIds,
      roleMenuIds,
      groupMenuIds,
      effectiveMenuIds,
      directPermissionCodes: userPermissionMap[userId] ?? [],
      rolePermissionCodes: permissionCodesOfMenus(roleMenuIds),
      groupPermissionCodes: permissionCodesOfMenus(groupMenuIds),
      permissionCodes: permissions,
      permissionSources,
      temporaryMenuIds: [],
      temporaryScopes: [],
      userDataScope,
      roleDataScope,
      groupDataScope,
      effectiveDataScope,
      userDeptScopeIds,
      roleDeptScopeIds,
      groupDeptScopeIds,
      effectiveDeptScopeIds,
      groups,
      inheritedRoles,
      menuSources: menuSourcesResult,
    });
  }),
];
