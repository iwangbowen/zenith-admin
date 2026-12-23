import {
  mpAccounts,
  mpTags,
  mpFans,
  mpMessages,
  mpAutoReplies,
  mpMenus,
  mpMaterials,
  mpDrafts,
  mpMessageTemplates,
  mpBroadcasts,
  mpQrcodes,
  mpKfAccounts,
  mpKfSessions,
  mpKfSessionEvents,
  mpKfRoutingConfigs,
  mpConditionalMenus,
} from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import {
  SEED_MP_ACCOUNTS,
  SEED_MP_TAGS,
  SEED_MP_FANS,
  SEED_MP_MESSAGES,
  SEED_MP_AUTO_REPLIES,
  SEED_MP_MENUS,
  SEED_MP_MATERIALS,
  SEED_MP_DRAFTS,
  SEED_MP_MESSAGE_TEMPLATES,
  SEED_MP_BROADCASTS,
  SEED_MP_QRCODES,
  SEED_MP_KF_ACCOUNTS,
  SEED_MP_KF_ROUTING_CONFIGS,
  SEED_MP_KF_SESSIONS,
  SEED_MP_KF_SESSION_EVENTS,
  SEED_MP_CONDITIONAL_MENUS,
} from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedMp(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 公众号账号示例数据（数据来源：@zenith/shared SEED_MP_ACCOUNTS）──────────────
  await db
    .insert(mpAccounts)
    .overridingSystemValue()
    .values(
      SEED_MP_ACCOUNTS.map(
        ({
          id,
          name,
          account,
          appId,
          appSecret,
          token,
          encodingAesKey,
          encryptMode,
          type,
          qrCodeUrl,
          isDefault,
          autoCreateMember,
          status,
          remark,
        }) => ({
          id,
          name,
          account,
          appId,
          appSecret,
          token,
          encodingAesKey,
          encryptMode,
          type,
          qrCodeUrl,
          isDefault,
          autoCreateMember,
          status,
          remark,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_accounts_id_seq', GREATEST((SELECT MAX(id) FROM mp_accounts), 1))`);
  logger.info('  ✔ MP accounts seeded (onConflictDoNothing)');

  // ─── 公众号标签示例数据（数据来源：@zenith/shared SEED_MP_TAGS）──────────────────
  await db
    .insert(mpTags)
    .overridingSystemValue()
    .values(
      SEED_MP_TAGS.map(({ id, accountId, wechatTagId, name, fansCount }) => ({
        id,
        accountId,
        wechatTagId,
        name,
        fansCount,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_tags_id_seq', GREATEST((SELECT MAX(id) FROM mp_tags), 1))`);
  logger.info('  ✔ MP tags seeded (onConflictDoNothing)');

  // ─── 公众号粉丝示例数据（数据来源：@zenith/shared SEED_MP_FANS）──────────────────
  await db
    .insert(mpFans)
    .overridingSystemValue()
    .values(
      SEED_MP_FANS.map(
        ({
          id,
          accountId,
          openid,
          nickname,
          avatar,
          sex,
          country,
          province,
          city,
          language,
          subscribe,
          remark,
          tagIds,
        }) => ({
          id,
          accountId,
          openid,
          nickname,
          avatar,
          sex,
          country,
          province,
          city,
          language,
          subscribe,
          remark,
          tagIds,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_fans_id_seq', GREATEST((SELECT MAX(id) FROM mp_fans), 1))`);
  logger.info('  ✔ MP fans seeded (onConflictDoNothing)');

  // ─── 公众号消息示例数据（数据来源：@zenith/shared SEED_MP_MESSAGES）──────────────
  await db
    .insert(mpMessages)
    .overridingSystemValue()
    .values(
      SEED_MP_MESSAGES.map(
        ({
          id,
          accountId,
          openid,
          direction,
          msgType,
          content,
          mediaId,
          mediaUrl,
          event,
          msgId,
          status,
          createdAt,
        }) => ({
          id,
          accountId,
          openid,
          direction,
          msgType,
          content,
          mediaId,
          mediaUrl,
          event,
          msgId,
          status,
          createdAt: new Date(createdAt),
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_messages_id_seq', GREATEST((SELECT MAX(id) FROM mp_messages), 1))`);
  logger.info('  ✔ MP messages seeded (onConflictDoNothing)');

  // ─── 公众号自动回复 / 自定义菜单示例数据 ────────────────────────────────────────
  await db
    .insert(mpAutoReplies)
    .overridingSystemValue()
    .values(
      SEED_MP_AUTO_REPLIES.map(
        ({
          id,
          accountId,
          replyType,
          keyword,
          matchType,
          contentType,
          content,
          mediaId,
          newsArticles,
          transferToKf,
          status,
          sort,
        }) => ({
          id,
          accountId,
          replyType,
          keyword,
          matchType,
          contentType,
          content,
          mediaId,
          newsArticles,
          transferToKf,
          status,
          sort,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_auto_replies_id_seq', GREATEST((SELECT MAX(id) FROM mp_auto_replies), 1))`);
  logger.info('  ✔ MP auto-replies seeded (onConflictDoNothing)');

  await db
    .insert(mpMenus)
    .overridingSystemValue()
    .values(SEED_MP_MENUS.map(({ id, accountId, buttons, status }) => ({ id, accountId, buttons, status })))
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_menus_id_seq', GREATEST((SELECT MAX(id) FROM mp_menus), 1))`);
  logger.info('  ✔ MP menus seeded (onConflictDoNothing)');

  // ─── 公众号素材 / 图文草稿 / 模板消息示例数据 ────────────────────────────────────
  await db
    .insert(mpMaterials)
    .overridingSystemValue()
    .values(
      SEED_MP_MATERIALS.map(({ id, accountId, type, name, wechatMediaId, url, fileSize }) => ({
        id,
        accountId,
        type,
        name,
        wechatMediaId,
        url,
        fileSize,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_materials_id_seq', GREATEST((SELECT MAX(id) FROM mp_materials), 1))`);
  logger.info('  ✔ MP materials seeded (onConflictDoNothing)');

  await db
    .insert(mpDrafts)
    .overridingSystemValue()
    .values(
      SEED_MP_DRAFTS.map(({ id, accountId, title, articles, status }) => ({ id, accountId, title, articles, status })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_drafts_id_seq', GREATEST((SELECT MAX(id) FROM mp_drafts), 1))`);
  logger.info('  ✔ MP drafts seeded (onConflictDoNothing)');

  await db
    .insert(mpMessageTemplates)
    .overridingSystemValue()
    .values(
      SEED_MP_MESSAGE_TEMPLATES.map(({ id, accountId, templateId, title, content, example }) => ({
        id,
        accountId,
        templateId,
        title,
        content,
        example,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('mp_message_templates_id_seq', GREATEST((SELECT MAX(id) FROM mp_message_templates), 1))`,
  );
  logger.info('  ✔ MP message templates seeded (onConflictDoNothing)');

  // ─── 公众号群发 / 带参二维码示例数据（数据来源：@zenith/shared）─────────────────────
  await db
    .insert(mpBroadcasts)
    .overridingSystemValue()
    .values(
      SEED_MP_BROADCASTS.map(({ id, accountId, msgType, target, tagId, content, mediaId, status }) => ({
        id,
        accountId,
        msgType,
        target,
        tagId,
        content,
        mediaId,
        status,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_broadcasts_id_seq', GREATEST((SELECT MAX(id) FROM mp_broadcasts), 1))`);
  logger.info('  ✔ MP broadcasts seeded (onConflictDoNothing)');

  await db
    .insert(mpQrcodes)
    .overridingSystemValue()
    .values(
      SEED_MP_QRCODES.map(
        ({ id, accountId, type, sceneStr, name, ticket, url, expireSeconds, scanCount, rewardPoints }) => ({
          id,
          accountId,
          type,
          sceneStr,
          name,
          ticket,
          url,
          expireSeconds,
          scanCount,
          rewardPoints,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_qrcodes_id_seq', GREATEST((SELECT MAX(id) FROM mp_qrcodes), 1))`);
  logger.info('  ✔ MP qrcodes seeded (onConflictDoNothing)');

  await db
    .insert(mpKfAccounts)
    .overridingSystemValue()
    .values(
      SEED_MP_KF_ACCOUNTS.map(
        ({ id, accountId, kfAccount, nickname, avatar, kfId, inviteStatus, inviteWx, status }) => ({
          id,
          accountId,
          kfAccount,
          nickname,
          avatar,
          kfId,
          inviteStatus,
          inviteWx,
          status,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_kf_accounts_id_seq', GREATEST((SELECT MAX(id) FROM mp_kf_accounts), 1))`);
  logger.info('  ✔ MP kf accounts seeded (onConflictDoNothing)');

  // 多客服路由配置 + 会话状态机 + 事件流水（时间取 now，避免被超时任务立即清理）
  await db
    .insert(mpKfRoutingConfigs)
    .values(SEED_MP_KF_ROUTING_CONFIGS.map((c) => ({ ...c })))
    .onConflictDoNothing();
  const mpKfNow = new Date();
  await db
    .insert(mpKfSessions)
    .overridingSystemValue()
    .values(
      SEED_MP_KF_SESSIONS.map((s) => ({
        id: s.id,
        accountId: s.accountId,
        openid: s.openid,
        kfId: s.kfId,
        status: s.status,
        unreadCount: s.unreadCount,
        source: s.source,
        closeReason: s.closeReason,
        lastMsgAt: mpKfNow,
        lastFanMsgAt: mpKfNow,
        lastKfMsgAt: s.kfId ? mpKfNow : null,
        waitingSince: s.status === 'waiting' ? mpKfNow : null,
        acceptedAt: s.status === 'waiting' ? null : mpKfNow,
        closedAt: s.status === 'closed' ? mpKfNow : null,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('mp_kf_sessions_id_seq', GREATEST((SELECT MAX(id) FROM mp_kf_sessions), 1))`);
  await db
    .insert(mpKfSessionEvents)
    .overridingSystemValue()
    .values(
      SEED_MP_KF_SESSION_EVENTS.map((e) => ({
        id: e.id,
        sessionId: e.sessionId,
        accountId: e.accountId,
        type: e.type,
        fromKfId: e.fromKfId,
        toKfId: e.toKfId,
        detail: e.detail,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('mp_kf_session_events_id_seq', GREATEST((SELECT MAX(id) FROM mp_kf_session_events), 1))`,
  );
  logger.info('  ✔ MP kf sessions seeded (onConflictDoNothing)');

  await db
    .insert(mpConditionalMenus)
    .overridingSystemValue()
    .values(
      SEED_MP_CONDITIONAL_MENUS.map((m) => ({
        id: m.id,
        accountId: m.accountId,
        name: m.name,
        buttons: m.buttons,
        matchRule: m.matchRule as Record<string, string>,
        status: m.status,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('mp_conditional_menus_id_seq', GREATEST((SELECT MAX(id) FROM mp_conditional_menus), 1))`,
  );
  logger.info('  ✔ MP conditional menus seeded (onConflictDoNothing)');
}
