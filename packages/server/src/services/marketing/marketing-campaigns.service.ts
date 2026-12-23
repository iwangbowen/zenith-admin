import {
  MARKETING_REWARD_REQUESTED,
  marketingCampaignContract,
  marketingCampaignSchema,
  marketingPrizeSchema,
} from '@zenith/shared/marketing';
import type { QueryOutputOf } from '@zenith/shared/core';
/**
 * 营销活动（抽奖）服务。
 *
 * 抽奖并发安全：
 * - 同会员同活动用 pg advisory 事务锁串行化，防止并发绕过次数限制；
 * - 奖品库存用「UPDATE ... WHERE stock > 0 RETURNING」原子扣减，抢不到降级为未中奖；
 * - 中奖记录与待发奖事件同事务提交，消费者按参与记录串行履约。
 */
import { and, count, desc, eq, gte, lte, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type {
  CreateMarketingCampaignInput,
  SaveMarketingPrizeInput,
  UpdateMarketingCampaignInput,
  MarketingDrawResult,
  memberMarketingContract,
} from '@zenith/shared/marketing';
import { db } from '../../db';
import {
  marketingCampaigns,
  marketingParticipations,
  marketingPrizes,
  coupons,
  members,
  shortLinks,
  type MarketingCampaignRow,
  type MarketingPrizeRow,
  type MarketingParticipationRow,
} from '../../db/schema';
import { formatDateTime, parseDateTimeInput, startOfToday } from '../../lib/datetime';
import logger from '../../lib/logger';
import { buildWhere, dateRangeConditions, keywordCondition, withPagination } from '../../lib/where-helpers';
import { currentUser } from '../../lib/context';
import { requireFirstRow, requireRow } from '../../lib/db-assert';
import { buildListResult } from '../../lib/list-query';
import { exactTenantCondition, tenantCondition, getCreateTenantId } from '../../lib/tenant';
import { buildShortUrl, ensureShortLink } from '../short-link/short-link.service';
import { publishEventInTx, wakeEventConsumers } from '../../lib/domain-events';
import { pickEntity } from '../../lib/entity-map';
import type { DbExecutor } from '../../db/types';

// ─── 数据映射 ─────────────────────────────────────────────────────────────────
export function mapMarketingCampaign(
  row: MarketingCampaignRow,
  extra?: { participationCount?: number; awardCount?: number; shortUrl?: string | null },
) {
  return pickEntity(marketingCampaignSchema, row, {
    shortUrl: extra?.shortUrl ?? null,
    participationCount: extra?.participationCount ?? 0,
    awardCount: extra?.awardCount ?? 0,
  });
}

export function mapMarketingPrize(row: MarketingPrizeRow, couponName: string | null = null) {
  return pickEntity(marketingPrizeSchema, row, {
    couponName,
  });
}

export function mapParticipation(row: MarketingParticipationRow, memberNickname: string | null = null) {
  return {
    id: row.id,
    campaignId: row.campaignId,
    memberId: row.memberId,
    memberNickname,
    prizeId: row.prizeId ?? null,
    prizeName: row.prizeName ?? null,
    grantStatus: row.grantStatus,
    grantNote: row.grantNote ?? null,
    createdAt: formatDateTime(row.createdAt),
  };
}

// ─── 活动 CRUD ────────────────────────────────────────────────────────────────
export type ListMarketingCampaignsQuery = QueryOutputOf<typeof marketingCampaignContract.list>;

type MarketingCampaignListFilter = Omit<ListMarketingCampaignsQuery, 'page' | 'pageSize'>;

function buildCampaignWhere(q: MarketingCampaignListFilter & { id?: number }): SQL | undefined {
  return buildWhere(
    q.id !== undefined ? eq(marketingCampaigns.id, q.id) : undefined,
    keywordCondition(q.keyword, [marketingCampaigns.name, marketingCampaigns.description]),
    q.status ? eq(marketingCampaigns.status, q.status) : undefined,
    ...dateRangeConditions(marketingCampaigns.createdAt, q.startTime, q.endTime),
    tenantCondition(marketingCampaigns, currentUser()),
  );
}

export async function listMarketingCampaigns(q: ListMarketingCampaignsQuery) {
  const { page, pageSize } = q;
  const where = buildCampaignWhere(q);
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(marketingCampaigns, where),
    rows: async () => {
      const rows = await withPagination(
        db.select().from(marketingCampaigns).where(where).orderBy(desc(marketingCampaigns.id)).$dynamic(),
        page,
        pageSize,
      );
      const ids = rows.map((r) => r.id);
      const [statRows, linkRows] = ids.length
        ? await Promise.all([
            db
              .select({
                campaignId: marketingParticipations.campaignId,
                participations: count(),
                awards: count(marketingParticipations.prizeId),
              })
              .from(marketingParticipations)
              .where(inArray(marketingParticipations.campaignId, ids))
              .groupBy(marketingParticipations.campaignId),
            db
              .select({ bizRef: shortLinks.bizRef, code: shortLinks.code })
              .from(shortLinks)
              .where(and(eq(shortLinks.bizType, 'marketing'), inArray(shortLinks.bizRef, ids.map(String)))),
          ])
        : [[], []];
      const statMap = new Map(statRows.map((s) => [s.campaignId, s]));
      const linkMap = new Map(
        linkRows
          .filter((r): r is typeof r & { bizRef: string } => r.bizRef !== null)
          .map((r) => [Number(r.bizRef), buildShortUrl(r.code)]),
      );
      return rows.map((row) =>
        mapMarketingCampaign(row, {
          participationCount: Number(statMap.get(row.id)?.participations ?? 0),
          awardCount: Number(statMap.get(row.id)?.awards ?? 0),
          shortUrl: linkMap.get(row.id) ?? null,
        }),
      );
    },
  });
}

