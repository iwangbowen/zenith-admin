import type { QueryOutputOf } from '@zenith/shared/core';
/**
 * 优惠券服务：模板 CRUD + 发券 / 会员领取 / 核销 / 作废 / 批量过期。
 *
 * - 发券通过原子 UPDATE（issuedQuantity + 1 + 库存条件）防超发
 * - 核销 redeemCoupon() 预留统一入口，供未来订单系统接入
 */
import crypto from 'node:crypto';
import { and, asc, desc, eq, gt, isNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { coupons, memberCoupons } from '../../db/schema';
import type { CouponRow, MemberCouponRow, MemberRow } from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import { parseDateTimeInput } from '../../lib/datetime';
import { currentMember, currentMemberId } from '../../lib/member-context';
import { decide } from '../platform/rules-runtime.service';
import { buildWhere, keywordCondition } from '../../lib/where-helpers';
import { pageOffset } from '../../lib/pagination';
import { buildListResult } from '../../lib/list-query';
import { requireRow } from '../../lib/db-assert';
import { publishAnalyticsFactWithin } from '../analytics/analytics-server-events.service';
import type { CouponType, CouponValidType, CouponTemplateStatus } from '@zenith/shared/member';
import {
  COUPON_TEMPLATE_STATUS_LABELS,
  couponContract,
  couponSchema,
  memberCouponSchema,
  memberSelfContract,
  type MemberCoupon,
} from '@zenith/shared/member';
import { ANALYTICS_EVENT_NAMES } from '@zenith/shared/analytics';
import { memberReferenceCondition } from './member-query-helpers';
import { defineCrudService } from '../../lib/crud-service';
import { entityMapper, pickEntity } from '../../lib/entity-map';
import { changePointsWithin } from './member-points.service';
import { lockMemberForActivityWithin } from './member-activity';
import { inheritedTenantCondition } from '../../lib/tenant';

// ─── 数据映射 ─────────────────────────────────────────────────────────────────
export const mapCoupon = entityMapper(couponSchema);

export function mapMemberCoupon(
  row: MemberCouponRow,
  coupon?: CouponRow | null,
  memberName?: string | null,
): MemberCoupon {
  return pickEntity(memberCouponSchema, row, {
    bizType: row.bizType ?? row.sourceType,
    bizId: row.bizId ?? row.sourceId,
    coupon: coupon ? mapCoupon({ ...coupon, ...row.terms }) : undefined,
    memberName: memberName ?? undefined,
  });
}

// ─── 模板 CRUD ────────────────────────────────────────────────────────────────
interface CreateCouponInput {
  name: string;
  type: CouponType;
  faceValue: number;
  threshold?: number;
  maxDiscount?: number | null;
  totalQuantity?: number;
  perLimit?: number;
  validType: CouponValidType;
  validStart?: string | null;
  validEnd?: string | null;
  validDays?: number | null;
  /** 积分兑换所需积分（0 = 不可积分兑换）*/
  exchangePoints?: number;
  status?: CouponTemplateStatus;
  description?: string | null;
}
type UpdateCouponInput = Partial<CreateCouponInput>;

function couponCreateToRow(input: CreateCouponInput): typeof coupons.$inferInsert {
  // 草稿允许保存不完整配置；上架（active）时必须配置完整的有效期
  const validStart = parseDateTimeInput(input.validStart ?? undefined);
  const validEnd = parseDateTimeInput(input.validEnd ?? undefined);
  if ((input.status ?? 'draft') === 'active') {
    assertCouponValidityConfig({
      validType: input.validType,
      validStart: validStart ?? null,
      validEnd: validEnd ?? null,
      validDays: input.validDays ?? null,
    });
  }
  return {
    name: input.name,
    type: input.type,
    faceValue: input.faceValue,
    threshold: input.threshold ?? 0,
    maxDiscount: input.maxDiscount ?? null,
    totalQuantity: input.totalQuantity ?? 0,
    perLimit: input.perLimit ?? 1,
    validType: input.validType,
    validStart,
    validEnd,
    validDays: input.validDays ?? null,
    exchangePoints: input.exchangePoints ?? 0,
    status: input.status ?? 'draft',
    description: input.description ?? null,
  };
}

export async function getMemberCouponBeforeAudit(id: number) {
  const row = await db.query.memberCoupons.findFirst({
    where: eq(memberCoupons.id, id),
    with: { coupon: true, member: { columns: { nickname: true } } },
  });
  const memberCoupon = requireRow(row, '领券记录不存在');
  return mapMemberCoupon(memberCoupon, memberCoupon.coupon, memberCoupon.member?.nickname);
}

function couponUpdateToRow(input: UpdateCouponInput, existing: CouponRow): Partial<typeof coupons.$inferInsert> {
  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.type !== undefined) patch.type = input.type;
  if (input.faceValue !== undefined) patch.faceValue = input.faceValue;
  if (input.threshold !== undefined) patch.threshold = input.threshold;
  if (input.maxDiscount !== undefined) patch.maxDiscount = input.maxDiscount;
  if (input.totalQuantity !== undefined) patch.totalQuantity = input.totalQuantity;
  if (input.perLimit !== undefined) patch.perLimit = input.perLimit;
  if (input.validType !== undefined) patch.validType = input.validType;
  if (input.validStart !== undefined) patch.validStart = parseDateTimeInput(input.validStart ?? undefined);
  if (input.validEnd !== undefined) patch.validEnd = parseDateTimeInput(input.validEnd ?? undefined);
  if (input.validDays !== undefined) patch.validDays = input.validDays;
  if (input.exchangePoints !== undefined) patch.exchangePoints = input.exchangePoints;
  if (input.status !== undefined) patch.status = input.status;
  if (input.description !== undefined) patch.description = input.description;
  // 上架（或维持上架）时必须配置完整的有效期：按合并后的最终值校验
  const finalStatus = (patch.status ?? existing.status) as CouponTemplateStatus;
  if (finalStatus === 'active') {
    assertCouponValidityConfig({
      validType: (patch.validType ?? existing.validType) as CouponRow['validType'],
      validStart: (patch.validStart !== undefined ? patch.validStart : existing.validStart) as Date | null,
      validEnd: (patch.validEnd !== undefined ? patch.validEnd : existing.validEnd) as Date | null,
      validDays: (patch.validDays !== undefined ? patch.validDays : existing.validDays) as number | null,
    });
  }
  return patch as Partial<typeof coupons.$inferInsert>;
}

