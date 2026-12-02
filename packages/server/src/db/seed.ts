import { pinWorkflowNumbering } from '../services/workflow/workflow-numbering.service';
import type { WorkflowFlowData } from '@zenith/shared/workflow';
import { SEED_ACCESS_REQUEST_PRINT_TEMPLATE } from '@zenith/shared/seed';
import { workflowDefinitionVersions } from './schema/workflow';
import { captureCmsModelVersion } from '../services/cms/cms-design-versions.service';
import { initializeCmsContentWorkingCopy, freezeCmsContentRevision, approveCmsRevision } from '../services/cms/cms-content-revisions.service';
import { cmsContentWorkingCopies } from './schema/cms-revisions';
import { memberPointBatches } from './schema/member';
import { db } from './index';
import { wikiSpaces, wikiSpaceMembers, wikiTags, wikiTemplates, wikiDocs, wikiDocVersions, wikiDocTags, wikiComments, wikiSearchLogs, users, menus, roles, roleMenus, userRoles, dicts, dictItems, fileStorageConfigs, departments, positions, userPositions, cronJobs, rateLimitRules, regions, tenants, tenantPackages, tenantPackageFeatures, emailTemplates, smsConfigs, smsTemplates, inAppTemplates, tags, dataMaskPolicies, monitorAlertRules, clientApps, memberLevels, memberTags, members, memberPointAccounts, memberPointTransactions, memberWallets, coupons, memberCoupons, checkinRules, checkinSettings, checkinMilestones, workflowCategories, workflowForms, workflowDataSources, workflowConnectors, workflowTemplates, workflowDefinitions, aiPromptTemplates, identityPermissionPolicies, paymentMethodConfigs, paymentDeductPlans, mpAccounts, mpTags, mpFans, mpMessages, mpAutoReplies, mpMenus, mpMaterials, mpDrafts, mpMessageTemplates, mpBroadcasts, mpQrcodes, mpKfAccounts, mpKfSessions, mpKfSessionEvents, mpKfRoutingConfigs, mpConditionalMenus, channels, channelQuickReplies, reportDatasources, reportDatasets, reportDashboards, apiScopes, ratePlans, reportPrintTemplates, ruleDecisionTables, ruleDecisionFlows, ruleLists, ruleListItems, ruleScorecards, reportFolders, reportEnvironments, reportMetrics, reportDqRules, reportQueryQuotas, reportSlaRules, reportAssetTemplates, reportFillTemplates, analyticsEventMeta, analyticsSites, asyncTaskItems, asyncTasks, cmsSites, cmsSiteInheritances, cmsModels, cmsModelFields, cmsChannels, cmsDistributionRules, cmsContents, cmsTags, cmsContentTags, cmsContentChannels, cmsContentRelations, cmsContentVersions, cmsFriendLinkGroups, cmsFriendLinks, cmsAdSlots, cmsAds, cmsAdEvents, cmsForms, cmsSensitiveWords, cmsErrorProneWords, cmsLinkWords, cmsComments, cmsSiteUsers, cmsChannelUsers, cmsInteractions, cmsInteractionQuestions, cmsInteractionResponses, cmsInteractionAnswers, cmsMemberSubscriptions, cmsResources, cmsResourceFolders, cmsResourceRefs, cmsSearchWords, cmsHotwordGroups, cmsHotwords, cmsCollectRules, cmsCollectItems, cmsWidgets, cmsWidgetRefs, cmsWidgetSourceRefs, cmsPages, cmsPageBlockAcls, cmsPublishArtifacts } from './schema';
import { hashPassword } from '../lib/password';
import { and, eq, isNull, inArray, like, sql } from 'drizzle-orm';
import { createRequire } from 'node:module';
import logger from '../lib/logger';
import { runAsUser } from '../lib/audit-context';
import { SEED_MENUS, SEED_ROLES, SEED_DEPARTMENTS, SEED_POSITIONS, SEED_DICTS, SEED_DICT_ITEMS, SEED_CRON_JOBS, SEED_RATE_LIMIT_RULES, SEED_TAGS, SEED_DATA_MASK_POLICIES, SEED_MONITOR_ALERT_RULES, SEED_CLIENT_APPS, SEED_MEMBER_LEVELS, SEED_MEMBER_TAGS, SEED_COUPONS, SEED_EMAIL_TEMPLATES, SEED_SMS_TEMPLATES, SEED_INAPP_TEMPLATES, SEED_TENANTS, SEED_TENANT_PACKAGES, SEED_WORKFLOW_CATEGORIES, SEED_WORKFLOW_FORMS, SEED_WORKFLOW_DATA_SOURCES, SEED_WORKFLOW_CONNECTORS, SEED_WORKFLOW_TEMPLATES, SEED_WORKFLOW_DEFINITIONS, SEED_AI_PROMPT_TEMPLATES, SEED_PAYMENT_METHOD_CONFIGS, SEED_CHECKIN_MILESTONES, SEED_MP_ACCOUNTS, SEED_MP_TAGS, SEED_MP_FANS, SEED_MP_MESSAGES, SEED_MP_AUTO_REPLIES, SEED_MP_MENUS, SEED_MP_MATERIALS, SEED_MP_DRAFTS, SEED_MP_MESSAGE_TEMPLATES, SEED_MP_BROADCASTS, SEED_MP_QRCODES, SEED_MP_KF_ACCOUNTS, SEED_MP_KF_ROUTING_CONFIGS, SEED_MP_KF_SESSIONS, SEED_MP_KF_SESSION_EVENTS, SEED_MP_CONDITIONAL_MENUS, SEED_CHANNELS, SEED_CHANNEL_QUICK_REPLIES, SEED_REPORT_DATASOURCES, SEED_REPORT_DATASETS, SEED_REPORT_DASHBOARDS, SEED_API_SCOPES, SEED_RATE_PLANS, SEED_REPORT_PRINT_TEMPLATES, SEED_DECISION_TABLES, SEED_DECISION_FLOWS, SEED_RULE_LISTS, SEED_RULE_LIST_ITEMS, SEED_RULE_SCORECARDS, SEED_REPORT_FOLDERS, SEED_REPORT_ENVIRONMENTS, SEED_REPORT_METRICS, SEED_REPORT_DQ_RULES, SEED_REPORT_QUERY_QUOTAS, SEED_REPORT_SLA_RULES, SEED_REPORT_ASSET_TEMPLATES, SEED_REPORT_FILL_TEMPLATES, SEED_ANALYTICS_EVENT_META, SEED_ANALYTICS_SITES } from '@zenith/shared/seed';
import type { PaymentChannel, PaymentMethod } from '@zenith/shared/payment';
import { SEED_PAYMENT_DEDUCT_PLANS, SEED_CMS_EDITOR_USER, SEED_CMS_SITES, SEED_CMS_SITE_INHERITANCES, SEED_CMS_MODELS, SEED_CMS_CHANNELS, SEED_CMS_DISTRIBUTION_RULES, SEED_CMS_CONTENTS, SEED_CMS_CONTENT_CHANNELS, SEED_CMS_CONTENT_RELATIONS, SEED_CMS_CONTENT_VERSIONS, SEED_CMS_TAGS, SEED_CMS_FRIEND_LINK_GROUPS, SEED_CMS_FRIEND_LINKS, SEED_CMS_AD_SLOTS, SEED_CMS_ADS, SEED_CMS_AD_EVENTS, SEED_CMS_FORMS, SEED_CMS_SENSITIVE_WORDS, SEED_CMS_ERROR_PRONE_WORDS, SEED_CMS_LINK_WORDS, SEED_CMS_COMMENTS, SEED_CMS_INTERACTIONS, SEED_CMS_INTERACTION_RESPONSES, SEED_CMS_INTERACTION_ANSWERS, SEED_CMS_SUBSCRIPTIONS, SEED_CMS_RESOURCES, SEED_CMS_RESOURCE_FOLDERS, SEED_CMS_SEARCH_WORDS, SEED_CMS_HOTWORD_GROUPS, SEED_CMS_HOTWORDS, SEED_CMS_COLLECT_RULES, SEED_CMS_COLLECT_ITEMS, SEED_CMS_WIDGETS, SEED_CMS_WIDGET_REFS, SEED_CMS_WIDGET_SOURCE_REFS, SEED_CMS_PAGES, SEED_CMS_PAGE_BLOCK_ACLS, SEED_CMS_PUBLISH_TASKS, SEED_CMS_PUBLISH_ARTIFACTS, SEED_CMS_DISTRIBUTION_TASKS, SEED_CMS_DISTRIBUTION_TASK_ITEMS } from '@zenith/shared/seed';
import { SEED_WIKI_SPACES, SEED_WIKI_SPACE_MEMBERS, SEED_WIKI_TAGS, SEED_WIKI_TEMPLATES, SEED_WIKI_DOCS, SEED_WIKI_COMMENTS, SEED_WIKI_SEARCH_LOGS } from '@zenith/shared/seed';
import { SEED_SHORT_LINKS } from '@zenith/shared/seed';
import { ALL_PERMISSIONS } from '@zenith/shared/permissions';
import { publishRoleVersion } from '../services/identity/authority-write.service';
import { accessPolicyBaseline } from '@zenith/shared/identity';
import { shortLinks } from './schema';
import { SEED_MARKETING_CAMPAIGNS, SEED_MARKETING_PRIZES } from '@zenith/shared/seed';
import { marketingCampaigns, marketingPrizes } from './schema';
import { SEED_ANALYTICS_SEGMENTS } from '@zenith/shared/seed';
import { analyticsUserSegments } from './schema';
import {
  SEED_IOT_PRODUCTS, SEED_IOT_DEVICES, SEED_IOT_PRODUCT_PROPERTIES, SEED_IOT_PRODUCT_SERVICES,
  SEED_IOT_PRODUCT_EVENTS, SEED_IOT_DEVICE_GROUPS, SEED_IOT_ALARM_RULES, SEED_IOT_ALARMS, SEED_IOT_DEVICE_EVENTS,
  SEED_IOT_AUTOMATIONS, SEED_IOT_FORWARD_RULES, SEED_IOT_DEVICE_LOGS,
  SEED_IOT_SCHEDULES, SEED_IOT_SCHEDULE_RUNS, SEED_IOT_MAINTENANCE_WINDOWS, SEED_IOT_WHITELIST,
} from '@zenith/shared/seed';
import {
  iotProducts, iotDevices, iotTelemetry, iotProductProperties, iotProductServices, iotProductEvents,
  iotDeviceGroups, iotDeviceGroupMembers, iotAlarmRules, iotAlarms, iotAutomations, iotDeviceEvents, iotDeviceState,
  iotForwardRules, iotDeviceLogs, iotSchedules, iotScheduleRuns, iotMaintenanceWindows, iotDeviceWhitelist,
} from './schema';
import { contentSearchVector, extendSearchTexts } from '../services/cms/cms-search.service';
import { ensureIotTelemetryPartitionsFor } from '../services/iot/iot-partitions.service';
import { extractCmsResourceRefFields } from '../lib/cms-resource-uri';
import { seedNumbering } from './seed-numbering';

const require = createRequire(import.meta.url);

/** 手工创建菜单的 id 起点：与 SEED_MENUS 的 id 段（当前最大 15021）留出足够间隔，避免后续新增 seed 菜单撞 id */
const MENU_CUSTOM_ID_START = 100000;

const { provinces, cities, areas } = require('china-division') as {
  provinces: Array<{ code: string; name: string }>;
  cities: Array<{ code: string; name: string; provinceCode: string }>;
  areas: Array<{ code: string; name: string; cityCode: string; provinceCode: string }>;
};

/**
 * 种子数据初始化脚本
 * - 使用 ON CONFLICT DO NOTHING 策略，可安全重复执行
 * - 不会覆盖已有数据，只补充缺失的种子记录
 */
async function seed() {
  logger.info('🌱 Seeding database...');

  // ─── 1. 管理员账号 ─────────────────────────────────────────────────────────
  // 注意：tenant_id 为 NULL 时复合唯一约束 (tenant_id, username) 不生效（NULL != NULL），
  // 必须先查询是否已存在，再决定是否插入，避免重复创建。
  // 首位管理员是审计链路的起点，本身允许 created_by/updated_by 为 NULL。
  const existingAdmin = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.username, 'admin'), isNull(users.tenantId)))
    .limit(1);
  if (existingAdmin.length === 0) {
    const hashedPassword = await hashPassword('123456');
    await db.insert(users).values({
      username: 'admin',
      nickname: '管理员',
      email: 'admin@zenith.dev',
      password: hashedPassword,
      status: 'enabled',
    });
  }
  logger.info('  ✔ Admin user seeded (skip if exists)');

  // 内置系统号「Zenith 助手」（工作流/告警/卡片消息的发送者）
  for (const ch of SEED_CHANNELS) {
    const existing = await db.select({ id: channels.id }).from(channels)
      .where(eq(channels.code, ch.code)).limit(1);
    if (existing.length === 0) {
      await db.insert(channels).values({
        code: ch.code,
        name: ch.name,
        avatar: ch.avatar,
        description: ch.description,
        type: ch.type,
        builtin: ch.builtin,
        status: 'enabled',
      });
    }
  }
  logger.info('  ✔ System channel seeded (skip if exists)');

  // 客服快捷回复示例（全局，仅在表为空时种入）
  const quickReplyCount = await db.$count(channelQuickReplies);
  if (quickReplyCount === 0) {
    await db.insert(channelQuickReplies).values(SEED_CHANNEL_QUICK_REPLIES.map((q) => ({
      channelId: q.channelId,
      title: q.title,
      content: q.content,
      sort: q.sort,
    })));
    logger.info('  ✔ Channel quick replies seeded');
  }

  const [adminRow] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.username, 'admin'), isNull(users.tenantId)))
    .limit(1);
  if (!adminRow) throw new Error('Admin user not found after seeding');
  const adminId = adminRow.id;

  // 后续所有 seed 写入均以管理员身份执行，由 db Proxy 自动注入
  // created_by / updated_by = adminId
  await runAsUser(adminId, () => seedRest());

  logger.info('🎉 Seed complete.');
  process.exit(0);
}