export async function ensureMarketingCampaignExists(id: number): Promise<MarketingCampaignRow> {
  return requireFirstRow(
    db.select().from(marketingCampaigns).where(buildCampaignWhere({ id })).limit(1),
    '营销活动不存在',
  );
}

export async function getMarketingCampaign(id: number) {
  const row = await ensureMarketingCampaignExists(id);
  const [link] = await db
    .select({ code: shortLinks.code })
    .from(shortLinks)
    .where(and(eq(shortLinks.bizType, 'marketing'), eq(shortLinks.bizRef, String(id))))
    .limit(1);
  return mapMarketingCampaign(row, { shortUrl: link ? buildShortUrl(link.code) : null });
}

function parseWindow(input: { startAt?: string; endAt?: string }, current?: MarketingCampaignRow) {
  const startAt = input.startAt !== undefined ? parseDateTimeInput(input.startAt) : (current?.startAt ?? null);
  const endAt = input.endAt !== undefined ? parseDateTimeInput(input.endAt) : (current?.endAt ?? null);
  if (!startAt || !endAt) throw new HTTPException(400, { message: '活动时间格式不正确' });
  if (endAt.getTime() <= startAt.getTime()) throw new HTTPException(400, { message: '结束时间必须晚于开始时间' });
  return { startAt, endAt };
}

export async function createMarketingCampaign(data: CreateMarketingCampaignInput) {
  const { startAt, endAt } = parseWindow(data);
  const [row] = await db
    .insert(marketingCampaigns)
    .values({
      name: data.name,
      startAt,
      endAt,
      perMemberLimit: data.perMemberLimit,
      dailyPerMemberLimit: data.dailyPerMemberLimit ?? null,
      landingUrl: data.landingUrl ?? null,
      description: data.description ?? null,
      tenantId: getCreateTenantId(currentUser()),
    })
    .returning();
  return mapMarketingCampaign(row);
}