export const couponService = defineCrudService(couponContract, {
  table: coupons,
  map: mapCoupon,
  notFound: '优惠券不存在',
  unique: '优惠券创建失败',
  list: (q) => ({
    where: [
      keywordCondition(q.keyword, [coupons.name], 'ilike'),
      q.status ? eq(coupons.status, q.status) : undefined,
      q.type ? eq(coupons.type, q.type) : undefined,
    ],
    orderBy: q.sortBy
      ? [sql`${q.sortOrder === 'asc' ? asc(coupons[q.sortBy]) : desc(coupons[q.sortBy])} nulls last`, desc(coupons.id)]
      : [desc(coupons.id)],
  }),
  create: { toRow: couponCreateToRow },
  update: { toRow: couponUpdateToRow },
  remove: {
    before: async (row) => {
      if (await db.$count(memberCoupons, eq(memberCoupons.couponId, row.id))) {
        throw new HTTPException(409, { message: '已发放优惠券的模板应停用，无法删除' });
      }
    },
  },
});

export const {
  list: listCoupons,
  ensure: ensureCouponExists,
  get: getCoupon,
  create: createCoupon,
  update: updateCoupon,
  remove: deleteCoupon,
} = couponService;

// ─── 发券核心 ─────────────────────────────────────────────────────────────────
function genCouponCode(): string {
  return 'CP' + crypto.randomBytes(8).toString('hex').toUpperCase();
}

/**
 * 有效期配置完整性校验：上架（active）与发放前强制。
 * fixed 必须有起止时间且 start < end；relative 必须有正数有效天数——
 * 否则发出的券 expireAt 为 null，等同永久有效。
 */
function assertCouponValidityConfig(c: Pick<CouponRow, 'validType' | 'validStart' | 'validEnd' | 'validDays'>) {
  if (c.validType === 'fixed') {
    if (!c.validStart || !c.validEnd) throw new HTTPException(400, { message: '固定有效期券必须配置生效与失效时间' });
    if (c.validStart >= c.validEnd) throw new HTTPException(400, { message: '失效时间必须晚于生效时间' });
  } else if (c.validType === 'relative' && (!c.validDays || c.validDays <= 0)) {
    throw new HTTPException(400, { message: '相对有效期券必须配置有效天数' });
  }
}