async function seedRest() {
  await seedNumbering();
  // ─── 2. 菜单数据（数据来源：@zenith/shared SEED_MENUS）─────────────────────
  // 只新增不更新：SEED_MENUS 决定新菜单的初始定义，已存在的行（含页面上的改名 / 换图标 /
  // 排序 / 禁用 / 隐藏 / 换父级）不被回写；手工创建的菜单及 role_menus / user_menus 授权、收藏原样保留。
  // 修改既有内置菜单的定义（如迁移 path / component / 权限码）需要单独的数据迁移，seed 不负责同步。
  const menuRows = SEED_MENUS.map((row) => ({
    id: row.id,
    parentId: row.parentId,
    title: row.title,
    name: row.name ?? null,
    path: row.path ?? null,
    component: row.component ?? null,
    icon: row.icon ?? null,
    type: row.type,
    permission: row.permission ?? null,
    sort: row.sort,
    status: row.status,
    visible: row.visible,
    featureKey: row.featureKey ?? null,
  }));
  const insertedMenus = await db.insert(menus).overridingSystemValue().values(menuRows)
    .onConflictDoNothing({ target: menus.id })
    .returning({ id: menus.id });
  // 手工创建的菜单从 100000 起分配 id，避免与后续新增的 seed 菜单（当前最大 15021）撞 id
  await db.execute(sql`SELECT setval('menus_id_seq', GREATEST((SELECT MAX(id) FROM menus), ${MENU_CUSTOM_ID_START}))`);
  logger.info(`  ✔ Menus seeded (onConflictDoNothing) — ${menuRows.length} defined, ${insertedMenus.length} inserted`);

  // ─── 3. 角色数据（数据来源：@zenith/shared SEED_ROLES）────────────────────
  const roleRows = SEED_ROLES.map(({ id, name, code, description, status, dataScope }) => ({ id, name, code, description, status, dataScope }));
  await db.transaction(async tx => {
    const created = await tx.insert(roles).overridingSystemValue().values(roleRows).onConflictDoNothing().returning({ id: roles.id });
    for (const { id } of created) {
      const role = SEED_ROLES.find(item => item.id === id)!;
      const pageIds = role.menuIds ?? [];
      if (pageIds.length > 0) {
        await tx.insert(roleMenus).values(pageIds.map(menuId => ({ roleId: id, menuId })));
      }
      await publishRoleVersion(tx, id, role.tenantId ?? null, role.permissionCodes ?? [], pageIds);
    }
  });
  await db.execute(sql`SELECT setval('roles_id_seq', GREATEST((SELECT MAX(id) FROM roles), 1))`);
  logger.info('  ✔ Roles seeded (onConflictDoNothing)');

  // 权限治理默认策略：从共享权限注册表派生，平台级策略只补不覆盖管理员调整过的配置。
  const permissionPolicyRows = Object.entries(ALL_PERMISSIONS).map(([permissionCode, meta]) => {
    const { policyId: _policyId, version: _version, ...baseline } = accessPolicyBaseline(permissionCode, meta);
    return { ...baseline, tenantId: null };
  });
  if (permissionPolicyRows.length > 0) {
    await db.insert(identityPermissionPolicies).values(permissionPolicyRows).onConflictDoNothing();
  }
  logger.info(`  ✔ Permission governance policies seeded — ${permissionPolicyRows.length} definitions`);

  // ─── 4. 部门数据（数据来源：@zenith/shared SEED_DEPARTMENTS）──────────────
  // 只插入不存在的部门，不覆盖用户修改的数据
  const existingDeptIds = new Set(
    (await db.select({ id: departments.id }).from(departments)).map((r) => r.id),
  );
  const newDeptRows = SEED_DEPARTMENTS.filter((row) => !existingDeptIds.has(row.id)).map((row) => ({
    id: row.id,
    parentId: row.parentId,
    name: row.name,
    code: row.code,
    category: row.category ?? 'department',
    leaderId: row.leaderId ?? null,
    phone: row.phone ?? null,
    email: row.email ?? null,
    sort: row.sort,
    status: row.status,
  }));
  if (newDeptRows.length > 0) {
    await db.insert(departments).overridingSystemValue().values(newDeptRows).onConflictDoNothing();
    await db.execute(sql`SELECT setval('departments_id_seq', GREATEST((SELECT MAX(id) FROM departments), 1))`);
    logger.info(`  ✔ Departments seeded — ${newDeptRows.length} new entries`);
  } else {
    logger.info('  ✔ Departments up-to-date');
  }

  // ─── 5. 岗位数据（数据来源：@zenith/shared SEED_POSITIONS）────────────────
  // 只插入不存在的岗位，不覆盖用户修改的数据
  const existingPositionIds = new Set(
    (await db.select({ id: positions.id }).from(positions)).map((r) => r.id),
  );
  const newPositionRows = SEED_POSITIONS.filter((row) => !existingPositionIds.has(row.id)).map((row) => ({
    id: row.id,
    name: row.name,
    code: row.code,
    sort: row.sort,
    status: row.status,
    remark: row.remark ?? null,
  }));
  if (newPositionRows.length > 0) {
    await db.insert(positions).overridingSystemValue().values(newPositionRows).onConflictDoNothing();
    await db.execute(sql`SELECT setval('positions_id_seq', GREATEST((SELECT MAX(id) FROM positions), 1))`);
    logger.info(`  ✔ Positions seeded — ${newPositionRows.length} new entries`);
  } else {
    logger.info('  ✔ Positions up-to-date');
  }

  const [existingCmsEditor] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.username, SEED_CMS_EDITOR_USER.username), isNull(users.tenantId))).limit(1);
  let cmsEditorId = existingCmsEditor?.id;
  if (!cmsEditorId) {
    const [created] = await db.insert(users).values({
      username: SEED_CMS_EDITOR_USER.username,
      nickname: SEED_CMS_EDITOR_USER.nickname,
      email: SEED_CMS_EDITOR_USER.email,
      password: await hashPassword(SEED_CMS_EDITOR_USER.password),
      departmentId: SEED_CMS_EDITOR_USER.departmentId,
      status: 'enabled',
    }).returning({ id: users.id });
    cmsEditorId = created.id;
  }
  await db.insert(userRoles).values({ userId: cmsEditorId, roleId: SEED_CMS_EDITOR_USER.roleId }).onConflictDoNothing();

  // 管理员账号绑定超级管理员角色
  const [adminUser] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.username, 'admin'), isNull(users.tenantId)))
    .limit(1);
  if (adminUser) {
    // 只在管理员尚未设置部门时才设置默认部门（1）
    const [adminDetail] = await db.select({ departmentId: users.departmentId }).from(users).where(eq(users.id, adminUser.id)).limit(1);
    if (adminDetail && adminDetail.departmentId === null) {
      await db.update(users).set({ departmentId: 1, updatedAt: new Date() }).where(eq(users.id, adminUser.id));
    }
    await db.insert(userRoles).values({ userId: adminUser.id, roleId: 1 }).onConflictDoNothing();
    await db.insert(userPositions).values({ userId: adminUser.id, positionId: 1 }).onConflictDoNothing();
    // 只在种子部门尚未设置负责人时才设置为超管
    const seedDeptIds = SEED_DEPARTMENTS.map((d) => d.id);
    const deptsNeedLeader = await db.select({ id: departments.id }).from(departments)
      .where(and(inArray(departments.id, seedDeptIds), isNull(departments.leaderId)));
    if (deptsNeedLeader.length > 0) {
      await db.update(departments).set({ leaderId: adminUser.id, updatedAt: new Date() })
        .where(inArray(departments.id, deptsNeedLeader.map((d) => d.id)));
    }
    logger.info('  ✔ Admin user-role binding seeded');
  }

  // ─── 6. 字典数据（数据来源：@zenith/shared SEED_DICTS）────────────────────
  const dictRows = SEED_DICTS.map(({ id, name, code, description, status }) => ({ id, name, code, description, status }));
  await db.insert(dicts).overridingSystemValue().values(dictRows).onConflictDoNothing();
  await db.execute(sql`SELECT setval('dicts_id_seq', GREATEST((SELECT MAX(id) FROM dicts), 1))`);
  logger.info('  ✔ Dicts seeded (onConflictDoNothing)');

  // ─── 6. 文件服务配置 ──────────────────────────────────────────────────────
  await db.insert(fileStorageConfigs).overridingSystemValue().values({
    id: 1,
    name: '本地磁盘',
    provider: 'local',
    status: 'enabled',
    isDefault: true,
    localRootPath: 'storage/local',
    basePath: 'uploads',
    remark: '系统默认本地文件服务',
  }).onConflictDoNothing();
  await db.execute(sql`SELECT setval('file_storage_configs_id_seq', GREATEST((SELECT MAX(id) FROM file_storage_configs), 1))`);
  logger.info('  ✔ File storage configs seeded (onConflictDoNothing)');

  // ─── 7. 字典项数据（数据来源：@zenith/shared SEED_DICT_ITEMS）─────────────
  // 只插入不存在的字典项，不覆盖用户修改的数据
  const existingDictItems = await db.select({ dictId: dictItems.dictId, value: dictItems.value }).from(dictItems);
  const existingDictItemKeys = new Set(existingDictItems.map((r) => `${r.dictId}:${r.value}`));
  const newDictItemRows = SEED_DICT_ITEMS
    .filter(({ dictId, value }) => !existingDictItemKeys.has(`${dictId}:${value}`))
    .map(({ dictId, label, value, color, sort, status }) => ({ dictId, label, value, color, sort, status }));
  if (newDictItemRows.length > 0) {
    await db.insert(dictItems).values(newDictItemRows).onConflictDoNothing({
      target: [dictItems.dictId, dictItems.value],
    });
    logger.info(`  ✔ Dict items seeded — ${newDictItemRows.length} new entries`);
  } else {
    logger.info('  ✔ Dict items up-to-date');
  }

  // ─── 9. 定时任务种子数据（数据来源：@zenith/shared SEED_CRON_JOBS）─────────
  const cronJobRows = SEED_CRON_JOBS.map(({ name, cronExpression, handler, status, description }) => ({ name, cronExpression, handler, status, description }));
  await db.insert(cronJobs)
    .values(cronJobRows)
    .onConflictDoNothing();
  logger.info('  ✔ Cron jobs seeded (onConflictDoNothing)');

  // ─── 10. 限流规则种子数据（数据来源：@zenith/shared SEED_RATE_LIMIT_RULES）──
  await db.insert(rateLimitRules)
    .values(SEED_RATE_LIMIT_RULES.map(({ name, description, windowMs, limit, keyType, enabled, blockedMessage, pathPatterns }) => ({
      name,
      description,
      windowMs,
      limit,
      keyType,
      enabled,
      blockedMessage,
      pathPatterns,
    })))
    .onConflictDoNothing();
  logger.info('  ✔ Rate limit rules seeded (onConflictDoNothing)');

  // ─── 开放平台：API Scope 注册表（来源：@zenith/shared SEED_API_SCOPES）──────
  await db.insert(apiScopes).overridingSystemValue().values(
    SEED_API_SCOPES.map(({ id, code, name, description, scopeGroup, status }) => ({ id, code, name, description, scopeGroup, status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('api_scopes_id_seq', GREATEST((SELECT MAX(id) FROM api_scopes), 1))`);
  logger.info('  ✔ API scopes seeded (onConflictDoNothing)');

  // ─── 开放平台：限流套餐（来源：@zenith/shared SEED_RATE_PLANS）──────────────
  await db.insert(ratePlans).overridingSystemValue().values(
    SEED_RATE_PLANS.map(({ id, code, name, description, qpsLimit, dailyQuota, monthlyQuota, isDefault, status }) => ({
      id, code, name, description, qpsLimit, dailyQuota, monthlyQuota, isDefault, status,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('rate_plans_id_seq', GREATEST((SELECT MAX(id) FROM rate_plans), 1))`);
  logger.info('  ✔ Rate plans seeded (onConflictDoNothing)');

  // ─── 11. 地区数据（来源：china-division 包）────────────────────────────────
  const regionRows = [
    ...provinces.map((p, i) => ({
      code: p.code,
      name: p.name,
      level: 'province' as const,
      parentCode: null,
      sort: i,
      status: 'enabled' as const,
    })),
    ...cities.map((c, i) => ({
      code: c.code,
      name: c.name,
      level: 'city' as const,
      parentCode: c.provinceCode,
      sort: i,
      status: 'enabled' as const,
    })),
    ...areas.map((a, i) => ({
      code: a.code,
      name: a.name,
      level: 'county' as const,
      parentCode: a.cityCode,
      sort: i,
      status: 'enabled' as const,
    })),
  ];
  // 批量插入，每批 500 条，避免单次参数过多
  const BATCH_SIZE = 500;
  let inserted = 0;
  for (let i = 0; i < regionRows.length; i += BATCH_SIZE) {
    const batch = regionRows.slice(i, i + BATCH_SIZE);
    await db.insert(regions).values(batch).onConflictDoNothing();
    inserted += batch.length;
  }
  logger.info(`  ✔ Regions seeded (onConflictDoNothing) — ${inserted} records`);

  // ─── 租户套餐示例数据（数据来源：@zenith/shared SEED_TENANT_PACKAGES）─────────────────────────
  await db.insert(tenantPackages).overridingSystemValue().values(
    SEED_TENANT_PACKAGES.map(({ id, name, status, quotas, remark }) => ({ id, name, status, quotas: quotas ?? null, remark })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('tenant_packages_id_seq', GREATEST((SELECT MAX(id) FROM tenant_packages), 1))`);
  const pkgFeatureRows = SEED_TENANT_PACKAGES.flatMap((p) => (p.features ?? []).map((featureKey) => ({ packageId: p.id, featureKey })));
  if (pkgFeatureRows.length > 0) {
    await db.insert(tenantPackageFeatures).values(pkgFeatureRows).onConflictDoNothing();
  }
  logger.info('  ✔ Tenant packages seeded (onConflictDoNothing)');

  // ─── 租户示例数据（数据来源：@zenith/shared SEED_TENANTS）───────────────────────────────────
  await db.insert(tenants).values(
    SEED_TENANTS.map(({ name, code, contactName, contactPhone, status, maxUsers, packageId, remark }) => ({ name, code, contactName, contactPhone, status, maxUsers, packageId, remark })),
  ).onConflictDoNothing();
  logger.info('  ✔ Tenants seeded (onConflictDoNothing)');

  // ─── 邮件模板示例数据（数据来源：@zenith/shared SEED_EMAIL_TEMPLATES）─────────────────────────
  await db.insert(emailTemplates).values(
    SEED_EMAIL_TEMPLATES.map(({ name, code, subject, content, variables, status, remark }) => ({ name, code, subject, content, variables, status, remark })),
  ).onConflictDoNothing();
  logger.info('  ✔ Email templates seeded (onConflictDoNothing)');

  // ─── 短信模板示例数据（数据来源：@zenith/shared SEED_SMS_TEMPLATES）──────────────────────
  await db.insert(smsTemplates).values(
    SEED_SMS_TEMPLATES.map(({ name, code, templateCode, signName, content, variables, provider, status, remark }) => ({ name, code, templateCode, signName, content, variables, provider, status, remark })),
  ).onConflictDoNothing();
  logger.info('  ✔ SMS templates seeded (onConflictDoNothing)');

  // ─── 短信服务商配置示例 ─────────────────────────────────────────────────────
  const existingSmsConfig = await db.select({ id: smsConfigs.id }).from(smsConfigs).limit(1);
  if (existingSmsConfig.length === 0) {
    await db.insert(smsConfigs).values([
      {
        name: '阿里云短信（示例）',
        provider: 'aliyun',
        accessKeyId: 'LTAI5tDemoAccessKeyId',
        accessKeySecret: 'DemoAccessKeySecretReplaceMe',
        region: 'cn-hangzhou',
        signName: 'Zenith',
        isDefault: true,
        status: 'disabled',
        remark: '初始环境占位配置，需填实际凭证后启用',
      },
    ]);
  }
  logger.info('  ✔ SMS configs seeded (skip if exists)');

  // ─── 公众号账号示例数据（数据来源：@zenith/shared SEED_MP_ACCOUNTS）──────────────
  await db.insert(mpAccounts).overridingSystemValue().values(
    SEED_MP_ACCOUNTS.map(({ id, name, account, appId, appSecret, token, encodingAesKey, encryptMode, type, qrCodeUrl, isDefault, autoCreateMember, status, remark }) =>
      ({ id, name, account, appId, appSecret, token, encodingAesKey, encryptMode, type, qrCodeUrl, isDefault, autoCreateMember, status, remark })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_accounts_id_seq', GREATEST((SELECT MAX(id) FROM mp_accounts), 1))`);
  logger.info('  ✔ MP accounts seeded (onConflictDoNothing)');

  // ─── 公众号标签示例数据（数据来源：@zenith/shared SEED_MP_TAGS）──────────────────
  await db.insert(mpTags).overridingSystemValue().values(
    SEED_MP_TAGS.map(({ id, accountId, wechatTagId, name, fansCount }) => ({ id, accountId, wechatTagId, name, fansCount })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_tags_id_seq', GREATEST((SELECT MAX(id) FROM mp_tags), 1))`);
  logger.info('  ✔ MP tags seeded (onConflictDoNothing)');

  // ─── 公众号粉丝示例数据（数据来源：@zenith/shared SEED_MP_FANS）──────────────────
  await db.insert(mpFans).overridingSystemValue().values(
    SEED_MP_FANS.map(({ id, accountId, openid, nickname, avatar, sex, country, province, city, language, subscribe, remark, tagIds }) =>
      ({ id, accountId, openid, nickname, avatar, sex, country, province, city, language, subscribe, remark, tagIds })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_fans_id_seq', GREATEST((SELECT MAX(id) FROM mp_fans), 1))`);
  logger.info('  ✔ MP fans seeded (onConflictDoNothing)');

  // ─── 公众号消息示例数据（数据来源：@zenith/shared SEED_MP_MESSAGES）──────────────
  await db.insert(mpMessages).overridingSystemValue().values(
    SEED_MP_MESSAGES.map(({ id, accountId, openid, direction, msgType, content, mediaId, mediaUrl, event, msgId, status, createdAt }) =>
      ({ id, accountId, openid, direction, msgType, content, mediaId, mediaUrl, event, msgId, status, createdAt: new Date(createdAt) })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_messages_id_seq', GREATEST((SELECT MAX(id) FROM mp_messages), 1))`);
  logger.info('  ✔ MP messages seeded (onConflictDoNothing)');

  // ─── 公众号自动回复 / 自定义菜单示例数据 ────────────────────────────────────────
  await db.insert(mpAutoReplies).overridingSystemValue().values(
    SEED_MP_AUTO_REPLIES.map(({ id, accountId, replyType, keyword, matchType, contentType, content, mediaId, newsArticles, transferToKf, status, sort }) =>
      ({ id, accountId, replyType, keyword, matchType, contentType, content, mediaId, newsArticles, transferToKf, status, sort })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_auto_replies_id_seq', GREATEST((SELECT MAX(id) FROM mp_auto_replies), 1))`);
  logger.info('  ✔ MP auto-replies seeded (onConflictDoNothing)');

  await db.insert(mpMenus).overridingSystemValue().values(
    SEED_MP_MENUS.map(({ id, accountId, buttons, status }) => ({ id, accountId, buttons, status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_menus_id_seq', GREATEST((SELECT MAX(id) FROM mp_menus), 1))`);
  logger.info('  ✔ MP menus seeded (onConflictDoNothing)');

  // ─── 公众号素材 / 图文草稿 / 模板消息示例数据 ────────────────────────────────────
  await db.insert(mpMaterials).overridingSystemValue().values(
    SEED_MP_MATERIALS.map(({ id, accountId, type, name, wechatMediaId, url, fileSize }) => ({ id, accountId, type, name, wechatMediaId, url, fileSize })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_materials_id_seq', GREATEST((SELECT MAX(id) FROM mp_materials), 1))`);
  logger.info('  ✔ MP materials seeded (onConflictDoNothing)');

  await db.insert(mpDrafts).overridingSystemValue().values(
    SEED_MP_DRAFTS.map(({ id, accountId, title, articles, status }) => ({ id, accountId, title, articles, status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_drafts_id_seq', GREATEST((SELECT MAX(id) FROM mp_drafts), 1))`);
  logger.info('  ✔ MP drafts seeded (onConflictDoNothing)');

  await db.insert(mpMessageTemplates).overridingSystemValue().values(
    SEED_MP_MESSAGE_TEMPLATES.map(({ id, accountId, templateId, title, content, example }) => ({ id, accountId, templateId, title, content, example })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_message_templates_id_seq', GREATEST((SELECT MAX(id) FROM mp_message_templates), 1))`);
  logger.info('  ✔ MP message templates seeded (onConflictDoNothing)');

  // ─── 公众号群发 / 带参二维码示例数据（数据来源：@zenith/shared）─────────────────────
  await db.insert(mpBroadcasts).overridingSystemValue().values(
    SEED_MP_BROADCASTS.map(({ id, accountId, msgType, target, tagId, content, mediaId, status }) => ({ id, accountId, msgType, target, tagId, content, mediaId, status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_broadcasts_id_seq', GREATEST((SELECT MAX(id) FROM mp_broadcasts), 1))`);
  logger.info('  ✔ MP broadcasts seeded (onConflictDoNothing)');

  await db.insert(mpQrcodes).overridingSystemValue().values(
    SEED_MP_QRCODES.map(({ id, accountId, type, sceneStr, name, ticket, url, expireSeconds, scanCount, rewardPoints }) => ({ id, accountId, type, sceneStr, name, ticket, url, expireSeconds, scanCount, rewardPoints })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_qrcodes_id_seq', GREATEST((SELECT MAX(id) FROM mp_qrcodes), 1))`);
  logger.info('  ✔ MP qrcodes seeded (onConflictDoNothing)');

  await db.insert(mpKfAccounts).overridingSystemValue().values(
    SEED_MP_KF_ACCOUNTS.map(({ id, accountId, kfAccount, nickname, avatar, kfId, inviteStatus, inviteWx, status }) => ({ id, accountId, kfAccount, nickname, avatar, kfId, inviteStatus, inviteWx, status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_kf_accounts_id_seq', GREATEST((SELECT MAX(id) FROM mp_kf_accounts), 1))`);
  logger.info('  ✔ MP kf accounts seeded (onConflictDoNothing)');

  // 多客服路由配置 + 会话状态机 + 事件流水（时间取 now，避免被超时任务立即清理）
  await db.insert(mpKfRoutingConfigs).values(
    SEED_MP_KF_ROUTING_CONFIGS.map((c) => ({ ...c })),
  ).onConflictDoNothing();
  const mpKfNow = new Date();
  await db.insert(mpKfSessions).overridingSystemValue().values(
    SEED_MP_KF_SESSIONS.map((s) => ({
      id: s.id, accountId: s.accountId, openid: s.openid, kfId: s.kfId, status: s.status,
      unreadCount: s.unreadCount, source: s.source, closeReason: s.closeReason,
      lastMsgAt: mpKfNow,
      lastFanMsgAt: mpKfNow,
      lastKfMsgAt: s.kfId ? mpKfNow : null,
      waitingSince: s.status === 'waiting' ? mpKfNow : null,
      acceptedAt: s.status === 'waiting' ? null : mpKfNow,
      closedAt: s.status === 'closed' ? mpKfNow : null,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_kf_sessions_id_seq', GREATEST((SELECT MAX(id) FROM mp_kf_sessions), 1))`);
  await db.insert(mpKfSessionEvents).overridingSystemValue().values(
    SEED_MP_KF_SESSION_EVENTS.map((e) => ({ id: e.id, sessionId: e.sessionId, accountId: e.accountId, type: e.type, fromKfId: e.fromKfId, toKfId: e.toKfId, detail: e.detail })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_kf_session_events_id_seq', GREATEST((SELECT MAX(id) FROM mp_kf_session_events), 1))`);
  logger.info('  ✔ MP kf sessions seeded (onConflictDoNothing)');

  await db.insert(mpConditionalMenus).overridingSystemValue().values(
    SEED_MP_CONDITIONAL_MENUS.map((m) => ({ id: m.id, accountId: m.accountId, name: m.name, buttons: m.buttons, matchRule: m.matchRule as Record<string, string>, status: m.status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_conditional_menus_id_seq', GREATEST((SELECT MAX(id) FROM mp_conditional_menus), 1))`);
  logger.info('  ✔ MP conditional menus seeded (onConflictDoNothing)');

  // ─── 站内信模板示例数据（数据来源：@zenith/shared SEED_INAPP_TEMPLATES）─────────────────────
  await db.insert(inAppTemplates).values(
    SEED_INAPP_TEMPLATES.map(({ name, code, title, content, type, variables, status, remark }) => ({ name, code, title, content, type, variables, status, remark })),
  ).onConflictDoNothing();
  logger.info('  ✔ In-app templates seeded (onConflictDoNothing)');

  // ─── AI 提示词模板内置预设（数据来源：@zenith/shared SEED_AI_PROMPT_TEMPLATES）─────
  await db.insert(aiPromptTemplates).overridingSystemValue().values(
    SEED_AI_PROMPT_TEMPLATES.map(({ id, name, content, description, category, scope, userId, isBuiltin, sort, isEnabled }) => ({ id, name, content, description, category, scope, userId, isBuiltin, sort, isEnabled })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('ai_prompt_templates_id_seq', GREATEST((SELECT MAX(id) FROM ai_prompt_templates), 1))`);
  logger.info('  ✔ AI prompt templates seeded (onConflictDoNothing)');

  // ─── 支付方式配置（数据来源：@zenith/shared SEED_PAYMENT_METHOD_CONFIGS）─────────
  const paymentTenantIds = [null, ...(await db.select({ id: tenants.id }).from(tenants)).map((row) => row.id)];
  await db.insert(paymentMethodConfigs).values(
    paymentTenantIds.flatMap((tenantId) => SEED_PAYMENT_METHOD_CONFIGS.map(({ method, channel, label, icon, enabled, sort }) => ({
      method: method as PaymentMethod,
      channel: channel as PaymentChannel,
      label,
      icon,
      enabled,
      sort,
      tenantId,
    }))),
  ).onConflictDoNothing();
  logger.info('  ✔ Payment method configs seeded (onConflictDoNothing)');

  // ─── 扣款计划（数据来源：@zenith/shared SEED_PAYMENT_DEDUCT_PLANS）──────────────
  await db.insert(paymentDeductPlans).overridingSystemValue().values(
    SEED_PAYMENT_DEDUCT_PLANS.map(({ id, name, period, customDays, amount, maxRetries, status, remark }) => ({
      id,
      name,
      period,
      customDays,
      amount,
      maxRetries,
      status,
      remark,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('payment_deduct_plans_id_seq', GREATEST((SELECT MAX(id) FROM payment_deduct_plans), 1))`);
  logger.info('  ✔ Payment deduct plans seeded (onConflictDoNothing)');

  // ── 标签 ────────────────────────────────────────────────────────────────────
  await db.insert(tags).values(
    SEED_TAGS.map(({ name, color, groupName, description, status, sortOrder }) => ({ name, color, groupName, description, status, sortOrder })),
  ).onConflictDoNothing();
  logger.info('  ✔ Tags seeded (onConflictDoNothing)');

  // ── 数据脱敏策略（敏感字段由契约声明，这里只种覆盖记录）──────────────────────
  await db.insert(dataMaskPolicies).values(
    SEED_DATA_MASK_POLICIES.map(({ entity, field, maskType, customRule, exemptPermissions, enabled, remark }) => ({ entity, field, maskType, customRule, exemptPermissions, enabled, remark })),
  ).onConflictDoNothing();
  logger.info('  ✔ Data mask policies seeded (onConflictDoNothing)');

  // ── 监控告警规则 ──────────────────────────────────────────────────────────────
  await db.insert(monitorAlertRules).overridingSystemValue().values(
    SEED_MONITOR_ALERT_RULES.map(({ id, name, metric, operator, threshold, durationMinutes, level, channels, recipientUserIds, recipientEmails, silenceMinutes, enabled }) => ({
      id, name, metric, operator, threshold, durationMinutes, level, channels, recipientUserIds, recipientEmails, silenceMinutes, enabled,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('monitor_alert_rules_id_seq', GREATEST((SELECT MAX(id) FROM monitor_alert_rules), 1))`);
  logger.info('  ✔ Monitor alert rules seeded (onConflictDoNothing)');

  // ── 客户端应用（在线升级；桌面端/移动端是产品自带客户端形态，预置应用记录，
  //    版本与制品由管理员真实发布产生，不种 demo 数据）──────────────────────────
  await db.insert(clientApps).overridingSystemValue().values(
    SEED_CLIENT_APPS.map(({ id, appKey, name, description, status }) => ({ id, appKey, name, description, status })),
  ).onConflictDoNothing({ target: clientApps.id });
  await db.execute(sql`SELECT setval('client_apps_id_seq', GREATEST((SELECT MAX(id) FROM client_apps), 1))`);
  logger.info('  ✔ Client apps seeded (onConflictDoNothing)');

  // ── 会员等级 ──────────────────────────────────────────────────
  await db.insert(memberLevels).overridingSystemValue().values(
    SEED_MEMBER_LEVELS.map(({ id, name, level, growthThreshold, discount, benefits, sort, status }) => ({ id, name, level, growthThreshold, discount, benefits, sort, status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('member_levels_id_seq', GREATEST((SELECT MAX(id) FROM member_levels), 1))`);
  logger.info('  ✔ Member levels seeded (onConflictDoNothing)');

  // ── 优惠券模板 ────────────────────────────────────────────────
  await db.insert(coupons).overridingSystemValue().values(
    SEED_COUPONS.map(({ id, name, type, faceValue, threshold, maxDiscount, totalQuantity, perLimit, validType, validDays, exchangePoints, status, description }) => ({ id, name, type, faceValue, threshold, maxDiscount, totalQuantity, perLimit, validType, validDays, exchangePoints: exchangePoints ?? 0, status, description })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('coupons_id_seq', GREATEST((SELECT MAX(id) FROM coupons), 1))`);
  logger.info('  ✔ Coupons seeded (onConflictDoNothing)');

  // ── 会员标签 ──────────────────────────────────────────────────
  await db.insert(memberTags).overridingSystemValue().values(
    SEED_MEMBER_TAGS.map(({ id, name, color, description, sort, status }) => ({ id, name, color, description, sort, status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('member_tags_id_seq', GREATEST((SELECT MAX(id) FROM member_tags), 1))`);
  logger.info('  ✔ Member tags seeded (onConflictDoNothing)');

  // ── 签到规则 ──────────────────────────────────────────────────
  await db.insert(checkinRules).values([
    { dayNumber: 1, points: 10, experience: 5, remark: '第1天签到' },
    { dayNumber: 2, points: 10, experience: 5, remark: '第2天签到' },
    { dayNumber: 3, points: 15, experience: 8, remark: '第3天签到' },
    { dayNumber: 4, points: 15, experience: 8, remark: '第4天签到' },
    { dayNumber: 5, points: 20, experience: 10, remark: '第5天签到' },
    { dayNumber: 6, points: 20, experience: 10, remark: '第6天签到' },
    { dayNumber: 7, points: 50, experience: 30, remark: '连续7天签到（周奖励）' },
  ]).onConflictDoNothing();
  logger.info('  ✔ Checkin rules seeded (onConflictDoNothing)');

  // ── 签到设置（单行，id 固定为 1）────────────────────────────────
  await db.insert(checkinSettings).overridingSystemValue().values({ id: 1, makeupEnabled: true, makeupCostPoints: 20, makeupMaxDays: 7 }).onConflictDoNothing();
  logger.info('  ✔ Checkin settings seeded (onConflictDoNothing)');

  // ── 签到里程碑（数据来源：@zenith/shared SEED_CHECKIN_MILESTONES）──
  await db.insert(checkinMilestones).overridingSystemValue().values(
    SEED_CHECKIN_MILESTONES.map(({ id, title, cumulativeDays, rewardType, rewardPoints, couponId, enabled, remark }) => ({
      id, title, cumulativeDays, rewardType, rewardPoints, couponId, enabled, remark,
    })),
  ).onConflictDoNothing();
  logger.info('  ✔ Checkin milestones seeded (onConflictDoNothing)');

  // ── 流程分类（数据来源：@zenith/shared SEED_WORKFLOW_CATEGORIES）──────────────
  // tenantId 留空（平台级），由超管可见；created_by/updated_by 由 db Proxy 注入。
  await db.insert(workflowCategories).overridingSystemValue().values(
    SEED_WORKFLOW_CATEGORIES.map(({ id, name, code, icon, color, sort, description }) =>
      ({ id, name, code, icon, color, sort, description, tenantId: null })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('workflow_categories_id_seq', GREATEST((SELECT MAX(id) FROM workflow_categories), 1))`);
  logger.info('  ✔ Workflow categories seeded (onConflictDoNothing)');

  // ── 流程表单库（数据来源：@zenith/shared SEED_WORKFLOW_FORMS）────────────────
  // tenantId 留空（平台级），由超管可见；created_by/updated_by 由 db Proxy 注入。
  await db.insert(workflowForms).overridingSystemValue().values(
    SEED_WORKFLOW_FORMS.map(({ id, name, code, description, categoryId, schema, status }) =>
      ({ id, name, code, description, categoryId, schema, status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('workflow_forms_id_seq', GREATEST((SELECT MAX(id) FROM workflow_forms), 1))`);
  logger.info('  ✔ Workflow forms seeded (onConflictDoNothing)');

  // ── 流程远程数据源（数据来源：@zenith/shared SEED_WORKFLOW_DATA_SOURCES）──────
  await db.insert(workflowDataSources).overridingSystemValue().values(
    SEED_WORKFLOW_DATA_SOURCES.map(({ id, name, method, url, itemsPath, valueField, labelField, keywordParam, status, remark }) =>
      ({ id, name, method, url, headersEncrypted: null, itemsPath: itemsPath ?? undefined, valueField, labelField, keywordParam: keywordParam ?? undefined, status, remark: remark ?? undefined })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('workflow_data_sources_id_seq', GREATEST((SELECT MAX(id) FROM workflow_data_sources), 1))`);
  logger.info('  ✔ Workflow data sources seeded (onConflictDoNothing)');

  // ── 流程连接器（数据来源：@zenith/shared SEED_WORKFLOW_CONNECTORS）──────────────
  await db.insert(workflowConnectors).overridingSystemValue().values(
    SEED_WORKFLOW_CONNECTORS.map(({ id, name, code, description, type, config, timeoutMs, retryMax, circuitBreakerEnabled, failureThreshold, cooldownSec, rateLimitEnabled, rateLimitWindowSec, rateLimitMax, status }) =>
      ({ id, name, code, description, type, config, credentialsEncrypted: null, timeoutMs, retryMax, circuitBreakerEnabled, failureThreshold, cooldownSec, rateLimitEnabled, rateLimitWindowSec, rateLimitMax, status, tenantId: null })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('workflow_connectors_id_seq', GREATEST((SELECT MAX(id) FROM workflow_connectors), 1))`);
  logger.info('  ✔ Workflow connectors seeded (onConflictDoNothing)');

  // ── 规则中心决策表（数据来源：@zenith/shared SEED_DECISION_TABLES）──────────────
  await db.insert(ruleDecisionTables).overridingSystemValue().values(
    SEED_DECISION_TABLES.map(({ id, key, name, description, hitPolicy, inputs, outputs, rules }) =>
      ({ id, key, name, description, hitPolicy, inputs, outputs, rules, tenantId: null })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('rule_decision_tables_id_seq', GREATEST((SELECT MAX(id) FROM rule_decision_tables), 1))`);
  logger.info('  ✔ Decision tables seeded (onConflictDoNothing)');

  // ── 规则中心决策流（数据来源：@zenith/shared SEED_DECISION_FLOWS）──────────────
  await db.insert(ruleDecisionFlows).overridingSystemValue().values(
    SEED_DECISION_FLOWS.map(({ id, key, name, description, steps }) =>
      ({ id, key, name, description, steps, tenantId: null })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('rule_decision_flows_id_seq', GREATEST((SELECT MAX(id) FROM rule_decision_flows), 1))`);
  logger.info('  ✔ Decision flows seeded (onConflictDoNothing)');

  // ── 规则中心名单库（数据来源：@zenith/shared SEED_RULE_LISTS / SEED_RULE_LIST_ITEMS）─
  await db.insert(ruleLists).overridingSystemValue().values(
    SEED_RULE_LISTS.map(({ id, key, name, type, description, status }) =>
      ({ id, key, name, type, description, status, tenantId: null })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('rule_lists_id_seq', GREATEST((SELECT MAX(id) FROM rule_lists), 1))`);
  await db.insert(ruleListItems).overridingSystemValue().values(
    SEED_RULE_LIST_ITEMS.map(({ id, listId, value, label, matchMode, expiresAt, remark }) =>
      ({ id, listId, value, label, matchMode, expiresAt: expiresAt ? new Date(expiresAt) : null, remark })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('rule_list_items_id_seq', GREATEST((SELECT MAX(id) FROM rule_list_items), 1))`);
  logger.info('  ✔ Rule lists seeded (onConflictDoNothing)');

  // ── 规则中心评分卡（数据来源：@zenith/shared SEED_RULE_SCORECARDS）──────────────
  await db.insert(ruleScorecards).overridingSystemValue().values(
    SEED_RULE_SCORECARDS.map(({ id, key, name, description, baseScore, variables, grades }) =>
      ({ id, key, name, description, baseScore, variables, grades, tenantId: null })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('rule_scorecards_id_seq', GREATEST((SELECT MAX(id) FROM rule_scorecards), 1))`);
  logger.info('  ✔ Rule scorecards seeded (onConflictDoNothing)');


  // ── 流程内置模板（数据来源：@zenith/shared SEED_WORKFLOW_TEMPLATES）──────────
  // builtin=true 系统模板，tenantId 留空（平台级），供「从模板新建」直接克隆为草稿。
  await db.insert(workflowTemplates).overridingSystemValue().values(
    SEED_WORKFLOW_TEMPLATES.map(({ id, name, code, description, categoryName, icon, color, flowData, formSchema, sort, builtin, tenantId }) =>
      ({ id, name, code, description, categoryName, icon, color, flowData, formSchema, sort, builtin, tenantId })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('workflow_templates_id_seq', GREATEST((SELECT MAX(id) FROM workflow_templates), 1))`);
  logger.info('  ✔ Workflow templates seeded (onConflictDoNothing)');

  // ── 演示会员（手机号 13800138000 / 密码 123456）────────────────────────
  const existingDemoMember = await db.select({ id: members.id }).from(members).where(eq(members.phone, '13800138000')).limit(1);
  if (existingDemoMember.length === 0) {
    const memberPwd = await hashPassword('123456');
    const [normalLevel] = await db.select({ id: memberLevels.id }).from(memberLevels).where(eq(memberLevels.level, 1)).limit(1);
    const [demoMember] = await db.insert(members).values({
      phone: '13800138000',
      nickname: '演示会员',
      password: memberPwd,
      status: 'active',
      levelId: normalLevel?.id ?? null,
      growthValue: 0,
      registerSource: 'seed',
    }).returning({ id: members.id });
    // 初始化积分账户，使演示会员可以直接兑换第一张积分券。
    const welcomePoints = 200;
    await db.transaction(async (tx) => {
      await tx.insert(memberPointAccounts).values({ memberId: demoMember.id, balance: welcomePoints, totalEarned: welcomePoints });
      const [grant] = await tx.insert(memberPointTransactions).values({
        memberId: demoMember.id, type: 'earn', amount: welcomePoints, balanceAfter: welcomePoints,
        bizType: 'register', bizId: String(demoMember.id), remark: '注册赠送积分',
      }).returning({ id: memberPointTransactions.id });
      await tx.insert(memberPointBatches).values({ memberId: demoMember.id, grantTransactionId: grant.id, remaining: welcomePoints });
    });
    await db.insert(memberWallets).values({ memberId: demoMember.id, balance: 0 });
    // 发放一张优惠券
    const [firstCoupon] = await db.select().from(coupons).limit(1);
    if (firstCoupon) {
      const expireAt = firstCoupon.validDays ? new Date(Date.now() + firstCoupon.validDays * 86_400_000) : null;
      const { name, type, faceValue, threshold, maxDiscount } = firstCoupon;
      await db.insert(memberCoupons).values({
        couponId: firstCoupon.id, memberId: demoMember.id, code: 'SEEDCOUPON0001', status: 'unused', expireAt,
        validFrom: firstCoupon.validType === 'fixed' ? firstCoupon.validStart : null,
        terms: { name, type, faceValue, threshold, maxDiscount },
      });
      await db.update(coupons).set({ issuedQuantity: sql`${coupons.issuedQuantity} + 1` }).where(eq(coupons.id, firstCoupon.id));
    }
    logger.info('  ✔ Demo member seeded (13800138000 / 123456)');
  }

  // ─── 报表中心示例数据（数据来源：@zenith/shared SEED_REPORT_*）──────────────
  await db.insert(reportFolders).overridingSystemValue().values(
    SEED_REPORT_FOLDERS.map(({ id, tenantId, parentId, name, resourceType, sort, status }) => ({
      id, tenantId, parentId, name, resourceType, ownerId: adminUser?.id ?? null, sort, status,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_folders_id_seq', GREATEST((SELECT MAX(id) FROM report_folders), 1))`);

  await db.insert(reportEnvironments).overridingSystemValue().values(
    SEED_REPORT_ENVIRONMENTS.map(({ id, tenantId, code, name, kind, description, baseUrl, config, isDefault, status }) => ({
      id, tenantId, code, name, kind, description, baseUrl, config, isDefault, status,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_environments_id_seq', GREATEST((SELECT MAX(id) FROM report_environments), 1))`);

  await db.insert(reportDatasources).overridingSystemValue().values(
    SEED_REPORT_DATASOURCES.map(({ id, name, type, config, status, remark }) => ({ id, name, type, config, status, remark })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_datasources_id_seq', GREATEST((SELECT MAX(id) FROM report_datasources), 1))`);

  await db.insert(reportDatasets).overridingSystemValue().values(
    SEED_REPORT_DATASETS.map(({ id, name, datasourceId, type, content, fields, params, computedFields, cacheTtl, status, remark }) => ({ id, name, datasourceId, type, content, fields, params, computedFields, cacheTtl, status, remark })),
  ).onConflictDoUpdate({
    target: reportDatasets.id,
    set: { content: sql`excluded.content`, fields: sql`excluded.fields`, params: sql`excluded.params`, computedFields: sql`excluded.computed_fields`, cacheTtl: sql`excluded.cache_ttl`, updatedAt: new Date() },
  });
  await db.execute(sql`SELECT setval('report_datasets_id_seq', GREATEST((SELECT MAX(id) FROM report_datasets), 1))`);

  await db.insert(reportDashboards).overridingSystemValue().values(
    SEED_REPORT_DASHBOARDS.map(({ id, name, layout, canvasLayout, widgets, filters, config, status, remark }) => ({ id, name, layout, canvasLayout, widgets, filters, config, status, remark })),
  ).onConflictDoUpdate({
    target: reportDashboards.id,
    set: { layout: sql`excluded.layout`, canvasLayout: sql`excluded.canvas_layout`, widgets: sql`excluded.widgets`, filters: sql`excluded.filters`, config: sql`excluded.config`, updatedAt: new Date() },
  });
  await db.execute(sql`SELECT setval('report_dashboards_id_seq', GREATEST((SELECT MAX(id) FROM report_dashboards), 1))`);

  await db.insert(reportPrintTemplates).overridingSystemValue().values(
    SEED_REPORT_PRINT_TEMPLATES.map(({ id, name, datasetId, content, params, pageConfig, status, remark }) => ({ id, name, datasetId, content, params, pageConfig, status, remark })),
  ).onConflictDoUpdate({
    target: reportPrintTemplates.id,
    set: { content: sql`excluded.content`, params: sql`excluded.params`, pageConfig: sql`excluded.page_config`, updatedAt: new Date() },
  });
  await db.execute(sql`SELECT setval('report_print_templates_id_seq', GREATEST((SELECT MAX(id) FROM report_print_templates), 1))`);

  // Only claim unowned built-in rows. Existing production ownership/folder placement is preserved.
  if (adminUser) {
    await db.update(reportDatasources).set({ ownerId: adminUser.id, folderId: 1 })
      .where(and(inArray(reportDatasources.id, SEED_REPORT_DATASOURCES.map((row) => row.id)), isNull(reportDatasources.ownerId), isNull(reportDatasources.folderId)));
    await db.update(reportDatasets).set({ ownerId: adminUser.id, folderId: 2 })
      .where(and(inArray(reportDatasets.id, SEED_REPORT_DATASETS.map((row) => row.id)), isNull(reportDatasets.ownerId), isNull(reportDatasets.folderId)));
    await db.update(reportDashboards).set({ ownerId: adminUser.id, folderId: 3 })
      .where(and(inArray(reportDashboards.id, SEED_REPORT_DASHBOARDS.map((row) => row.id)), isNull(reportDashboards.ownerId), isNull(reportDashboards.folderId)));
    await db.update(reportPrintTemplates).set({ ownerId: adminUser.id, folderId: 5 })
      .where(and(inArray(reportPrintTemplates.id, SEED_REPORT_PRINT_TEMPLATES.map((row) => row.id)), isNull(reportPrintTemplates.ownerId), isNull(reportPrintTemplates.folderId)));
  }

  // 先初始化示例报表的固定 ID，再用正常序列创建流程的实体打印模板。
  await db.transaction(async tx => {
    for (const seed of SEED_WORKFLOW_DEFINITIONS) {
      const { id, name, description, initiatorScopeType, formType, customForm, status, version, tenantId } = seed;
      const flowData = await pinWorkflowNumbering(tx, { id, tenantId, formId: null, formType, customForm, flowData: seed.flowData as unknown as WorkflowFlowData });
      const [created] = await tx.insert(workflowDefinitions).overridingSystemValue().values({
        id, name, description, initiatorScopeType, flowData, formType, customForm, status, version, tenantId,
      }).onConflictDoNothing().returning({ id: workflowDefinitions.id });
      if (!created) continue;

      const printSeed = SEED_ACCESS_REQUEST_PRINT_TEMPLATE;
      if (id === printSeed.entityRefId) {
        const candidates = await tx.select().from(reportPrintTemplates)
          .where(and(isNull(reportPrintTemplates.tenantId), like(reportPrintTemplates.name, `${printSeed.name}%`)));
        const existing = candidates.find(template =>
          template.name === printSeed.name && template.sourceType === printSeed.sourceType
          && template.entityKind === printSeed.entityKind && template.entityRefId === id && template.status === 'enabled'
          && (template.content.grid || template.content.sheets?.length),
        );
        let template = existing;
        if (!template) {
          const takenNames = new Set(candidates.map(candidate => candidate.name));
          let templateName = printSeed.name;
          for (let suffix = 1; takenNames.has(templateName); suffix += 1) {
            templateName = `${printSeed.name}（内置 ${suffix}）`;
          }
          [template] = await tx.insert(reportPrintTemplates)
            .values({ ...printSeed, name: templateName, ownerId: adminUser?.id ?? null }).returning();
        }
        await tx.update(workflowDefinitions).set({ printTemplateId: template.id }).where(eq(workflowDefinitions.id, id));
      }
      if (status === 'published') {
        await tx.insert(workflowDefinitionVersions).values({
          definitionId: id, version, name, description, flowData, formId: null, formType, customForm, formSchema: null, tenantId,
        });
      }
    }
  });
  await db.execute(sql`SELECT setval('workflow_definitions_id_seq', GREATEST((SELECT MAX(id) FROM workflow_definitions), 1))`);
  logger.info('  ✔ Workflow definitions seeded (onConflictDoNothing)');

  await db.insert(reportMetrics).overridingSystemValue().values(
    SEED_REPORT_METRICS.map(({ id, tenantId, folderId, code, name, description, type, datasetId, sourceField, formula, aggregate, dimensions, timeField, unit, format, caliber, lifecycleStatus, revision, publishedSnapshot, publishedAt, publishedBy, deprecatedAt, deprecatedBy, deprecationReason }) => ({
      id, tenantId, folderId, ownerId: adminUser?.id ?? null, code, name, description, type, datasetId, sourceField, formula,
      aggregate, dimensions, timeField, unit, format, caliber, lifecycleStatus, revision, publishedSnapshot,
      publishedAt: publishedAt ? new Date(publishedAt) : null,
      publishedBy: publishedBy == null ? null : (adminUser?.id ?? null),
      deprecatedAt: deprecatedAt ? new Date(deprecatedAt) : null, deprecatedBy, deprecationReason,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_metrics_id_seq', GREATEST((SELECT MAX(id) FROM report_metrics), 1))`);

  await db.insert(reportDqRules).overridingSystemValue().values(
    SEED_REPORT_DQ_RULES.map(({ id, tenantId, datasetId, name, type, field, severity, config, cron, timezone, enabled }) => ({
      id, tenantId, datasetId, name, type, field, severity, config, cron, timezone, enabled,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_dq_rules_id_seq', GREATEST((SELECT MAX(id) FROM report_dq_rules), 1))`);

  await db.insert(reportQueryQuotas).overridingSystemValue().values(
    SEED_REPORT_QUERY_QUOTAS.map(({ id, tenantId, scope, userId, maxConcurrent, dailyQueryLimit, dailyRowLimit, dailyByteLimit, dailyCostLimit, resetTimezone, enabled }) => ({
      id, tenantId, scope, userId, maxConcurrent, dailyQueryLimit, dailyRowLimit, dailyByteLimit, dailyCostLimit, resetTimezone, enabled,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_query_quotas_id_seq', GREATEST((SELECT MAX(id) FROM report_query_quotas), 1))`);

  await db.insert(reportSlaRules).overridingSystemValue().values(
    SEED_REPORT_SLA_RULES.map(({ id, tenantId, datasetId, name, type, targetValue, warningValue, windowMinutes, cron, timezone, severity, channels, recipients, webhookUrl, silenceMins, enabled }) => ({
      id, tenantId, datasetId, name, type, targetValue, warningValue, windowMinutes, cron, timezone,
      severity, channels, recipients, webhookUrl, silenceMins, enabled,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_sla_rules_id_seq', GREATEST((SELECT MAX(id) FROM report_sla_rules), 1))`);

  await db.insert(reportAssetTemplates).overridingSystemValue().values(
    SEED_REPORT_ASSET_TEMPLATES.map(({ id, tenantId, folderId, code, name, type, description, content, previewFileId, version, usageCount, status }) => ({
      id, tenantId, folderId, ownerId: adminUser?.id ?? null, code, name, type, description, content, previewFileId, version, usageCount, status,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_asset_templates_id_seq', GREATEST((SELECT MAX(id) FROM report_asset_templates), 1))`);

  await db.insert(reportFillTemplates).overridingSystemValue().values(
    SEED_REPORT_FILL_TEMPLATES.map(({ id, tenantId, folderId, code, name, description, formSchema, publishedSchema, publishedRevision, workflowDefinitionId, needReview, generatedDatasetId, status, revision, publishedAt, publishedBy }) => ({
      id, tenantId, folderId, ownerId: adminUser?.id ?? null, code, name, description, formSchema, publishedSchema, publishedRevision,
      workflowDefinitionId, needReview, generatedDatasetId, status, revision,
      publishedAt: publishedAt ? new Date(publishedAt) : null,
      publishedBy: publishedBy == null ? null : (adminUser?.id ?? null),
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_fill_templates_id_seq', GREATEST((SELECT MAX(id) FROM report_fill_templates), 1))`);
  logger.info('  ✔ Report center seeded');

  // ─── 意见反馈：不预置示例数据（admin id 不固定，硬编码 userId 会触发 FK 失败）──

  // ─── 行为中心：服务端权威事件 Tracking Plan 初始种子（数据来源：@zenith/shared SEED_ANALYTICS_EVENT_META）──
  // 冲突目标为 eventName（业务唯一键），不写 id（由数据库自增），避免覆盖治理侧已运行时调整的字段
  await db.insert(analyticsEventMeta).values(
    SEED_ANALYTICS_EVENT_META.map(({ eventName, displayName, category, description, propertySchema, strictMode }) => ({
      eventName, displayName, category, description, propertySchema, strictMode,
    })),
  ).onConflictDoNothing();
  logger.info('  ✔ Analytics event meta (tracking plan) seeded (onConflictDoNothing)');

  // ─── 行为中心：站点模型初始种子（数据来源：@zenith/shared SEED_ANALYTICS_SITES）──
  await db.insert(analyticsSites).overridingSystemValue().values(
    SEED_ANALYTICS_SITES.map(({ id, tenantId, siteKey, name, appId, allowedOrigins, dailyEventQuota, status, remark }) => ({
      id, tenantId, siteKey, name, appId, allowedOrigins, dailyEventQuota, status, remark,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('analytics_sites_id_seq', GREATEST((SELECT MAX(id) FROM analytics_sites), 1))`);
  logger.info('  ✔ Analytics sites seeded (onConflictDoNothing)');

  // ─── 行为中心：内置用户分群（数据来源：@zenith/shared SEED_ANALYTICS_SEGMENTS）──
  // 名称冲突（用户已手建同名分群）时跳过：全局分群 name 唯一约束 + onConflictDoNothing
  await db.insert(analyticsUserSegments).overridingSystemValue().values(
    SEED_ANALYTICS_SEGMENTS.map(({ id, tenantId, name, description, rules, status }) => ({
      id, tenantId, name, description, rules, status,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('analytics_user_segments_id_seq', GREATEST((SELECT MAX(id) FROM analytics_user_segments), 1))`);
  logger.info('  ✔ Analytics segments seeded (onConflictDoNothing)');

  // ─── CMS：站点 / 模型 / 栏目 / 内容 / 标签 / 友链（数据来源：@zenith/shared SEED_CMS_*）──
  await db.insert(cmsSites).overridingSystemValue().values(
    SEED_CMS_SITES.map(({ id, parentId, name, code, domain, aliasDomains, isDefault, title, keywords, description, logo, favicon, icp, copyright, theme, themeRevision, templateRefsRevision, staticMode, robots, settings, status, sort, remark }) => ({
      id, parentId, name, code, domain, aliasDomains, isDefault, title, keywords, description, logo, favicon, icp, copyright, theme, themeRevision, templateRefsRevision, staticMode, robots, settings, status, sort, remark,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_sites_id_seq', GREATEST((SELECT MAX(id) FROM cms_sites), 1))`);
  await db.insert(cmsSiteInheritances).values(SEED_CMS_SITE_INHERITANCES).onConflictDoNothing();

  await db.insert(cmsModels).overridingSystemValue().values(
    SEED_CMS_MODELS.map(({ id, name, code, description, isSystem, status, sort }) => ({ id, name, code, description, isSystem, status, sort })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_models_id_seq', GREATEST((SELECT MAX(id) FROM cms_models), 1))`);
  const cmsModelFieldRows = SEED_CMS_MODELS.flatMap((m) => m.fields.map(({ id, modelId, name, label, fieldType, required, searchable, showInList, placeholder, defaultValue, optionSource, dictCode, options, sort }) => ({
    id, modelId, name, label, fieldType, required, searchable, showInList, placeholder, defaultValue, optionSource, dictCode, options, sort,
  })));
  if (cmsModelFieldRows.length > 0) {
    // 不指定 target：本表除主键外还有 (model_id, name) 唯一约束，模型字段经后台「先删后插」
    // 重存后 id 会重新分配，只挡 id 冲突会让重复 seed 撞上 name 约束直接抛错、卡死启动
    await db.insert(cmsModelFields).overridingSystemValue().values(cmsModelFieldRows).onConflictDoNothing();
    await db.execute(sql`SELECT setval('cms_model_fields_id_seq', GREATEST((SELECT MAX(id) FROM cms_model_fields), 1))`);
  }

  await db.insert(cmsChannels).overridingSystemValue().values(
    SEED_CMS_CHANNELS.map(({ id, siteId, parentId, modelId, name, code, slug, path, type, linkUrl, listTemplate, detailTemplate, staticMode, detailPathRule, pageSize, pageContent, seoTitle, seoKeywords, seoDescription, image, visible, status, sort, settings }) => ({
      id, siteId, parentId, modelId, name, code, slug, path, type, linkUrl, listTemplate, detailTemplate, staticMode, detailPathRule, pageSize, pageContent, seoTitle, seoKeywords, seoDescription, image, visible, status, sort, settings,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_channels_id_seq', GREATEST((SELECT MAX(id) FROM cms_channels), 1))`);
  await db.insert(cmsSiteUsers).values(
    SEED_CMS_SITES.map((site) => ({ siteId: site.id, userId: cmsEditorId })),
  ).onConflictDoNothing();
  await db.insert(cmsChannelUsers).values(
    SEED_CMS_CHANNELS.map((channel) => ({ channelId: channel.id, userId: cmsEditorId })),
  ).onConflictDoNothing();

  await db.insert(cmsDistributionRules).overridingSystemValue().values(
    SEED_CMS_DISTRIBUTION_RULES.map(({
      id, name, sourceSiteId, sourceChannelId, targetSiteId, targetChannelId, mode,
      conflictStrategy, filters, scheduleCron, nextRunAt, lastRunAt, status, revision, remark,
    }) => ({
      id, name, sourceSiteId, sourceChannelId, targetSiteId, targetChannelId, mode,
      conflictStrategy, filters, scheduleCron,
      nextRunAt: nextRunAt ? new Date(nextRunAt) : null,
      lastRunAt: lastRunAt ? new Date(lastRunAt) : null,
      status, revision, remark,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_distribution_rules_id_seq', GREATEST((SELECT MAX(id) FROM cms_distribution_rules), 1))`);

  await db.insert(cmsTags).overridingSystemValue().values(
    SEED_CMS_TAGS.map(({ id, siteId, name, slug, groupName, contentCount }) => ({ id, siteId, name, slug, groupName, contentCount })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_tags_id_seq', GREATEST((SELECT MAX(id) FROM cms_tags), 1))`);

  await db.insert(cmsContents).overridingSystemValue().values(
    SEED_CMS_CONTENTS.map(({ id, siteId, channelId, modelId, contentType, mediaData, title, subTitle, shortTitle, slug, summary, coverImage, author, editor, source, sourceUrl, isOriginal, body, extend, externalLink, isTop, topWeight, isRecommend, isHot, hasImage, hasVideo, hasAttachment, status, publishedAt, viewCount, sort, seoTitle, seoKeywords, seoDescription, socialImageAlt, twitterCreator, mappingSourceId, distributionRuleId, distributionSourceId, distributionSourceVersion, lockedAt, lockedBy, lockReason }) => ({
      id, siteId, channelId, modelId, contentType, mediaData: mediaData as Record<string, unknown>, title, subTitle, shortTitle, slug, summary, coverImage, author, editor, source, sourceUrl, isOriginal, body, extend, externalLink, isTop, topWeight, isRecommend, isHot, status,
      hasImage: hasImage ?? false, hasVideo: hasVideo ?? false, hasAttachment: hasAttachment ?? false,
      publishedAt: publishedAt ? new Date(publishedAt) : null,
      viewCount, sort, seoTitle, seoKeywords, seoDescription, socialImageAlt, twitterCreator,
      mappingSourceId, distributionRuleId, distributionSourceId, distributionSourceVersion,
      lockedAt: lockedAt ? new Date(lockedAt) : null, lockedBy, lockReason,
      searchVector: contentSearchVector(siteId, { title, seoKeywords, summary, body }, extendSearchTexts(extend)),
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_contents_id_seq', GREATEST((SELECT MAX(id) FROM cms_contents), 1))`);
  const cmsContentTagRows = SEED_CMS_CONTENTS.flatMap((c) => c.tagIds.map((tagId) => ({ contentId: c.id, tagId })));
  if (cmsContentTagRows.length > 0) {
    await db.insert(cmsContentTags).values(cmsContentTagRows).onConflictDoNothing();
  }
  await db.insert(cmsContentChannels).values(SEED_CMS_CONTENT_CHANNELS).onConflictDoNothing();
  await db.insert(cmsContentRelations).values(SEED_CMS_CONTENT_RELATIONS).onConflictDoNothing();
  await db.insert(cmsContentVersions).overridingSystemValue().values(
    SEED_CMS_CONTENT_VERSIONS.map(({ id, contentId, version, title, snapshot, remark }) => ({ id, contentId, version, title, snapshot, remark })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_content_versions_id_seq', GREATEST((SELECT MAX(id) FROM cms_content_versions), 1))`);

  await db.insert(cmsFriendLinkGroups).overridingSystemValue().values(
    SEED_CMS_FRIEND_LINK_GROUPS.map(({ id, siteId, name, code, status, sort, remark }) => ({ id, siteId, name, code, status, sort, remark })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_friend_link_groups_id_seq', GREATEST((SELECT MAX(id) FROM cms_friend_link_groups), 1))`);

  await db.insert(cmsFriendLinks).overridingSystemValue().values(
    SEED_CMS_FRIEND_LINKS.map(({ id, siteId, groupId, name, url, logo, status, sort, remark }) => ({ id, siteId, groupId, name, url, logo, status, sort, remark })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_friend_links_id_seq', GREATEST((SELECT MAX(id) FROM cms_friend_links), 1))`);

  await db.insert(cmsAdSlots).overridingSystemValue().values(
    SEED_CMS_AD_SLOTS.map(({ id, siteId, code, name, remark }) => ({ id, siteId, code, name, remark })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_ad_slots_id_seq', GREATEST((SELECT MAX(id) FROM cms_ad_slots), 1))`);

  await db.insert(cmsAds).overridingSystemValue().values(
    SEED_CMS_ADS.map(({ id, slotId, name, image, linkUrl, sort, status }) => ({ id, slotId, name, image, linkUrl, sort, status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_ads_id_seq', GREATEST((SELECT MAX(id) FROM cms_ads), 1))`);

  await db.insert(cmsAdEvents).overridingSystemValue().values(
    SEED_CMS_AD_EVENTS.map(({ id, siteId, adId, slotId, eventType, occurredAt, visitorHash, ipHash, userAgent, device, referrer, path, memberId }) => ({
      id, siteId, adId, slotId, eventType, occurredAt: new Date(occurredAt), visitorHash, ipHash,
      userAgent, device, referrer, path, memberId, dedupeKey: `seed-ad-event-${id}`,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_ad_events_id_seq', GREATEST((SELECT MAX(id) FROM cms_ad_events), 1))`);

  await db.insert(cmsForms).overridingSystemValue().values(
    SEED_CMS_FORMS.map(({ id, siteId, code, name, fields, successMessage, notifyEmail, captchaProvider, turnstileSiteKey, turnstileSecret, status }) => ({
      id, siteId, code, name, fields, successMessage, notifyEmail, captchaProvider, turnstileSiteKey, turnstileSecret, status,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_forms_id_seq', GREATEST((SELECT MAX(id) FROM cms_forms), 1))`);

  await db.insert(cmsSensitiveWords).overridingSystemValue().values(
    SEED_CMS_SENSITIVE_WORDS.map(({ id, word, replaceWith, status }) => ({ id, word, replaceWith, status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_sensitive_words_id_seq', GREATEST((SELECT MAX(id) FROM cms_sensitive_words), 1))`);

  await db.insert(cmsErrorProneWords).overridingSystemValue().values(
    SEED_CMS_ERROR_PRONE_WORDS.map(({ id, word, correction, status, remark }) => ({ id, word, correction, status, remark })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_error_prone_words_id_seq', GREATEST((SELECT MAX(id) FROM cms_error_prone_words), 1))`);

  await db.insert(cmsInteractions).overridingSystemValue().values(
    SEED_CMS_INTERACTIONS.map(({ id, siteId, code, kind, title, description, status, participantScope, repeatPolicy, resultVisibility, captchaPolicy, turnstileSiteKey, thankYouMessage, responseCount }) => ({
      id, siteId, code, kind, title, description, status, participantScope, repeatPolicy,
      resultVisibility, captchaPolicy, turnstileSiteKey, thankYouMessage, responseCount,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_interactions_id_seq', GREATEST((SELECT MAX(id) FROM cms_interactions), 1))`);
  const interactionQuestionRows = SEED_CMS_INTERACTIONS.flatMap((interaction) => interaction.questions.map(({
    id, interactionId, label, type, required, options, minChoices, maxChoices, sort,
    allowOther, otherLabel, ratingMax, matrixRows, pageNo, visibleWhen,
  }) => ({
    id, interactionId, label, type, required, options: [...options], minChoices, maxChoices, sort,
    allowOther, otherLabel, ratingMax, matrixRows: [...matrixRows], pageNo,
    visibleWhen: visibleWhen ? { ...visibleWhen, values: [...visibleWhen.values] } : null,
  })));
  if (interactionQuestionRows.length > 0) {
    await db.insert(cmsInteractionQuestions).overridingSystemValue().values(interactionQuestionRows).onConflictDoNothing();
    await db.execute(sql`SELECT setval('cms_interaction_questions_id_seq', GREATEST((SELECT MAX(id) FROM cms_interaction_questions), 1))`);
  }
  await db.insert(cmsInteractionResponses).overridingSystemValue().values(
    SEED_CMS_INTERACTION_RESPONSES.map((row) => ({ ...row, createdAt: new Date(row.createdAt) })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_interaction_responses_id_seq', GREATEST((SELECT MAX(id) FROM cms_interaction_responses), 1))`);
  await db.insert(cmsInteractionAnswers).overridingSystemValue().values(
    SEED_CMS_INTERACTION_ANSWERS.map((row) => ({ ...row, value: Array.isArray(row.value) ? [...row.value] : row.value })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_interaction_answers_id_seq', GREATEST((SELECT MAX(id) FROM cms_interaction_answers), 1))`);
  await db.insert(cmsMemberSubscriptions).overridingSystemValue().values(
    SEED_CMS_SUBSCRIPTIONS.map(({ id, memberId, siteId, subjectType, subjectKey, subjectId, subjectLabel, notificationEnabled, active, pointsAwardedAt, createdAt, updatedAt }) => ({
      id, memberId, siteId, subjectType, subjectKey, subjectId, subjectLabel, notificationEnabled,
      active, pointsAwardedAt: pointsAwardedAt ? new Date(pointsAwardedAt) : null,
      createdAt: new Date(createdAt), updatedAt: new Date(updatedAt),
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_member_subscriptions_id_seq', GREATEST((SELECT MAX(id) FROM cms_member_subscriptions), 1))`);

  await db.insert(cmsLinkWords).overridingSystemValue().values(
    SEED_CMS_LINK_WORDS.map(({ id, siteId, keyword, url, maxReplaces, status }) => ({ id, siteId, keyword, url, maxReplaces, status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_link_words_id_seq', GREATEST((SELECT MAX(id) FROM cms_link_words), 1))`);

  await db.insert(cmsComments).overridingSystemValue().values(
    SEED_CMS_COMMENTS.map(({ id, siteId, contentId, memberId, nickname, content, status, riskFlag, ip, userAgent }) => ({ id, siteId, contentId, memberId, nickname, content, status, riskFlag, ip, userAgent })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_comments_id_seq', GREATEST((SELECT MAX(id) FROM cms_comments), 1))`);

  await db.insert(cmsResourceFolders).overridingSystemValue().values(
    SEED_CMS_RESOURCE_FOLDERS.map(({ id, siteId, parentId, name, sort }) => ({ id, siteId, parentId, name, sort })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_resource_folders_id_seq', GREATEST((SELECT MAX(id) FROM cms_resource_folders), 1))`);

  await db.insert(cmsResources).overridingSystemValue().values(
    SEED_CMS_RESOURCES.map(({ id, siteId, folderId, type, name, url, thumbUrl, fileId, ownsFile, size, width, height, mimeType, remark }) => ({ id, siteId, folderId, type, name, url, thumbUrl, fileId, ownsFile, size, width, height, mimeType, remark })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_resources_id_seq', GREATEST((SELECT MAX(id) FROM cms_resources), 1))`);

  // 素材反向引用索引：与内容/栏目等写入路径同源，用同一套提取逻辑保证种子数据与运行时一致
  const cmsResourceRefRows = SEED_CMS_CONTENTS.flatMap((content) =>
    extractCmsResourceRefFields({
      coverImage: content.coverImage,
      body: content.body,
      mediaData: content.mediaData,
      extend: content.extend,
      attachments: content.attachments,
      externalLink: content.externalLink,
      sourceUrl: content.sourceUrl,
    }).map(({ field, resourceId }) => ({
      siteId: content.siteId,
      resourceId,
      ownerType: 'content' as const,
      ownerId: content.id,
      field,
    })));
  if (cmsResourceRefRows.length > 0) {
    await db.insert(cmsResourceRefs).values(cmsResourceRefRows).onConflictDoNothing();
  }

  await db.insert(cmsSearchWords).overridingSystemValue().values(
    SEED_CMS_SEARCH_WORDS.map(({ id, siteId, word, type, groupName, weight, status, remark }) => ({ id, siteId, word, type, groupName, weight, status, remark })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_search_words_id_seq', GREATEST((SELECT MAX(id) FROM cms_search_words), 1))`);

  await db.insert(cmsHotwordGroups).overridingSystemValue().values(
    SEED_CMS_HOTWORD_GROUPS.map(({ id, siteId, name, sort, status }) => ({ id, siteId, name, sort, status })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_hotword_groups_id_seq', GREATEST((SELECT MAX(id) FROM cms_hotword_groups), 1))`);
  await db.insert(cmsHotwords).overridingSystemValue().values(SEED_CMS_HOTWORDS).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_hotwords_id_seq', GREATEST((SELECT MAX(id) FROM cms_hotwords), 1))`);

  await db.insert(cmsCollectRules).overridingSystemValue().values(
    SEED_CMS_COLLECT_RULES.map(({ id, siteId, channelId, name, listUrl, pageStart, pageEnd, listSelector, titleSelector, bodySelector, summarySelector, coverSelector, removeSelectors, autoPublish, localizeImages, maxItems, status, lastRunAt, remark }) => ({
      id, siteId, channelId, name, listUrl, pageStart, pageEnd, listSelector, titleSelector, bodySelector, summarySelector, coverSelector, removeSelectors, autoPublish, localizeImages, maxItems, status,
      lastRunAt: lastRunAt ? new Date(lastRunAt) : null, remark,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_collect_rules_id_seq', GREATEST((SELECT MAX(id) FROM cms_collect_rules), 1))`);
  await db.insert(cmsCollectItems).overridingSystemValue().values(
    SEED_CMS_COLLECT_ITEMS.map(({ id, ruleId, url, title, status, contentId, error }) => ({ id, ruleId, url, title, status, contentId, error })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_collect_items_id_seq', GREATEST((SELECT MAX(id) FROM cms_collect_items), 1))`);

  await db.insert(cmsWidgets).overridingSystemValue().values(
    SEED_CMS_WIDGETS.map((widget) => ({
      id: widget.id,
      siteId: widget.siteId,
      name: widget.name,
      code: widget.code,
      type: widget.type,
      schemaVersion: widget.schemaVersion,
      draftData: widget.draftData,
      publishedData: widget.publishedData,
      publishedName: widget.publishedName,
      draftRevision: widget.draftRevision,
      publishedRevision: widget.publishedRevision,
      status: widget.status,
      defaultRendererKey: widget.defaultRendererKey,
      remark: widget.remark,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_widgets_id_seq', GREATEST((SELECT MAX(id) FROM cms_widgets), 1))`);
  await db.insert(cmsWidgetSourceRefs).overridingSystemValue().values(
    SEED_CMS_WIDGET_SOURCE_REFS.map(({ id, siteId, widgetId, itemId, sourceType, sourceId, createdAt }) => ({
      id, siteId, widgetId, itemId, sourceType, sourceId, createdAt: new Date(createdAt),
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_widget_source_refs_id_seq', GREATEST((SELECT MAX(id) FROM cms_widget_source_refs), 1))`);

  await db.insert(cmsPages).overridingSystemValue().values(
    SEED_CMS_PAGES.map(({ id, siteId, name, slug, path, isHome, blocks, requiresDynamic, seoTitle, seoKeywords, seoDescription, status, remark }) => ({
      id, siteId, name, slug, path, isHome, blocks, requiresDynamic, seoTitle, seoKeywords, seoDescription, status, remark,
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_pages_id_seq', GREATEST((SELECT MAX(id) FROM cms_pages), 1))`);
  await db.insert(cmsPageBlockAcls).overridingSystemValue().values(
    SEED_CMS_PAGE_BLOCK_ACLS.map(({ id, pageId, blockId, subjectType, subjectId, createdAt }) => ({
      id, pageId, blockId, subjectType, subjectId, createdAt: new Date(createdAt),
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_page_block_acls_id_seq', GREATEST((SELECT MAX(id) FROM cms_page_block_acls), 1))`);
  await db.insert(cmsWidgetRefs).overridingSystemValue().values(
    SEED_CMS_WIDGET_REFS.map(({ id, siteId, widgetId, ownerType, ownerId, field, rendererKey, styleProps, createdAt, updatedAt }) => ({
      id, siteId, widgetId, ownerType, ownerId, field, rendererKey, styleProps,
      createdAt: new Date(createdAt), updatedAt: new Date(updatedAt),
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_widget_refs_id_seq', GREATEST((SELECT MAX(id) FROM cms_widget_refs), 1))`);
  const widgetResourceRefs = SEED_CMS_WIDGETS.flatMap((widget) =>
    extractCmsResourceRefFields({
      draftData: widget.draftData,
      publishedData: widget.publishedData,
    }).map(({ field, resourceId }) => ({
      siteId: widget.siteId,
      resourceId,
      ownerType: 'widget' as const,
      ownerId: widget.id,
      field,
    })));
  if (widgetResourceRefs.length > 0) {
    await db.insert(cmsResourceRefs).values(widgetResourceRefs).onConflictDoNothing();
  }

  const seedPublishTaskInput = SEED_CMS_PUBLISH_TASKS[0];
  const [insertedPublishTask] = await db.insert(asyncTasks).values({
    taskType: seedPublishTaskInput.taskType,
    title: seedPublishTaskInput.title,
    status: seedPublishTaskInput.status,
    payload: seedPublishTaskInput.payload,
    totalCount: seedPublishTaskInput.totalCount,
    processedCount: seedPublishTaskInput.processedCount,
    failedCount: seedPublishTaskInput.failedCount,
    progressNote: seedPublishTaskInput.progressNote,
    result: seedPublishTaskInput.result,
    attempts: seedPublishTaskInput.attempts,
    maxAttempts: seedPublishTaskInput.maxAttempts,
    retryDelayMs: 5000,
    startedAt: new Date(seedPublishTaskInput.startedAt),
    completedAt: new Date(seedPublishTaskInput.completedAt),
    createdAt: new Date(seedPublishTaskInput.createdAt),
    idempotencyKey: 'seed:cms-publish-stage3-demo',
  }).onConflictDoNothing().returning({ id: asyncTasks.id });
  const seedPublishTask = insertedPublishTask ?? (await db.select({ id: asyncTasks.id }).from(asyncTasks)
    .where(eq(asyncTasks.idempotencyKey, 'seed:cms-publish-stage3-demo')).limit(1))[0];
  if (!seedPublishTask) throw new Error('CMS 发布演示任务 seed 失败');

  await db.insert(cmsPublishArtifacts).overridingSystemValue().values(
    SEED_CMS_PUBLISH_ARTIFACTS.map(({ id, taskId: _taskId, generatedAt, createdAt, updatedAt: _updatedAt, ...artifact }) => ({
      id,
      ...artifact,
      taskId: seedPublishTask.id,
      generatedAt: new Date(generatedAt),
      createdAt: new Date(createdAt),
    })),
  ).onConflictDoNothing();
  await db.execute(sql`SELECT setval('cms_publish_artifacts_id_seq', GREATEST((SELECT MAX(id) FROM cms_publish_artifacts), 1))`);

  const seedDistributionTaskInput = SEED_CMS_DISTRIBUTION_TASKS[0];
  const [insertedDistributionTask] = await db.insert(asyncTasks).values({
    taskType: seedDistributionTaskInput.taskType,
    title: seedDistributionTaskInput.title,
    status: seedDistributionTaskInput.status,
    payload: seedDistributionTaskInput.payload,
    totalCount: seedDistributionTaskInput.totalCount,
    processedCount: seedDistributionTaskInput.processedCount,
    failedCount: seedDistributionTaskInput.failedCount,
    progressNote: seedDistributionTaskInput.progressNote,
    result: seedDistributionTaskInput.result,
    attempts: seedDistributionTaskInput.attempts,
    maxAttempts: seedDistributionTaskInput.maxAttempts,
    retryDelayMs: 5000,
    startedAt: new Date(seedDistributionTaskInput.startedAt),
    completedAt: new Date(seedDistributionTaskInput.completedAt),
    createdAt: new Date(seedDistributionTaskInput.createdAt),
    idempotencyKey: 'seed:cms-distribution-stage5-demo',
  }).onConflictDoNothing().returning({ id: asyncTasks.id });
  const seedDistributionTask = insertedDistributionTask ?? (await db.select({ id: asyncTasks.id }).from(asyncTasks)
    .where(eq(asyncTasks.idempotencyKey, 'seed:cms-distribution-stage5-demo')).limit(1))[0];
  if (!seedDistributionTask) throw new Error('CMS 分发演示任务 seed 失败');
  await db.insert(asyncTaskItems).values(
    SEED_CMS_DISTRIBUTION_TASK_ITEMS.map((item) => ({
      taskId: seedDistributionTask.id,
      itemKey: item.key,
      label: item.label,
      status: item.status,
      message: item.message,
      data: item.data,
    })),
  ).onConflictDoNothing();

  // Seed the same immutable model/content lifecycle used by application writes.
  await db.transaction(async (tx) => {
    for (const seed of SEED_CMS_MODELS) {
      const [model] = await tx.select().from(cmsModels).where(eq(cmsModels.id, seed.id)).limit(1);
      if (model && !model.publishedVersionId) await captureCmsModelVersion(tx, model.id);
    }
    for (const seed of SEED_CMS_CONTENTS) {
      const [existing] = await tx.select().from(cmsContentWorkingCopies).where(eq(cmsContentWorkingCopies.contentId, seed.id)).limit(1);
      if (existing) continue;
      const [content] = await tx.select().from(cmsContents).where(eq(cmsContents.id, seed.id)).limit(1);
      if (!content) continue;
      const working = await initializeCmsContentWorkingCopy(tx, content);
      const revision = await freezeCmsContentRevision(tx, content, working, 'checkpoint', '初始演示内容完整修订');
      if (content.status === 'published') await approveCmsRevision(tx, revision.id);
      await tx.update(cmsContentWorkingCopies).set({
        editorialStatus: content.status === 'published' ? 'clean' : content.status === 'pending' ? 'pending' : content.status === 'rejected' ? 'rejected' : 'draft',
        submittedRevisionId: content.status === 'pending' ? revision.id : null,
        approvedRevisionId: content.status === 'published' ? revision.id : null,
        publishedRevisionId: content.status === 'published' ? revision.id : null,
      }).where(eq(cmsContentWorkingCopies.contentId, content.id));
      if (content.status === 'pending' || content.status === 'rejected') await tx.update(cmsContents).set({ status: 'draft' }).where(eq(cmsContents.id, content.id));
    }
  });
  logger.info('  ✔ CMS seeded (onConflictDoNothing)');

  // ─── 知识中心（Wiki）────────────────────────────────────────────────────────
  await db.insert(wikiSpaces).overridingSystemValue().values(
    SEED_WIKI_SPACES.map(({ id, name, description, icon, visibility, status, sort, aiSyncEnabled }) => ({
      id, name, description, icon, visibility, status, sort, aiSyncEnabled,
    })),
  ).onConflictDoNothing({ target: wikiSpaces.id });
  await db.execute(sql`SELECT setval('wiki_spaces_id_seq', GREATEST((SELECT MAX(id) FROM wiki_spaces), 1))`);

  await db.insert(wikiSpaceMembers).values(SEED_WIKI_SPACE_MEMBERS).onConflictDoNothing();

  await db.insert(wikiTags).overridingSystemValue().values(
    SEED_WIKI_TAGS.map(({ id, name, color }) => ({ id, name, color })),
  ).onConflictDoNothing({ target: wikiTags.id });
  await db.execute(sql`SELECT setval('wiki_tags_id_seq', GREATEST((SELECT MAX(id) FROM wiki_tags), 1))`);

  await db.insert(wikiTemplates).overridingSystemValue().values(
    SEED_WIKI_TEMPLATES.map(({ id, name, description, content, status, sort }) => ({
      id, name, description, content, status, sort,
    })),
  ).onConflictDoNothing({ target: wikiTemplates.id });
  await db.execute(sql`SELECT setval('wiki_templates_id_seq', GREATEST((SELECT MAX(id) FROM wiki_templates), 1))`);

  await db.insert(wikiDocs).overridingSystemValue().values(
    SEED_WIKI_DOCS.map(({ id, spaceId, parentId, title, summary, content, status, sort, isPinned, ownerId, expireAt, reviewCycleDays, nextReviewAt, isArchived, updatedDaysAgo }) => ({
      id, spaceId, parentId, title, summary, content, status, sort, isPinned,
      ownerId: ownerId ?? null,
      expireAt: expireAt ? new Date(expireAt) : null,
      reviewCycleDays: reviewCycleDays ?? null,
      nextReviewAt: nextReviewAt ? new Date(nextReviewAt) : null,
      isArchived: isArchived ?? false,
      publishedAt: status === 'published' ? new Date() : null,
      updatedAt: updatedDaysAgo ? new Date(Date.now() - updatedDaysAgo * 24 * 60 * 60 * 1000) : new Date(),
    })),
  ).onConflictDoNothing({ target: wikiDocs.id });
  await db.execute(sql`SELECT setval('wiki_docs_id_seq', GREATEST((SELECT MAX(id) FROM wiki_docs), 1))`);

  // v1 版本快照（unique(docId, version) 保证幂等）
  await db.insert(wikiDocVersions).values(
    SEED_WIKI_DOCS.map(({ id, title, content }) => ({
      docId: id, version: 1, title, content, changeNote: '创建文档', authorId: 1,
    })),
  ).onConflictDoNothing();

  await db.insert(wikiDocTags).values(
    SEED_WIKI_DOCS.flatMap(({ id, tagIds }) => tagIds.map((tagId) => ({ docId: id, tagId }))),
  ).onConflictDoNothing();

  await db.insert(wikiComments).overridingSystemValue().values(
    SEED_WIKI_COMMENTS.map(({ id, docId, parentId, content, status, authorId }) => ({
      id, docId, parentId, content, status, authorId,
    })),
  ).onConflictDoNothing({ target: wikiComments.id });
  await db.execute(sql`SELECT setval('wiki_comments_id_seq', GREATEST((SELECT MAX(id) FROM wiki_comments), 1))`);

  // 无结果搜索词演示数据：按关键词去重写入，重复执行不堆积
  for (const log of SEED_WIKI_SEARCH_LOGS) {
    const hit = await db.$count(wikiSearchLogs, eq(wikiSearchLogs.keyword, log.keyword));
    if (hit === 0) {
      await db.insert(wikiSearchLogs).values({ keyword: log.keyword, resultCount: log.resultCount, userId: log.userId });
    }
  }

  logger.info('  ✔ Wiki seeded (onConflictDoNothing)');

  // ─── 短链服务 ────────────────────────────────────────────────────────────────
  await db.insert(shortLinks).overridingSystemValue().values(
    SEED_SHORT_LINKS.map(({ id, code, targetUrl, title, redirectType, status, maxVisits, password, utmSource, utmMedium, utmCampaign, utmTerm, utmContent, bizType, bizRef, remark }) => ({
      id, code, targetUrl, title, redirectType, status, maxVisits, password,
      utmSource, utmMedium, utmCampaign, utmTerm, utmContent, bizType, bizRef, remark,
    })),
  ).onConflictDoNothing({ target: shortLinks.id });
  await db.execute(sql`SELECT setval('short_links_id_seq', GREATEST((SELECT MAX(id) FROM short_links), 1))`);
  logger.info('  ✔ Short links seeded (onConflictDoNothing)');

  // ─── 营销活动 ────────────────────────────────────────────────────────────────
  await db.insert(marketingCampaigns).overridingSystemValue().values(
    SEED_MARKETING_CAMPAIGNS.map(({ id, name, type, status, startAt, endAt, perMemberLimit, dailyPerMemberLimit, landingUrl, description }) => ({
      id, name, type, status,
      startAt: new Date(startAt),
      endAt: new Date(endAt),
      perMemberLimit, dailyPerMemberLimit, landingUrl, description,
    })),
  ).onConflictDoNothing({ target: marketingCampaigns.id });
  await db.execute(sql`SELECT setval('marketing_campaigns_id_seq', GREATEST((SELECT MAX(id) FROM marketing_campaigns), 1))`);

  await db.insert(marketingPrizes).overridingSystemValue().values(
    SEED_MARKETING_PRIZES.map(({ id, campaignId, name, prizeType, points, couponId, stock, totalStock, weight, sort }) => ({
      id, campaignId, name, prizeType, points, couponId, stock, totalStock, weight, sort,
    })),
  ).onConflictDoNothing({ target: marketingPrizes.id });
  await db.execute(sql`SELECT setval('marketing_prizes_id_seq', GREATEST((SELECT MAX(id) FROM marketing_prizes), 1))`);
  logger.info('  ✔ Marketing campaigns seeded (onConflictDoNothing)');

  // ─── IoT 设备管理 ────────────────────────────────────────────────────────────
  await db.insert(iotProducts).overridingSystemValue().values(
    SEED_IOT_PRODUCTS.map(({ id, name, description, validationMode, status }) => ({
      id, name, description, validationMode, status,
    })),
  ).onConflictDoNothing({ target: iotProducts.id });
  await db.execute(sql`SELECT setval('iot_products_id_seq', GREATEST((SELECT MAX(id) FROM iot_products), 1))`);

  await db.insert(iotProductProperties).overridingSystemValue().values(
    SEED_IOT_PRODUCT_PROPERTIES.map(({ id, productId, identifier, name, dataType, accessMode, unit, minValue, maxValue, enumOptions, featured, anomalyEnabled, sort, description }) => ({
      id, productId, identifier, name, dataType, accessMode, unit, minValue, maxValue, enumOptions, featured, anomalyEnabled, sort, description,
    })),
  ).onConflictDoNothing({ target: iotProductProperties.id });
  await db.execute(sql`SELECT setval('iot_product_properties_id_seq', GREATEST((SELECT MAX(id) FROM iot_product_properties), 1))`);

  await db.insert(iotProductServices).overridingSystemValue().values(
    SEED_IOT_PRODUCT_SERVICES.map(({ id, productId, identifier, name, params, danger, sort, description }) => ({
      id, productId, identifier, name, params, danger, sort, description,
    })),
  ).onConflictDoNothing({ target: iotProductServices.id });
  await db.execute(sql`SELECT setval('iot_product_services_id_seq', GREATEST((SELECT MAX(id) FROM iot_product_services), 1))`);

  await db.insert(iotProductEvents).overridingSystemValue().values(
    SEED_IOT_PRODUCT_EVENTS.map(({ id, productId, identifier, name, level, params, sort, description }) => ({
      id, productId, identifier, name, level, params, sort, description,
    })),
  ).onConflictDoNothing({ target: iotProductEvents.id });
  await db.execute(sql`SELECT setval('iot_product_events_id_seq', GREATEST((SELECT MAX(id) FROM iot_product_events), 1))`);

  const insertedIotDevices = await db.insert(iotDevices).overridingSystemValue().values(
    SEED_IOT_DEVICES.map(({ id, sn, secret, productId, name, status, nodeType, gatewayId, latitude, longitude, address, firmwareVersion, activatedAt, lastSeenAt, remark }) => ({
      id, sn, secret, productId, name, status, nodeType, gatewayId, latitude, longitude, address, firmwareVersion,
      activatedAt: activatedAt ? new Date(activatedAt) : null,
      lastSeenAt: lastSeenAt ? new Date(lastSeenAt) : null,
      remark,
    })),
  ).onConflictDoNothing({ target: iotDevices.id }).returning({ id: iotDevices.id });
  await db.execute(sql`SELECT setval('iot_devices_id_seq', GREATEST((SELECT MAX(id) FROM iot_devices), 1))`);

  // 设备影子：reported 快照与初始离线标记（已存在的不覆盖）
  await db.insert(iotDeviceState).values(
    SEED_IOT_DEVICES.map((d) => ({
      deviceId: d.id,
      reported: d.reported ?? {},
      reportedAt: d.lastSeenAt ? new Date(d.lastSeenAt) : null,
      desired: d.desired ?? {},
      online: false,
    })),
  ).onConflictDoNothing({ target: iotDeviceState.deviceId });

  // 设备分组与成员
  await db.insert(iotDeviceGroups).overridingSystemValue().values(
    SEED_IOT_DEVICE_GROUPS.map(({ id, name, description }) => ({ id, name, description })),
  ).onConflictDoNothing({ target: iotDeviceGroups.id });
  await db.execute(sql`SELECT setval('iot_device_groups_id_seq', GREATEST((SELECT MAX(id) FROM iot_device_groups), 1))`);
  await db.insert(iotDeviceGroupMembers).values(
    SEED_IOT_DEVICE_GROUPS.flatMap((g) => (g.deviceIds ?? []).map((deviceId) => ({ groupId: g.id, deviceId }))),
  ).onConflictDoNothing();

  // 告警规则与演示告警记录
  await db.insert(iotAlarmRules).overridingSystemValue().values(
    SEED_IOT_ALARM_RULES.map(({ id, name, productId, deviceId, ruleType, propertyIdentifier, operator, threshold, consecutiveCount, offlineMinutes, eventIdentifier, level, notifyUserIds, escalateAfterMinutes, escalateUserIds, status }) => ({
      id, name, productId, deviceId, ruleType, propertyIdentifier, operator, threshold,
      consecutiveCount, offlineMinutes, eventIdentifier, level, notifyUserIds,
      escalateAfterMinutes, escalateUserIds, status,
    })),
  ).onConflictDoNothing({ target: iotAlarmRules.id });
  await db.execute(sql`SELECT setval('iot_alarm_rules_id_seq', GREATEST((SELECT MAX(id) FROM iot_alarm_rules), 1))`);

  await db.insert(iotAlarms).overridingSystemValue().values(
    SEED_IOT_ALARMS.map(({ id, ruleId, ruleName, deviceId, ruleType, level, status, message, context, firedAt, acknowledgedAt, acknowledgedBy, escalatedAt, resolvedAt, resolvedBy, resolveNote }) => ({
      id, ruleId, ruleName, deviceId, ruleType, level, status, message, context,
      firedAt: new Date(firedAt),
      acknowledgedAt: acknowledgedAt ? new Date(acknowledgedAt) : null,
      acknowledgedBy: acknowledgedBy ?? null,
      escalatedAt: escalatedAt ? new Date(escalatedAt) : null,
      resolvedAt: resolvedAt ? new Date(resolvedAt) : null,
      resolvedBy: resolvedBy ?? null,
      resolveNote: resolveNote ?? null,
    })),
  ).onConflictDoNothing({ target: iotAlarms.id });
  await db.execute(sql`SELECT setval('iot_alarms_id_seq', GREATEST((SELECT MAX(id) FROM iot_alarms), 1))`);

  await db.insert(iotDeviceEvents).overridingSystemValue().values(
    SEED_IOT_DEVICE_EVENTS.map(({ id, deviceId, kind, identifier, name, level, payload, reportedAt }) => ({
      id, deviceId, kind, identifier, name, level, payload, reportedAt: new Date(reportedAt),
    })),
  ).onConflictDoNothing({ target: iotDeviceEvents.id });
  await db.execute(sql`SELECT setval('iot_device_events_id_seq', GREATEST((SELECT MAX(id) FROM iot_device_events), 1))`);

  // 首次 seed 时为 1 号演示设备生成近 24 小时遥测曲线（半小时一点，温度日周期 + 湿度反相）
  if (insertedIotDevices.some((d) => d.id === 1)) {
    const now = Date.now();
    const points = Array.from({ length: 48 }, (_, i) => {
      const reportedAt = new Date(now - (47 - i) * 30 * 60 * 1000);
      const hour = reportedAt.getHours() + reportedAt.getMinutes() / 60;
      const phase = Math.sin(((hour - 14) / 24) * Math.PI * 2);
      return {
        deviceId: 1,
        metrics: {
          temperature: Math.round((24 + phase * 3 + (Math.random() - 0.5)) * 10) / 10,
          humidity: Math.round(50 - phase * 8 + (Math.random() - 0.5) * 4),
        },
        reportedAt,
      };
    });
    // 遥测明细是日分区表：迁移只预建迁移当日前后的分区，seed 与迁移间隔较久时需先补齐
    await ensureIotTelemetryPartitionsFor(points.map((p) => p.reportedAt));
    await db.insert(iotTelemetry).values(points);
  }
  // 场景联动（演示：高温通知管理员）
  await db.insert(iotAutomations).overridingSystemValue().values(
    SEED_IOT_AUTOMATIONS.map(({ id, name, productId, deviceId, triggerType, propertyIdentifier, operator, threshold, eventIdentifier, decisionRuleKey, cooldownSeconds, actions, status }) => ({
      id, name, productId, deviceId, triggerType, propertyIdentifier, operator, threshold,
      eventIdentifier, decisionRuleKey, cooldownSeconds, actions, status,
    })),
  ).onConflictDoNothing({ target: iotAutomations.id });
  await db.execute(sql`SELECT setval('iot_automations_id_seq', GREATEST((SELECT MAX(id) FROM iot_automations), 1))`);

  // 数据流转（演示规则默认禁用：示例目的地不可达）
  await db.insert(iotForwardRules).overridingSystemValue().values(
    SEED_IOT_FORWARD_RULES.map(({ id, name, source, productId, groupId, url, hasSecret, headers, status }) => ({
      id, name, source, productId, groupId, url,
      secret: hasSecret ? 'demo-forward-secret-0001' : null,
      headers, status,
    })),
  ).onConflictDoNothing({ target: iotForwardRules.id });
  await db.execute(sql`SELECT setval('iot_forward_rules_id_seq', GREATEST((SELECT MAX(id) FROM iot_forward_rules), 1))`);

  // 设备运行日志（演示数据）
  await db.insert(iotDeviceLogs).overridingSystemValue().values(
    SEED_IOT_DEVICE_LOGS.map(({ id, deviceId, level, tag, content, reportedAt }) => ({
      id, deviceId, level, tag, content, reportedAt: new Date(reportedAt),
    })),
  ).onConflictDoNothing({ target: iotDeviceLogs.id });
  await db.execute(sql`SELECT setval('iot_device_logs_id_seq', GREATEST((SELECT MAX(id) FROM iot_device_logs), 1))`);

  // 设备计划任务（演示）
  await db.insert(iotSchedules).overridingSystemValue().values(
    SEED_IOT_SCHEDULES.map(({ id, name, scheduleType, cronExpression, runAt, productId, groupId, deviceId, actionType, service, params, desired, status }) => ({
      id, name, scheduleType, cronExpression,
      runAt: runAt ? new Date(runAt) : null,
      productId, groupId, deviceId, actionType, service, params, desired, status,
    })),
  ).onConflictDoNothing({ target: iotSchedules.id });
  await db.execute(sql`SELECT setval('iot_schedules_id_seq', GREATEST((SELECT MAX(id) FROM iot_schedules), 1))`);

  await db.insert(iotScheduleRuns).overridingSystemValue().values(
    SEED_IOT_SCHEDULE_RUNS.map(({ id, scheduleId, scheduleName, deviceCount, successCount, failedCount, errors, createdAt }) => ({
      id, scheduleId, scheduleName, deviceCount, successCount, failedCount, errors, createdAt: new Date(createdAt),
    })),
  ).onConflictDoNothing({ target: iotScheduleRuns.id });
  await db.execute(sql`SELECT setval('iot_schedule_runs_id_seq', GREATEST((SELECT MAX(id) FROM iot_schedule_runs), 1))`);

  // 维护窗口（演示）
  await db.insert(iotMaintenanceWindows).overridingSystemValue().values(
    SEED_IOT_MAINTENANCE_WINDOWS.map(({ id, name, productId, groupId, deviceId, startAt, endAt, reason }) => ({
      id, name, productId, groupId, deviceId,
      startAt: new Date(startAt), endAt: new Date(endAt), reason,
    })),
  ).onConflictDoNothing({ target: iotMaintenanceWindows.id });
  await db.execute(sql`SELECT setval('iot_maintenance_windows_id_seq', GREATEST((SELECT MAX(id) FROM iot_maintenance_windows), 1))`);

  // 动态注册白名单（演示）
  await db.insert(iotDeviceWhitelist).overridingSystemValue().values(
    SEED_IOT_WHITELIST.map(({ id, productId, sn, used, remark }) => ({ id, productId, sn, used, remark })),
  ).onConflictDoNothing({ target: iotDeviceWhitelist.id });
  await db.execute(sql`SELECT setval('iot_device_whitelist_id_seq', GREATEST((SELECT MAX(id) FROM iot_device_whitelist), 1))`);

  logger.info('  ✔ IoT products/devices/model/alarms seeded (onConflictDoNothing)');

}

try {
  await seed();
} catch (err) {
  logger.error('Seed failed:', err);
  process.exit(1);
}