export async function updateMarketingCampaign(id: number, data: UpdateMarketingCampaignInput) {
  const current = await ensureMarketingCampaignExists(id);
  if (current.status === 'ended') throw new HTTPException(400, { message: '已结束的活动不可修改' });
  const { startAt, endAt } = parseWindow(data, current);
  const [row] = await db
    .update(marketingCampaigns)
    .set({
      ...(data.name !== undefined ? { name: data.name } : {}),
      startAt,
      endAt,
      ...(data.perMemberLimit !== undefined ? { perMemberLimit: data.perMemberLimit } : {}),
      ...(data.dailyPerMemberLimit !== undefined ? { dailyPerMemberLimit: data.dailyPerMemberLimit } : {}),
      ...(data.landingUrl !== undefined ? { landingUrl: data.landingUrl } : {}),
      ...(data.description !== undefined ? { description: data.description } : {}),
    })
    .where(buildCampaignWhere({ id }))
    .returning();
  return mapMarketingCampaign(requireRow(row, '营销活动不存在'));
}

export async function deleteMarketingCampaign(id: number): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(marketingCampaigns).where(buildCampaignWhere({ id })).for('update');
    if (!row) throw new HTTPException(404, { message: '营销活动不存在' });
    if (row.status === 'published') throw new HTTPException(400, { message: '进行中的活动不可删除，请先结束' });
    if (await tx.$count(marketingParticipations, eq(marketingParticipations.campaignId, id))) {
      throw new HTTPException(409, { message: '已有参与记录的活动不可删除' });
    }
    await tx.delete(marketingCampaigns).where(buildCampaignWhere({ id }));
  });
}

/** 发布：需至少配置一个奖品；配置了落地页时幂等生成分享短链 */
export async function publishMarketingCampaign(id: number) {
  const row = await ensureMarketingCampaignExists(id);
  if (row.status === 'published') throw new HTTPException(400, { message: '活动已是进行中状态' });
  const prizeCount = await db.$count(marketingPrizes, eq(marketingPrizes.campaignId, id));
  if (prizeCount === 0) throw new HTTPException(400, { message: '请先配置奖品再发布' });
  const [updated] = await db
    .update(marketingCampaigns)
    .set({ status: 'published' })
    .where(buildCampaignWhere({ id }))
    .returning();
  if (row.landingUrl) {
    try {
      await ensureShortLink({
        targetUrl: row.landingUrl,
        bizType: 'marketing',
        bizRef: String(id),
        title: row.name,
        tenantId: row.tenantId ?? null,
      });
    } catch (err) {
      logger.warn(`[marketing] 活动 #${id} 分享短链生成失败`, err);
    }
  }
  return getMarketingCampaign(updated.id);
}

export async function endMarketingCampaign(id: number) {
  const row = await ensureMarketingCampaignExists(id);
  if (row.status !== 'published') throw new HTTPException(400, { message: '仅进行中的活动可结束' });
  const [updated] = await db
    .update(marketingCampaigns)
    .set({ status: 'ended' })
    .where(buildCampaignWhere({ id }))
    .returning();
  return mapMarketingCampaign(updated);
}

// ─── 奖品管理 ─────────────────────────────────────────────────────────────────
async function ensureCouponUsable(couponId: number | null | undefined): Promise<void> {
  if (!couponId) return;
  const [maybeRow] = await db.select({ id: coupons.id }).from(coupons).where(eq(coupons.id, couponId)).limit(1);
  requireRow(maybeRow, `指定的优惠券（id=${couponId}）不存在`, 400);
}

export async function listMarketingPrizes(campaignId: number) {
  await ensureMarketingCampaignExists(campaignId);
  const rows = await db
    .select({ prize: marketingPrizes, couponName: coupons.name })
    .from(marketingPrizes)
    .leftJoin(coupons, eq(marketingPrizes.couponId, coupons.id))
    .where(eq(marketingPrizes.campaignId, campaignId))
    .orderBy(marketingPrizes.sort, marketingPrizes.id);
  return rows.map((r) => mapMarketingPrize(r.prize, r.couponName));
}