/** 发放资格校验：所有发放路径（后台发券 / 自助领取 / 积分兑换 / 里程碑奖励）统一收口 */
function assertCouponIssuable(coupon: CouponRow) {
  if (coupon.status !== 'active') {
    throw new HTTPException(400, {
      message: `仅「生效中」的优惠券可发放，当前状态：${COUPON_TEMPLATE_STATUS_LABELS[coupon.status as CouponTemplateStatus] ?? coupon.status}`,
    });
  }
  assertCouponValidityConfig(coupon);
  if (coupon.validType === 'fixed' && coupon.validEnd && coupon.validEnd < new Date()) {
    throw new HTTPException(400, { message: '优惠券已过期' });
  }
}

function computeExpireAt(coupon: CouponRow): Date | null {
  if (coupon.validType === 'fixed') return coupon.validEnd ?? null;
  if (coupon.validType === 'relative' && coupon.validDays) {
    return new Date(Date.now() + coupon.validDays * 86_400_000);
  }
  return null;
}

/** 在事务内将一张券发放给会员（原子库存扣减 + 限领校验）*/
async function grantCoupon(
  tx: DbTransaction,
  coupon: CouponRow,
  member: Pick<MemberRow, 'id' | 'tenantId'>,
  opts?: { bizType?: string; bizId?: string },
): Promise<MemberCouponRow> {
  const memberId = member.id;
  if (coupon.tenantId != null && coupon.tenantId !== member.tenantId)
    throw new HTTPException(404, { message: '优惠券不存在' });
  assertCouponIssuable(coupon);
  // 每人限领校验：先锁模板行串行化同一模板的并发发放，防止「先数后写」竞态突破限领
  if (coupon.perLimit > 0) {
    await tx.select({ id: coupons.id }).from(coupons).where(eq(coupons.id, coupon.id)).for('update');
    const held = await tx.$count(
      memberCoupons,
      and(eq(memberCoupons.couponId, coupon.id), eq(memberCoupons.memberId, memberId)),
    );
    if (held >= coupon.perLimit) throw new HTTPException(400, { message: '已达每人限领数量' });
  }
  // 原子库存扣减（防超发）
  const stockUpdated = await tx
    .update(coupons)
    .set({ issuedQuantity: sql`${coupons.issuedQuantity} + 1` })
    .where(
      and(
        eq(coupons.id, coupon.id),
        or(eq(coupons.totalQuantity, 0), lt(coupons.issuedQuantity, coupons.totalQuantity)),
      ),
    )
    .returning({ id: coupons.id });
  if (stockUpdated.length === 0) throw new HTTPException(400, { message: '优惠券已领完' });

  const [mc] = await tx
    .insert(memberCoupons)
    .values({
      couponId: coupon.id,
      memberId,
      code: genCouponCode(),
      status: 'unused',
      validFrom: coupon.validType === 'fixed' ? coupon.validStart : null,
      expireAt: computeExpireAt(coupon),
      terms: {
        name: coupon.name,
        type: coupon.type,
        faceValue: coupon.faceValue,
        threshold: coupon.threshold,
        maxDiscount: coupon.maxDiscount,
      },
      sourceType: opts?.bizType ?? null,
      sourceId: opts?.bizId ?? null,
    })
    .returning();
  return mc;
}

async function findCouponSourceWithin(tx: DbTransaction, memberId: number, sourceType: string, sourceId: string) {
  const [row] = await tx
    .select()
    .from(memberCoupons)
    .where(
      and(
        eq(memberCoupons.memberId, memberId),
        eq(memberCoupons.sourceType, sourceType),
        eq(memberCoupons.sourceId, sourceId),
      ),
    )
    .limit(1);
  return row;
}

