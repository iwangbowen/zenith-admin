import { eq, and, asc, sql } from 'drizzle-orm';
import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { mpFans, members, memberPointAccounts, memberWallets, memberLevels } from '../../db/schema';
import type { MpFanRow } from '../../db/schema';
import { tenantScope, currentCreateTenantId, exactTenantCondition } from '../../lib/tenant';
import type { DbTransaction } from '../../db/types';
import { mapMpFan } from './mp-fan.service';

async function getFanScoped(fanId: number): Promise<MpFanRow> {
  return requireFirstRow(
    db
      .select()
      .from(mpFans)
      .where(and(eq(mpFans.id, fanId), tenantScope(mpFans)))
      .limit(1),
    '粉丝不存在',
  );
}

async function defaultMemberLevelId(tenantId: number | null): Promise<number | null> {
  const [lv] = await db
    .select({ id: memberLevels.id })
    .from(memberLevels)
    .where(and(eq(memberLevels.status, 'enabled'), exactTenantCondition(memberLevels.tenantId, tenantId)))
    .orderBy(asc(memberLevels.level))
    .limit(1);
  return lv?.id ?? null;
}

/** 在事务内创建会员并初始化积分/钱包账户，返回会员 id。 */
async function insertMember(
  tx: DbTransaction,
  data: { nickname: string; avatar: string | null; tenantId: number | null },
): Promise<number> {
  const levelId = await defaultMemberLevelId(data.tenantId);
  const [member] = await tx
    .insert(members)
    .values({
      nickname: data.nickname || '微信用户',
      avatar: data.avatar,
      status: 'active',
      levelId,
      registerSource: 'wechat_mp',
      tenantId: data.tenantId,
    })
    .returning();
  await tx.insert(memberPointAccounts).values({ memberId: member.id });
  await tx.insert(memberWallets).values({ memberId: member.id });
  return member.id;
}

/** 由粉丝创建并绑定一个新会员（管理端「创建会员」）。绑定条件更新防并发双建孤儿会员：建会员与回填同事务，回填失败整体回滚。 */
export async function createMemberForFan(fanId: number) {
  const fan = await getFanScoped(fanId);
  if (fan.memberId) throw new HTTPException(400, { message: '该粉丝已绑定会员' });
  const tenantId = fan.tenantId ?? currentCreateTenantId();
  const updated = await db.transaction(async (tx) => {
    const memberId = await insertMember(tx, { nickname: fan.nickname ?? '', avatar: fan.avatar ?? null, tenantId });
    const [f] = await tx
      .update(mpFans)
      .set({ memberId })
      .where(and(eq(mpFans.id, fanId), sql`${mpFans.memberId} is null`))
      .returning();
    if (!f) throw new HTTPException(400, { message: '该粉丝已绑定会员' });
    return f;
  });
  return mapMpFan(updated);
}

/** 绑定到已有会员（已绑定其他会员时拒绝静默覆盖，须先解绑） */
export async function bindFanToMember(fanId: number, memberId: number) {
  const fan = await getFanScoped(fanId);
  if (fan.memberId && fan.memberId !== memberId) {
    throw new HTTPException(400, { message: '该粉丝已绑定其他会员，请先解绑后再绑定' });
  }
  const [member] = await db
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.id, memberId), tenantScope(members)))
    .limit(1);
  requireRow(member, '会员不存在');
  const [f] = await db.update(mpFans).set({ memberId }).where(eq(mpFans.id, fanId)).returning();
  return mapMpFan(f);
}

export async function unbindFanMember(fanId: number) {
  await getFanScoped(fanId);
  const [f] = await db.update(mpFans).set({ memberId: null }).where(eq(mpFans.id, fanId)).returning();
  return mapMpFan(f);
}

/**
 * 同步粉丝订阅状态（公开回调 subscribe/unsubscribe 调用，无登录上下文）。
 * 关注时 upsert 粉丝行并记录事件时间；取关时仅更新状态（不清除关注时间）。
 */
export async function syncFanSubscribeState(
  accountId: number,
  tenantId: number | null,
  openid: string,
  subscribe: 'subscribed' | 'unsubscribed',
  at: Date,
): Promise<void> {
  await db
    .insert(mpFans)
    .values({
      accountId,
      openid,
      subscribe,
      subscribeTime: subscribe === 'subscribed' ? at : null,
      tenantId,
    })
    .onConflictDoUpdate({
      target: [mpFans.accountId, mpFans.openid],
      set: subscribe === 'subscribed' ? { subscribe, subscribeTime: at } : { subscribe },
    });
}

/**
 * 关注事件「自动注册会员」（公开回调调用，无登录上下文，tenantId 由账号传入）。
 * 先 upsert 粉丝，再为未绑定会员的粉丝创建并绑定会员。非阻塞、幂等。
 */
export async function autoCreateMemberOnSubscribe(
  accountId: number,
  tenantId: number | null,
  openid: string,
  info?: { nickname?: string | null; avatar?: string | null; unionid?: string | null },
): Promise<void> {
  await db
    .insert(mpFans)
    .values({
      accountId,
      openid,
      nickname: info?.nickname ?? null,
      avatar: info?.avatar ?? null,
      unionid: info?.unionid ?? null,
      subscribe: 'subscribed',
      tenantId,
    })
    .onConflictDoUpdate({ target: [mpFans.accountId, mpFans.openid], set: { subscribe: 'subscribed' } });

  const [fan] = await db
    .select()
    .from(mpFans)
    .where(and(eq(mpFans.accountId, accountId), eq(mpFans.openid, openid)))
    .limit(1);
  if (!fan || fan.memberId) return;

  await db.transaction(async (tx) => {
    const memberId = await insertMember(tx, { nickname: fan.nickname ?? '', avatar: fan.avatar ?? null, tenantId });
    await tx.update(mpFans).set({ memberId }).where(eq(mpFans.id, fan.id));
  });
}