export async function saveMarketingPrize(campaignId: number, prizeId: number | null, data: SaveMarketingPrizeInput) {
  await ensureMarketingCampaignExists(campaignId);
  await ensureCouponUsable(data.prizeType === 'coupon' ? data.couponId : null);
  const values = {
    name: data.name,
    prizeType: data.prizeType,
    points: data.prizeType === 'points' ? (data.points ?? null) : null,
    couponId: data.prizeType === 'coupon' ? (data.couponId ?? null) : null,
    weight: data.weight,
    sort: data.sort,
  };
  if (prizeId === null) {
    const [row] = await db
      .insert(marketingPrizes)
      .values({
        ...values,
        campaignId,
        stock: data.stock,
        totalStock: data.stock,
      })
      .returning();
    return mapMarketingPrize(row);
  }
  const [current] = await db
    .select()
    .from(marketingPrizes)
    .where(and(eq(marketingPrizes.id, prizeId), eq(marketingPrizes.campaignId, campaignId)))
    .limit(1);
  const prize = requireRow(current, '奖品不存在');
  // 编辑库存：按增量同步调整剩余库存，已发放部分不受影响
  const stockDelta = data.stock - prize.totalStock;
  const nextStock = prize.stock + stockDelta;
  if (nextStock < 0)
    throw new HTTPException(400, { message: `库存不可低于已发放数量（已发放 ${prize.totalStock - prize.stock}）` });
  const [row] = await db
    .update(marketingPrizes)
    .set({
      ...values,
      totalStock: data.stock,
      stock: nextStock,
    })
    .where(eq(marketingPrizes.id, prizeId))
    .returning();
  return mapMarketingPrize(row);
}

export async function deleteMarketingPrize(campaignId: number, prizeId: number): Promise<void> {
  const campaign = await ensureMarketingCampaignExists(campaignId);
  if (campaign.status === 'published') throw new HTTPException(400, { message: '进行中的活动不可删除奖品' });
  const deleted = await db
    .delete(marketingPrizes)
    .where(and(eq(marketingPrizes.id, prizeId), eq(marketingPrizes.campaignId, campaignId)))
    .returning({ id: marketingPrizes.id });
  if (deleted.length === 0) throw new HTTPException(404, { message: '奖品不存在' });
}

// ─── 参与记录 ─────────────────────────────────────────────────────────────────

export async function listMarketingParticipations(
  campaignId: number,
  q: QueryOutputOf<typeof marketingCampaignContract.listParticipations>,
) {
  await ensureMarketingCampaignExists(campaignId);
  const { page, pageSize } = q;
  const where = buildWhere(
    eq(marketingParticipations.campaignId, campaignId),
    q.memberId !== undefined ? eq(marketingParticipations.memberId, q.memberId) : undefined,
    q.wonOnly ? sql`${marketingParticipations.prizeId} IS NOT NULL` : undefined,
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(marketingParticipations, where),
    rows: () =>
      withPagination(
        db
          .select({ participation: marketingParticipations, memberNickname: members.nickname })
          .from(marketingParticipations)
          .leftJoin(members, eq(marketingParticipations.memberId, members.id))
          .where(where)
          .orderBy(desc(marketingParticipations.id))
          .$dynamic(),
        page,
        pageSize,
      ),
    map: (r) => mapParticipation(r.participation, r.memberNickname),
  });
}

// ─── C 端抽奖 ─────────────────────────────────────────────────────────────────
function weightedPick(prizes: MarketingPrizeRow[]): MarketingPrizeRow | null {
  const pool = prizes.filter((p) => p.prizeType === 'none' || p.stock > 0);
  if (pool.length === 0) return null;
  const totalWeight = pool.reduce((s, p) => s + p.weight, 0);
  let roll = Math.random() * totalWeight;
  for (const prize of pool) {
    roll -= prize.weight;
    if (roll <= 0) return prize;
  }
  return pool[pool.length - 1];
}

function mapPublicCampaign(row: MarketingCampaignRow) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    startAt: formatDateTime(row.startAt),
    endAt: formatDateTime(row.endAt),
    perMemberLimit: row.perMemberLimit,
    dailyPerMemberLimit: row.dailyPerMemberLimit,
    description: row.description,
  };
}