/** 后台：发券给指定会员 */
export async function issueCoupon(couponId: number, memberId: number) {
  return db.transaction(async (tx) => {
    const [coupon] = await tx.select().from(coupons).where(eq(coupons.id, couponId)).limit(1);
    const couponRow = requireRow(coupon, '优惠券不存在');
    const memberRow = await lockMemberForActivityWithin(tx, memberId);
    const { id, levelId, growthValue } = memberRow;
    const member = { id, levelId, growthValue };
    // 规则中心资格判定（可选）：若已发布 coupon_eligibility 决策表且判定不通过则拒发；表缺失/异常默认放行
    const decision = await decide(
      { kind: 'table', key: 'coupon_eligibility' },
      { member, coupon: { id: couponRow.id, faceValue: couponRow.faceValue, type: couponRow.type } },
      { caller: 'member.coupon', bizRef: `member:${memberId}` },
    );
    if (decision.outputs.eligible === false || decision.outputs.eligible === 'false')
      throw new HTTPException(400, { message: '该会员不满足此优惠券发放资格' });
    return mapMemberCoupon(await grantCoupon(tx, couponRow, memberRow), couponRow);
  });
}

/** 在已有事务内向会员发放指定模板的一张券（供签到里程碑、生日礼等内部流程复用）。
 * 库存不足 / 超限会抛 HTTPException，由调用方决定是否吞掉。 */
export async function grantCouponInTx(
  tx: DbTransaction,
  couponId: number,
  memberId: number,
  opts?: { bizType?: string; bizId?: string; allowClosing?: boolean },
): Promise<MemberCouponRow> {
  const member = await lockMemberForActivityWithin(tx, memberId, { allowClosing: opts?.allowClosing });
  if (opts?.bizType && opts.bizId) {
    const existing = await findCouponSourceWithin(tx, memberId, opts.bizType, opts.bizId);
    if (existing) {
      if (existing.couponId !== couponId) throw new HTTPException(409, { message: '同一发放来源的优惠券模板不一致' });
      return existing;
    }
  }
  const [coupon] = await tx
    .select()
    .from(coupons)
    .where(and(eq(coupons.id, couponId), inheritedTenantCondition(coupons.tenantId, member.tenantId)))
    .limit(1);
  return grantCoupon(tx, requireRow(coupon, '优惠券不存在'), member, opts);
}

/** 前台：会员自助领券 */
export async function receiveCoupon(couponId: number, requestId: string = crypto.randomUUID()) {
  const { memberId, tenantId } = currentMember();
  return db.transaction(async (tx) => {
    const [coupon] = await tx
      .select()
      .from(coupons)
      .where(and(eq(coupons.id, couponId), inheritedTenantCondition(coupons.tenantId, tenantId)))
      .limit(1);
    const couponRow = requireRow(coupon, '优惠券不存在');
    const member = await lockMemberForActivityWithin(tx, memberId, { tenantId });
    const existing = await findCouponSourceWithin(tx, memberId, 'self_receive', requestId);
    if (existing) {
      if (existing.couponId !== couponId) throw new HTTPException(409, { message: '同一领取请求的优惠券模板不一致' });
      return mapMemberCoupon(existing, couponRow);
    }
    if (couponRow.status !== 'active') throw new HTTPException(400, { message: '优惠券不可领取' });
    const issued = await grantCoupon(tx, couponRow, member, { bizType: 'self_receive', bizId: requestId });
    await publishAnalyticsFactWithin(
      tx,
      {
        eventName: ANALYTICS_EVENT_NAMES.memberCouponReceived,
        memberId,
        tenantId: tenantId ?? null,
        properties: { memberId, couponId, memberCouponId: issued.id },
      },
      { type: 'member.member', key: String(memberId), role: 'primary' },
      String(issued.id),
    );
    return mapMemberCoupon(issued, couponRow);
  });
}

/** 前台：积分兑换优惠券（事务内条件扣积分 + 发券，防超扣防超发）*/
export async function exchangePointsForCoupon(couponId: number, requestId: string = crypto.randomUUID()) {
  const memberId = currentMemberId();
  return db.transaction(async (tx) => {
    const member = await lockMemberForActivityWithin(tx, memberId);
    const [coupon] = await tx
      .select()
      .from(coupons)
      .where(and(eq(coupons.id, couponId), inheritedTenantCondition(coupons.tenantId, member.tenantId)))
      .limit(1);
    const couponRow = requireRow(coupon, '优惠券不存在');
    const existing = await findCouponSourceWithin(tx, memberId, 'points_exchange', requestId);
    if (existing) {
      if (existing.couponId !== couponId) throw new HTTPException(409, { message: '同一兑换请求的优惠券模板不一致' });
      return mapMemberCoupon(existing, couponRow);
    }
    if (couponRow.status !== 'active' || couponRow.exchangePoints <= 0) {
      throw new HTTPException(400, { message: '该优惠券不支持积分兑换' });
    }
    const now = new Date();
    if (couponRow.validType === 'fixed' && couponRow.validEnd && couponRow.validEnd < now) {
      throw new HTTPException(400, { message: '优惠券已过期' });
    }
    await changePointsWithin(tx, {
      memberId,
      type: 'redeem',
      amount: -couponRow.exchangePoints,
      bizType: 'coupon_exchange',
      bizId: requestId,
      remark: `积分兑换「${couponRow.name}」`,
    });
    const mc = await grantCoupon(tx, couponRow, member, { bizType: 'points_exchange', bizId: requestId });
    return mapMemberCoupon(mc, couponRow);
  });
}

