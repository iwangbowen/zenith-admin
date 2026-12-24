import { db } from './index';
import { withSystemDbScope } from './scope';
import logger from '../lib/logger';
import { runAsUser } from '../lib/audit-context';
import { seedNumbering } from './seed-numbering';
import { seedAdminUsers } from './seed/admin';
import type { SeedContext } from './seed/context';
import { seedMenus } from './seed/menus';
import { seedRoles } from './seed/roles';
import { seedOrganization } from './seed/organization';
import { seedDicts } from './seed/dicts';
import { seedJobs } from './seed/jobs';
import { seedOpenPlatform } from './seed/open-platform';
import { seedRegions } from './seed/regions';
import { seedTenants } from './seed/tenants';
import { seedTemplates, seedInAppTemplates } from './seed/templates';
import { seedMp } from './seed/mp';
import { seedAiPromptTemplates } from './seed/ai';
import { seedPaymentConfigs } from './seed/payment';
import { seedSystemConfigs } from './seed/configs';
import { seedMemberConfigs } from './seed/member';
import { seedWorkflow } from './seed/workflow';
import { seedDemoMember } from './seed/member-demo';
import { seedReport } from './seed/report';
import { seedAnalytics } from './seed/analytics';
import { seedCms } from './seed/cms';
import { seedWiki } from './seed/wiki';
import { seedShortLinks } from './seed/short-links';
import { seedMarketing } from './seed/marketing';
import { seedIot } from './seed/iot';

/**
 * 种子数据初始化脚本
 * - 使用 ON CONFLICT DO NOTHING 策略，可安全重复执行
 * - 不会覆盖已有数据，只补充缺失的种子记录
 * 实现按编号分节拆分于 db/seed/ 同目录子文件，本文件仅负责编排（执行顺序与原单文件一致）。
 */
async function seed() {
  await withSystemDbScope('seed', async () => {
    logger.info('🌱 Seeding database...');

    const adminId = await seedAdminUsers(db);
    const ctx: SeedContext = { db, adminId, adminUser: undefined, cmsEditorId: undefined };

    // 后续所有 seed 写入均以管理员身份执行，由 db Proxy 自动注入
    // created_by / updated_by = adminId
    await runAsUser(adminId, () => seedRest(ctx));

    logger.info('🎉 Seed complete.');
  });
  process.exit(0);
}

async function seedRest(ctx: SeedContext) {
  await seedNumbering();
  await seedMenus(ctx);
  await seedRoles(ctx);
  await seedOrganization(ctx);
  await seedDicts(ctx);
  await seedJobs(ctx);
  await seedOpenPlatform(ctx);
  await seedRegions(ctx);
  await seedTenants(ctx);
  await seedTemplates(ctx);
  await seedMp(ctx);
  await seedInAppTemplates(ctx);
  await seedAiPromptTemplates(ctx);
  await seedPaymentConfigs(ctx);
  await seedSystemConfigs(ctx);
  await seedMemberConfigs(ctx);
  await seedWorkflow(ctx);
  await seedDemoMember(ctx);
  await seedReport(ctx);
  await seedAnalytics(ctx);
  await seedCms(ctx);
  await seedWiki(ctx);
  await seedShortLinks(ctx);
  await seedMarketing(ctx);
  await seedIot(ctx);
}

try {
  await seed();
} catch (err) {
  logger.error('Seed failed:', err);
  process.exit(1);
}