export async function listPublicMarketingCampaigns(
  q: QueryOutputOf<typeof memberMarketingContract.listPublic>,
  tenantId: number | null,
) {
  const now = new Date();
  const where = and(
    exactTenantCondition(marketingCampaigns.tenantId, tenantId),
    eq(marketingCampaigns.status, 'published'),
    lte(marketingCampaigns.startAt, now),
    gte(marketingCampaigns.endAt, now),
  );
  return buildListResult({
    page: q.page,
    pageSize: q.pageSize,
    count: () => db.$count(marketingCampaigns, where),
    rows: () =>
      withPagination(
        db
          .select()
          .from(marketingCampaigns)
          .where(where)
          .orderBy(desc(marketingCampaigns.startAt), desc(marketingCampaigns.id))
          .$dynamic(),
        q.page,
        q.pageSize,
      ),
    map: mapPublicCampaign,
  });
}

export function remainingLotteryEntries(
  totalLimit: number,
  dailyLimit: number | null,
  totalUsed: number,
  todayUsed: number,
) {
  return Math.max(0, Math.min(totalLimit - totalUsed, dailyLimit === null ? Infinity : dailyLimit - todayUsed));
}

async function getParticipationCounts(executor: DbExecutor, campaign: MarketingCampaignRow, memberId: number) {
  const where = and(
    eq(marketingParticipations.campaignId, campaign.id),
    eq(marketingParticipations.memberId, memberId),
  );
  const [totalUsed, todayUsed] = await Promise.all([
    executor.$count(marketingParticipations, where),
    campaign.dailyPerMemberLimit == null
      ? Promise.resolve(0)
      : executor.$count(marketingParticipations, and(where, gte(marketingParticipations.createdAt, startOfToday()))),
  ]);
  return { totalUsed, todayUsed };
}

function isActiveCampaign(campaign: MarketingCampaignRow, now: Date): boolean {
  return campaign.status === 'published' && campaign.startAt <= now && campaign.endAt >= now;
}

function visibleCampaignWhere(id: number, tenantId: number | null) {
  return and(
    eq(marketingCampaigns.id, id),
    exactTenantCondition(marketingCampaigns.tenantId, tenantId),
    ne(marketingCampaigns.status, 'draft'),
  );
}

export async function getPublicMarketingCampaign(id: number, tenantId: number | null, memberId?: number) {
  const row = await requireFirstRow(
    db.select().from(marketingCampaigns).where(visibleCampaignWhere(id, tenantId)).limit(1),
    '活动不存在',
  );
  const [prizes, counts] = await Promise.all([
    db
      .select({ id: marketingPrizes.id, name: marketingPrizes.name, prizeType: marketingPrizes.prizeType })
      .from(marketingPrizes)
      .where(and(eq(marketingPrizes.campaignId, id), ne(marketingPrizes.prizeType, 'none')))
      .orderBy(marketingPrizes.sort, marketingPrizes.id),
    memberId === undefined ? null : getParticipationCounts(db, row, memberId),
  ]);
  const active = isActiveCampaign(row, new Date());
  const remainingTimes =
    counts && remainingLotteryEntries(row.perMemberLimit, row.dailyPerMemberLimit, counts.totalUsed, counts.todayUsed);
  return {
    ...mapPublicCampaign(row),
    prizes,
    active,
    remainingTimes,
    eligible: remainingTimes === null ? null : active && remainingTimes > 0,
  };
}

