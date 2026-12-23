import { users, channels, channelQuickReplies } from '../schema';
import { hashPassword } from '../../lib/password';
import { and, eq, isNull } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_CHANNELS, SEED_CHANNEL_QUICK_REPLIES } from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedAdminUsers(db: SeedContext['db']): Promise<number> {
  // ─── 1. 管理员账号 ─────────────────────────────────────────────────────────
  // 注意：tenant_id 为 NULL 时复合唯一约束 (tenant_id, username) 不生效（NULL != NULL），
  // 必须先查询是否已存在，再决定是否插入，避免重复创建。
  // 首位管理员是审计链路的起点，本身允许 created_by/updated_by 为 NULL。
  const existingAdmin = await db
    .select({ id: users.id })
    .from(users)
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
    const existing = await db.select({ id: channels.id }).from(channels).where(eq(channels.code, ch.code)).limit(1);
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
    await db.insert(channelQuickReplies).values(
      SEED_CHANNEL_QUICK_REPLIES.map((q) => ({
        channelId: q.channelId,
        title: q.title,
        content: q.content,
        sort: q.sort,
      })),
    );
    logger.info('  ✔ Channel quick replies seeded');
  }

  const [adminRow] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.username, 'admin'), isNull(users.tenantId)))
    .limit(1);
  if (!adminRow) throw new Error('Admin user not found after seeding');
  return adminRow.id;
}
