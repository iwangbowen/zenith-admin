import { SEED_INAPP_TEMPLATES } from '@zenith/shared/seed';
import { inAppTemplates } from '../schema';
import { emailTemplates, smsConfigs, smsTemplates } from '../schema';
import logger from '../../lib/logger';
import { SEED_EMAIL_TEMPLATES, SEED_SMS_TEMPLATES } from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedTemplates(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 邮件模板示例数据（数据来源：@zenith/shared SEED_EMAIL_TEMPLATES）─────────────────────────
  await db
    .insert(emailTemplates)
    .values(
      SEED_EMAIL_TEMPLATES.map(({ name, code, subject, content, variables, status, remark }) => ({
        name,
        code,
        subject,
        content,
        variables,
        status,
        remark,
      })),
    )
    .onConflictDoNothing();
  logger.info('  ✔ Email templates seeded (onConflictDoNothing)');

  // ─── 短信模板示例数据（数据来源：@zenith/shared SEED_SMS_TEMPLATES）──────────────────────
  await db
    .insert(smsTemplates)
    .values(
      SEED_SMS_TEMPLATES.map(
        ({ name, code, templateCode, signName, content, variables, provider, status, remark }) => ({
          name,
          code,
          templateCode,
          signName,
          content,
          variables,
          provider,
          status,
          remark,
        }),
      ),
    )
    .onConflictDoNothing();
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
}

export async function seedInAppTemplates(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 站内信模板示例数据（数据来源：@zenith/shared SEED_INAPP_TEMPLATES）─────────────────────
  await db
    .insert(inAppTemplates)
    .values(
      SEED_INAPP_TEMPLATES.map(({ name, code, title, content, type, variables, status, remark }) => ({
        name,
        code,
        title,
        content,
        type,
        variables,
        status,
        remark,
      })),
    )
    .onConflictDoNothing();
  logger.info('  ✔ In-app templates seeded (onConflictDoNothing)');
}