export async function drawMarketingLottery(
  campaignId: number,
  memberId: number,
  tenantId: number | null,
): Promise<MarketingDrawResult> {
  const result = await db.transaction(async (tx): Promise<MarketingDrawResult> => {
    const [campaign] = await tx
      .select()
      .from(marketingCampaigns)
      .where(visibleCampaignWhere(campaignId, tenantId))
      .for('share');
    if (!campaign) throw new HTTPException(404, { message: '活动不存在' });
    if (!isActiveCampaign(campaign, new Date())) throw new HTTPException(400, { message: '活动未开始或已结束' });
    const [member] = await tx
      .select({ id: members.id, deactivationRequestedAt: members.deactivationRequestedAt })
      .from(members)
      .where(
        and(
          eq(members.id, memberId),
          exactTenantCondition(members.tenantId, tenantId),
          eq(members.status, 'active'),
          isNull(members.deletedAt),
        ),
      )
      .for('share');
    if (!member || member.deactivationRequestedAt) throw new HTTPException(403, { message: '会员当前无法参与活动' });
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`marketing:${campaignId}:${memberId}`}))`);

    const { totalUsed, todayUsed } = await getParticipationCounts(tx, campaign, memberId);
    if (totalUsed >= campaign.perMemberLimit) throw new HTTPException(400, { message: '参与次数已用完' });
    if (campaign.dailyPerMemberLimit !== null && todayUsed >= campaign.dailyPerMemberLimit) {
      throw new HTTPException(400, { message: '今日参与次数已用完，明天再来吧' });
    }
    const prizes = await tx.select().from(marketingPrizes).where(eq(marketingPrizes.campaignId, campaignId));
    let prize = weightedPick(prizes);
    if (prize?.prizeType === 'none') prize = null;
    if (prize) {
      const claimed = await tx
        .update(marketingPrizes)
        .set({ stock: sql`${marketingPrizes.stock} - 1` })
        .where(and(eq(marketingPrizes.id, prize.id), sql`${marketingPrizes.stock} > 0`))
        .returning({ id: marketingPrizes.id });
      if (!claimed.length) prize = null;
    }
    const awardStatus = !prize ? 'not_applicable' : prize.prizeType === 'physical' ? 'manual' : 'pending';
    const [participation] = await tx
      .insert(marketingParticipations)
      .values({
        campaignId,
        memberId,
        prizeId: prize?.id ?? null,
        prizeName: prize?.name ?? null,
        prizeType: prize?.prizeType ?? null,
        rewardPoints: prize?.points ?? null,
        rewardCouponId: prize?.couponId ?? null,
        grantStatus: awardStatus === 'not_applicable' ? 'none' : awardStatus,
        grantNote: awardStatus === 'manual' ? '实物奖品待线下发放' : null,
      })
      .returning({ id: marketingParticipations.id });
    if (awardStatus === 'pending') {
      await publishEventInTx(tx, {
        domain: 'marketing',
        eventType: MARKETING_REWARD_REQUESTED,
        tenantId,
        businessKey: String(participation.id),
        orderingKey: `participation:${participation.id}`,
        subjectRefs: [{ type: 'member.member', key: String(memberId), role: 'primary' }],
        payload: { campaignId, participationId: participation.id, memberId },
      });
    }
    return {
      participationId: participation.id,
      awardStatus,
      won: prize !== null,
      prizeId: prize?.id ?? null,
      prizeName: prize?.name ?? null,
      prizeType: prize?.prizeType ?? null,
      remainingTimes: remainingLotteryEntries(
        campaign.perMemberLimit,
        campaign.dailyPerMemberLimit,
        totalUsed + 1,
        todayUsed + 1,
      ),
    };
  });
  if (result.awardStatus === 'pending') void wakeEventConsumers();
  return result;
}

export async function listMyParticipations(campaignId: number, memberId: number, tenantId: number | null) {
  await requireFirstRow(
    db.select({ id: marketingCampaigns.id }).from(marketingCampaigns).where(visibleCampaignWhere(campaignId, tenantId)),
    '活动不存在',
  );
  const rows = await db
    .select()
    .from(marketingParticipations)
    .where(and(eq(marketingParticipations.campaignId, campaignId), eq(marketingParticipations.memberId, memberId)))
    .orderBy(desc(marketingParticipations.id))
    .limit(50);
  return rows.map((row) => {
    const { grantNote: _internal, ...record } = mapParticipation(row);
    return { ...record, awardStatus: row.grantStatus === 'none' ? ('not_applicable' as const) : row.grantStatus };
  });
}
