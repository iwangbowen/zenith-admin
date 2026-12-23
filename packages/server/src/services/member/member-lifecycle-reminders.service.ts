import { and, asc, eq, exists, gt, inArray, isNull, lte, notExists, or, sum } from 'drizzle-orm';
import { db } from '../../db';
import { memberCheckins, memberCoupons, memberPointBatches, memberPointTransactions, members } from '../../db/schema';
import type { DbExecutor, DbTransaction } from '../../db/types';
import { localDate } from '../../lib/datetime-sql';
import logger from '../../lib/logger';
import { getSettings } from '../../lib/settings';
import { exactTenantCondition } from '../../lib/tenant';
import { notifyWithin } from '../messaging/notification-outbox.service';

const DAY_MS = 86_400_000;
const PAGE_SIZE = 200;
const ONBOARDING_RETRY_DAYS = 7;
const MAX_COUPONS_PER_REMINDER = 1_000;

interface Recipient {
  id: number;
  tenantId: number | null;
}
interface TimeWindow {
  after: Date;
  through: Date;
}

function eligibleMember() {
  return and(eq(members.status, 'active'), isNull(members.deletedAt), isNull(members.deactivationRequestedAt));
}

function onboardingConditions(executor: DbExecutor, window: TimeWindow) {
  return and(
    inArray(members.registerSource, ['web', 'h5', 'app']),
    gt(members.createdAt, window.after),
    lte(members.createdAt, window.through),
    notExists(
      executor.select({ id: memberCheckins.id }).from(memberCheckins).where(eq(memberCheckins.memberId, members.id)),
    ),
    notExists(
      executor
        .select({ id: memberPointTransactions.id })
        .from(memberPointTransactions)
        .where(
          and(
            eq(memberPointTransactions.memberId, members.id),
            eq(memberPointTransactions.type, 'redeem'),
            eq(memberPointTransactions.bizType, 'coupon_exchange'),
          ),
        ),
    ),
  );
}

function expiringPoints(window: TimeWindow) {
  return and(
    gt(memberPointBatches.remaining, 0),
    gt(memberPointBatches.expiresAt, window.after),
    lte(memberPointBatches.expiresAt, window.through),
  );
}

function expiringCoupons(window: TimeWindow) {
  return and(
    eq(memberCoupons.status, 'unused'),
    or(isNull(memberCoupons.validFrom), lte(memberCoupons.validFrom, window.after)),
    gt(memberCoupons.expireAt, window.after),
    lte(memberCoupons.expireAt, window.through),
  );
}

function expiryConditions(executor: DbExecutor, window: TimeWindow) {
  return or(
    exists(
      executor
        .select({ id: memberPointBatches.id })
        .from(memberPointBatches)
        .where(and(eq(memberPointBatches.memberId, members.id), expiringPoints(window))),
    ),
    exists(
      executor
        .select({ id: memberCoupons.id })
        .from(memberCoupons)
        .where(and(eq(memberCoupons.memberId, members.id), expiringCoupons(window))),
    ),
  );
}

async function loadReminderMember(tx: DbTransaction, recipient: Recipient) {
  const [member] = await tx
    .select({ id: members.id, createdAt: members.createdAt })
    .from(members)
    .where(
      and(eq(members.id, recipient.id), exactTenantCondition(members.tenantId, recipient.tenantId), eligibleMember()),
    )
    .for('update')
    .limit(1);
  return member;
}

function notificationRecipient(recipient: Recipient) {
  return {
    tenantId: recipient.tenantId,
    recipients: [{ type: 'member' as const, id: recipient.id }],
    subjectRefs: [{ type: 'member.member', key: String(recipient.id), role: 'primary' as const }],
  };
}

async function enqueueOnboardingWithin(tx: DbTransaction, recipient: Recipient, window: TimeWindow) {
  const member = await loadReminderMember(tx, recipient);
  if (!member) return null;
  // The separate read observes any first check-in or exchange committed before the member lock.
  const [matching] = await tx
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.id, member.id),
        exactTenantCondition(members.tenantId, recipient.tenantId),
        onboardingConditions(tx, window),
      ),
    )
    .limit(1);
  if (!matching) return null;
  return notifyWithin(tx, 'member.lifecycle.onboarding', {
    ...notificationRecipient(recipient),
    vars: {},
    dedupeKey: `member-onboarding:${member.id}:${member.createdAt.toISOString()}`,
  });
}