/** 按券码查询券详情（核销前预览）*/
export async function getMemberCouponByCode(code: string) {
  const row = await db.query.memberCoupons.findFirst({
    where: eq(memberCoupons.code, code.trim()),
    with: { coupon: true, member: { columns: { nickname: true } } },
  });
  const memberCoupon = requireRow(row, '券码不存在');
  return mapMemberCoupon(memberCoupon, memberCoupon.coupon, memberCoupon.member?.nickname);
}

// ─── 核销 / 作废 / 过期 ───────────────────────────────────────────────────────
/** 核销券码（预留统一入口，供未来订单系统调用）。
 * 单条原子条件更新（code + unused + 未过期），并发核销同一券码仅一次成功，防双花。 */
export async function redeemCoupon(code: string, opts?: { bizType?: string; bizId?: string }) {
  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    const [held] = await tx
      .select({ memberId: memberCoupons.memberId })
      .from(memberCoupons)
      .where(eq(memberCoupons.code, code))
      .limit(1);
    if (!held) return null;
    const member = await lockMemberForActivityWithin(tx, held.memberId);
    const [row] = await tx
      .update(memberCoupons)
      .set({ status: 'used', usedAt: now, bizType: opts?.bizType ?? null, bizId: opts?.bizId ?? null })
      .where(
        and(
          eq(memberCoupons.code, code),
          eq(memberCoupons.status, 'unused'),
          or(isNull(memberCoupons.validFrom), lte(memberCoupons.validFrom, now)),
          or(isNull(memberCoupons.expireAt), gt(memberCoupons.expireAt, now)),
        ),
      )
      .returning();
    if (!row) return null;
    await publishAnalyticsFactWithin(
      tx,
      {
        eventName: ANALYTICS_EVENT_NAMES.memberCouponRedeemed,
        memberId: row.memberId,
        tenantId: member.tenantId,
        properties: {
          memberId: row.memberId,
          couponId: row.couponId,
          memberCouponId: row.id,
          bizType: opts?.bizType ?? null,
          bizId: opts?.bizId ?? null,
        },
      },
      { type: 'member.member', key: String(row.memberId), role: 'primary' },
      String(row.id),
    );
    return row;
  });
  if (updated) return mapMemberCoupon(updated);

  // 未命中：区分券码不存在 / 已过期 / 其它不可用
  const [mc] = await db.select().from(memberCoupons).where(eq(memberCoupons.code, code)).limit(1);
  const memberCoupon = requireRow(mc, '券码不存在');
  if (memberCoupon.status === 'unused' && memberCoupon.expireAt && memberCoupon.expireAt <= now) {
    // 独立落库过期标记（不在抛错事务内，不会被回滚）
    await db
      .update(memberCoupons)
      .set({ status: 'expired' })
      .where(and(eq(memberCoupons.id, memberCoupon.id), eq(memberCoupons.status, 'unused')));
    throw new HTTPException(400, { message: '优惠券已过期' });
  }
  throw new HTTPException(400, { message: '优惠券不可用' });
}

/** 后台作废未使用且未被支付单占用的券码。 */
export async function revokeCoupon(memberCouponId: number) {
  const [revoked] = await db
    .update(memberCoupons)
    .set({ status: 'revoked' })
    .where(and(eq(memberCoupons.id, memberCouponId), eq(memberCoupons.status, 'unused')))
    .returning({ id: memberCoupons.id });
  if (revoked) return;
  const [mc] = await db.select().from(memberCoupons).where(eq(memberCoupons.id, memberCouponId)).limit(1);
  const memberCoupon = requireRow(mc, '领券记录不存在');
  if (memberCoupon.status === 'revoked') return;
  throw new HTTPException(409, { message: '只有未使用且未被订单占用的券可作废' });
}

