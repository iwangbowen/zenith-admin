import { relations } from 'drizzle-orm';
import {
  departments,
  menus,
  positions,
  roleDeptScopes,
  roleMenus,
  roles,
  tenantPackageFeatures,
  tenantPackages,
  tenants,
  userDeptScopes,
  userGroupMembers,
  userGroupRoles,
  userGroups,
  userMenus,
  userPositions,
  userRoles,
  users,
} from '../core';
import { managedFiles } from '../files';
import { exportJobDownloads, exportJobs } from '../tasks';
import { identityRoleVersions, identityUserPermissions, identityAccessGrants } from '../identity-access';
import {
  loginRiskEvents,
  passwordResetTokens,
  userApiTokens,
  userMfaFactors,
  userOauthAccounts,
  userTrustedDevices,
} from '../auth';
import { tenantIdentityProviders, userIdentityAccounts } from '../identity-providers';
import { dicts } from '../dicts';
import { analyticsExperiments } from '../analytics';
import { announcements } from '../announcements';
import { workflowDefinitions, workflowInstances } from '../workflow';
import { oauth2Clients, oauth2TokenFamilies } from '../open-platform';

export const tenantsRelations = relations(tenants, ({ one, many }) => ({
  package: one(tenantPackages, { fields: [tenants.packageId], references: [tenantPackages.id] }),
  departments: many(departments),
  positions: many(positions),
  users: many(users),
  roles: many(roles),
  dicts: many(dicts),
  userGroups: many(userGroups),
  managedFiles: many(managedFiles),
  exportJobs: many(exportJobs),
  exportJobDownloads: many(exportJobDownloads),
  announcements: many(announcements),
  loginRiskEvents: many(loginRiskEvents),
  identityProviders: many(tenantIdentityProviders),
  workflowDefinitions: many(workflowDefinitions),
  workflowInstances: many(workflowInstances),
  analyticsExperiments: many(analyticsExperiments),
}));

export const tenantPackagesRelations = relations(tenantPackages, ({ many }) => ({
  packageFeatures: many(tenantPackageFeatures),
  tenants: many(tenants),
}));

export const tenantPackageFeaturesRelations = relations(tenantPackageFeatures, ({ one }) => ({
  package: one(tenantPackages, { fields: [tenantPackageFeatures.packageId], references: [tenantPackages.id] }),
}));

export const departmentsRelations = relations(departments, ({ one, many }) => ({
  tenant: one(tenants, { fields: [departments.tenantId], references: [tenants.id] }),
  users: many(users),
  leader: one(users, { fields: [departments.leaderId], references: [users.id], relationName: 'departmentLeader' }),
  userGroups: many(userGroups),
}));

export const positionsRelations = relations(positions, ({ one, many }) => ({
  tenant: one(tenants, { fields: [positions.tenantId], references: [tenants.id] }),
  userPositions: many(userPositions),
}));

export const userGroupsRelations = relations(userGroups, ({ one, many }) => ({
  tenant: one(tenants, { fields: [userGroups.tenantId], references: [tenants.id] }),
  owner: one(users, { fields: [userGroups.ownerId], references: [users.id], relationName: 'userGroupOwner' }),
  members: many(userGroupMembers),
  groupRoles: many(userGroupRoles),
}));

export const userGroupMembersRelations = relations(userGroupMembers, ({ one }) => ({
  group: one(userGroups, { fields: [userGroupMembers.groupId], references: [userGroups.id] }),
  user: one(users, { fields: [userGroupMembers.userId], references: [users.id] }),
}));

export const userGroupRolesRelations = relations(userGroupRoles, ({ one }) => ({
  group: one(userGroups, { fields: [userGroupRoles.groupId], references: [userGroups.id] }),
  role: one(roles, { fields: [userGroupRoles.roleId], references: [roles.id] }),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  department: one(departments, { fields: [users.departmentId], references: [departments.id] }),
  tenant: one(tenants, { fields: [users.tenantId], references: [tenants.id] }),
  userRoles: many(userRoles),
  userPositions: many(userPositions),
  userGroupMembers: many(userGroupMembers),
  ownedUserGroups: many(userGroups, { relationName: 'userGroupOwner' }),
  oauthAccounts: many(userOauthAccounts),
  apiTokens: many(userApiTokens),
  ownedOauth2Clients: many(oauth2Clients, { relationName: 'oauth2ClientOwner' }),
  reviewedOauth2Clients: many(oauth2Clients, { relationName: 'oauth2ClientReviewer' }),
  oauth2TokenFamilies: many(oauth2TokenFamilies),
  passwordResetTokens: many(passwordResetTokens),
  leadingDepartments: many(departments, { relationName: 'departmentLeader' }),
  userMenus: many(userMenus),
  directPermissions: many(identityUserPermissions),
  userDeptScopes: many(userDeptScopes),
  exportJobs: many(exportJobs),
  exportJobDownloads: many(exportJobDownloads),
  mfaFactors: many(userMfaFactors),
  trustedDevices: many(userTrustedDevices),
  loginRiskEvents: many(loginRiskEvents),
  identityAccounts: many(userIdentityAccounts),
  accessGrants: many(identityAccessGrants, { relationName: 'accessGrantUser' }),
}));

export const rolesRelations = relations(roles, ({ one, many }) => ({
  tenant: one(tenants, { fields: [roles.tenantId], references: [tenants.id] }),
  roleMenus: many(roleMenus),
  userRoles: many(userRoles),
  deptScopes: many(roleDeptScopes),
  userGroupRoles: many(userGroupRoles),
  permissionVersions: many(identityRoleVersions),
}));

export const menusRelations = relations(menus, ({ many }) => ({
  roleMenus: many(roleMenus),
  userMenus: many(userMenus),
}));

export const userRolesRelations = relations(userRoles, ({ one }) => ({
  user: one(users, { fields: [userRoles.userId], references: [users.id] }),
  role: one(roles, { fields: [userRoles.roleId], references: [roles.id] }),
}));

export const userPositionsRelations = relations(userPositions, ({ one }) => ({
  user: one(users, { fields: [userPositions.userId], references: [users.id] }),
  position: one(positions, { fields: [userPositions.positionId], references: [positions.id] }),
}));

export const roleMenusRelations = relations(roleMenus, ({ one }) => ({
  role: one(roles, { fields: [roleMenus.roleId], references: [roles.id] }),
  menu: one(menus, { fields: [roleMenus.menuId], references: [menus.id] }),
}));

export const roleDeptScopesRelations = relations(roleDeptScopes, ({ one }) => ({
  role: one(roles, { fields: [roleDeptScopes.roleId], references: [roles.id] }),
  department: one(departments, { fields: [roleDeptScopes.deptId], references: [departments.id] }),
}));

export const userMenusRelations = relations(userMenus, ({ one }) => ({
  user: one(users, { fields: [userMenus.userId], references: [users.id] }),
  menu: one(menus, { fields: [userMenus.menuId], references: [menus.id] }),
}));

export const userDeptScopesRelations = relations(userDeptScopes, ({ one }) => ({
  user: one(users, { fields: [userDeptScopes.userId], references: [users.id] }),
  department: one(departments, { fields: [userDeptScopes.deptId], references: [departments.id] }),
}));