async function enqueueExpiryWithin(tx: DbTransaction, recipient: Recipient, window: TimeWindow) {
  if (!(await loadReminderMember(tx, recipient))) return null;
  const pointsDate = localDate(memberPointBatches.expiresAt);
  const couponsDate = localDate(memberCoupons.expireAt);
  const [[points], [coupons]] = await Promise.all([
    tx
      .select({ date: pointsDate, total: sum(memberPointBatches.remaining).mapWith(Number) })
      .from(memberPointBatches)
      .where(and(eq(memberPointBatches.memberId, recipient.id), expiringPoints(window)))
      .groupBy(pointsDate)
      .orderBy(asc(pointsDate))
      .limit(1),
    tx
      .select({ date: couponsDate })
      .from(memberCoupons)
      .where(and(eq(memberCoupons.memberId, recipient.id), expiringCoupons(window)))
      .groupBy(couponsDate)
      .orderBy(asc(couponsDate))
      .limit(1),
  ]);
  const expiryDate = [points?.date, coupons?.date].filter((date): date is string => !!date).sort()[0];
  if (!expiryDate) return null;

  const expiringCouponRows =
    coupons?.date === expiryDate
      ? await tx
          .select({ id: memberCoupons.id })
          .from(memberCoupons)
          .where(and(eq(memberCoupons.memberId, recipient.id), expiringCoupons(window), eq(couponsDate, expiryDate)))
          .orderBy(asc(memberCoupons.id))
          .limit(MAX_COUPONS_PER_REMINDER)
      : [];
  const couponIds = expiringCouponRows.map(({ id }) => id);

  const assets: string[] = [];
  if (points?.date === expiryDate) assets.push(`${points.total} 积分`);
  if (couponIds.length > 0) assets.push(`${couponIds.length} 张优惠券`);
  if (!assets.length) return null;
  return notifyWithin(tx, 'member.lifecycle.expiring', {
    ...notificationRecipient(recipient),
    vars: { expiresOn: expiryDate, assets: assets.join('及'), couponIds },
    dedupeKey: `member-expiry:${recipient.id}:${expiryDate}`,
  });
}

async function enqueueReminders(kind: 'onboarding' | 'expiry', window: TimeWindow) {
  let afterId = 0;
  let queued = 0;
  let failed = 0;
  const conditions = kind === 'onboarding' ? onboardingConditions : expiryConditions;
  const enqueue = kind === 'onboarding' ? enqueueOnboardingWithin : enqueueExpiryWithin;
  for (;;) {
    const page = await db
      .select({ id: members.id, tenantId: members.tenantId })
      .from(members)
      .where(and(gt(members.id, afterId), eligibleMember(), conditions(db, window)))
      .orderBy(asc(members.id))
      .limit(PAGE_SIZE);
    for (const recipient of page) {
      try {
        if ((await db.transaction((tx) => enqueue(tx, recipient, window))) !== null) queued += 1;
      } catch (error) {
        failed += 1;
        logger.warn('[MemberLifecycleReminders] 入队失败', { kind, memberId: recipient.id, error });
      }
    }
    if (page.length < PAGE_SIZE) break;
    afterId = page[page.length - 1].id;
  }
  return { queued, failed };
}

export async function runMemberLifecycleReminders(now = new Date()) {
  const { onboardingReminderDays, expiryReminderDays } = await getSettings('member');
  const empty = { queued: 0, failed: 0 };
  const through = new Date(now.getTime() - onboardingReminderDays * DAY_MS);
  const onboarding =
    onboardingReminderDays > 0
      ? await enqueueReminders('onboarding', {
          after: new Date(through.getTime() - ONBOARDING_RETRY_DAYS * DAY_MS),
          through,
        })
      : empty;
  const expiry =
    expiryReminderDays > 0
      ? await enqueueReminders('expiry', {
          after: now,
          through: new Date(now.getTime() + expiryReminderDays * DAY_MS),
        })
      : empty;
  return { onboarding, expiry };
}