/** 批量将已过期未使用券置为 expired（可由定时任务调用）*/
export async function expireCoupons(): Promise<number> {
  const res = await db
    .update(memberCoupons)
    .set({ status: 'expired' })
    .where(and(eq(memberCoupons.status, 'unused'), lt(memberCoupons.expireAt, new Date())))
    .returning({ id: memberCoupons.id });
  return res.length;
}

// ─── 列表查询 ─────────────────────────────────────────────────────────────────
/** 前台：可领取的优惠券（active + 未领完 + 未过期）*/
export async function getAvailableCoupons() {
  const { tenantId } = currentMember();
  const now = new Date();
  const rows = await db
    .select()
    .from(coupons)
    .where(
      and(
        eq(coupons.status, 'active'),
        inheritedTenantCondition(coupons.tenantId, tenantId),
        or(eq(coupons.totalQuantity, 0), lt(coupons.issuedQuantity, coupons.totalQuantity)),
      ),
    )
    .orderBy(desc(coupons.id));
  return rows.filter((c) => !(c.validType === 'fixed' && c.validEnd && c.validEnd < now)).map(mapCoupon);
}

/** 前台：可积分兑换的优惠券（active + 配置兑换积分 + 未领完 + 未过期）*/
export async function getExchangeableCoupons() {
  const { tenantId } = currentMember();
  const now = new Date();
  const rows = await db
    .select()
    .from(coupons)
    .where(
      and(
        eq(coupons.status, 'active'),
        inheritedTenantCondition(coupons.tenantId, tenantId),
        gt(coupons.exchangePoints, 0),
        or(eq(coupons.totalQuantity, 0), lt(coupons.issuedQuantity, coupons.totalQuantity)),
      ),
    )
    .orderBy(desc(coupons.id));
  return rows.filter((c) => !(c.validType === 'fixed' && c.validEnd && c.validEnd < now)).map(mapCoupon);
}

export type ListMemberCouponsQuery = QueryOutputOf<typeof couponContract.records> & { memberId?: number };

/** 后台：领券记录分页 */
export function buildMemberCouponWhere(q: {
  memberId?: number;
  memberKeyword?: string;
  couponId?: number;
  status?: MemberCouponRow['status'];
}): SQL | undefined {
  return buildWhere(
    memberReferenceCondition(memberCoupons.memberId, q),
    q.couponId ? eq(memberCoupons.couponId, q.couponId) : undefined,
    q.status ? eq(memberCoupons.status, q.status) : undefined,
  );
}

export async function listMemberCoupons(q: ListMemberCouponsQuery) {
  const where = buildMemberCouponWhere(q);

  return buildListResult({
    page: q.page,
    pageSize: q.pageSize,
    count: () => db.$count(memberCoupons, where),
    rows: () =>
      db.query.memberCoupons.findMany({
        where,
        with: { coupon: true, member: { columns: { nickname: true } } },
        orderBy: q.sortBy
          ? [
              q.sortOrder === 'asc' ? asc(memberCoupons[q.sortBy]) : desc(memberCoupons[q.sortBy]),
              desc(memberCoupons.id),
            ]
          : desc(memberCoupons.id),
        limit: q.pageSize,
        offset: pageOffset(q.page, q.pageSize),
      }),
    map: (r) => mapMemberCoupon(r, r.coupon, r.member?.nickname),
  });
}

/** 前台：我的优惠券 */
export async function listMyCoupons(q: QueryOutputOf<typeof memberSelfContract.coupons>) {
  const memberId = currentMemberId();
  const where = buildWhere(
    eq(memberCoupons.memberId, memberId),
    q.status ? eq(memberCoupons.status, q.status) : undefined,
  );

  return buildListResult({
    page: q.page,
    pageSize: q.pageSize,
    count: () => db.$count(memberCoupons, where),
    rows: () =>
      db.query.memberCoupons.findMany({
        where,
        with: { coupon: true },
        orderBy: desc(memberCoupons.id),
        limit: q.pageSize,
        offset: pageOffset(q.page, q.pageSize),
      }),
    map: (r) => mapMemberCoupon(r, r.coupon),
  });
}
