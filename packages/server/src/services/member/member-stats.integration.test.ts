import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { drizzle } from 'drizzle-orm/postgres-js';
import { createPgClient } from '../../db/client';
import { withDbExecutor } from '../../db';
import * as schema from '../../db/schema';
import { getMemberStats } from './member-stats.service';

const databaseUrl = process.env.TEST_MEMBER_STATS_DATABASE_URL;
if (databaseUrl) {
  const url = new URL(databaseUrl);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.pathname !== '/zenith_vip_review') {
    throw new Error('Member statistics integration requires the local zenith_vip_review database');
  }
}
const client = databaseUrl ? createPgClient(databaseUrl, { max: 1, onnotice: () => undefined }) : null;
const reviewDb = client ? drizzle(client, { schema, casing: 'snake_case' }) : null;
afterAll(async () => {
  await client?.end();
});

describe.skipIf(!reviewDb)('seven-day member activation in PostgreSQL', () => {
  it('uses the completed cohort and deduplicates members with both actions', async () => {
    const rollback = new Error('rollback member statistics fixtures');
    await expect(
      reviewDb!.transaction((tx) =>
        withDbExecutor(tx, async () => {
          const before = (await getMemberStats()).activation7d;
          const now = Date.now();
          const date = (days: number) => new Date(now + days * 86_400_000);
          const key = randomUUID().slice(0, 8);
          const fixtures = [
            { createdAt: date(-10), registerSource: 'web' },
            { createdAt: date(-10), registerSource: 'h5' },
            { createdAt: date(-10), registerSource: 'app' },
            { createdAt: date(-10), registerSource: 'web' },
            { createdAt: date(-6), registerSource: 'web' },
            { createdAt: date(-10), registerSource: 'admin' },
            { createdAt: date(-31), registerSource: 'web' },
            { createdAt: date(-10), registerSource: 'web', deletedAt: date(-2) },
          ];
          const [both, onlyExchange, onlyCheckin, unactivated, tooRecent, imported, tooOld, deleted] = await tx
            .insert(schema.members)
            .values(fixtures.map((member, index) => ({ ...member, nickname: `${key}-${index}` })))
            .returning({ id: schema.members.id });
          await tx.insert(schema.memberCheckins).values([
            { memberId: both.id, checkinDate: '2000-01-01', createdAt: date(-9) },
            { memberId: onlyCheckin.id, checkinDate: '2000-01-01', createdAt: date(-9) },
            { memberId: unactivated.id, checkinDate: '2000-01-02', createdAt: date(-9), isMakeup: true },
            { memberId: unactivated.id, checkinDate: '2000-01-03', createdAt: date(-3) },
            ...[tooRecent, imported, tooOld, deleted].map(({ id }) => ({
              memberId: id,
              checkinDate: '2000-01-01',
              createdAt: date(-5),
            })),
          ]);
          await tx.insert(schema.memberPointTransactions).values(
            [
              { memberId: both.id, createdAt: date(-9), bizType: 'coupon_exchange' },
              { memberId: onlyExchange.id, createdAt: date(-6), bizType: 'coupon_exchange' },
              { memberId: onlyExchange.id, createdAt: date(-5), bizType: 'coupon_exchange' },
              { memberId: unactivated.id, createdAt: date(-11), bizType: 'coupon_exchange' },
              { memberId: unactivated.id, createdAt: date(-9), bizType: 'checkin_makeup' },
              { memberId: unactivated.id, createdAt: date(-3), bizType: 'coupon_exchange' },
            ].map((row, index) => ({
              ...row,
              type: 'redeem' as const,
              amount: -1,
              balanceAfter: 0,
              bizId: `${key}-${index}`,
            })),
          );
          expect((await getMemberStats()).activation7d).toEqual({
            eligible: before.eligible + 4,
            activated: before.activated + 3,
            checkedIn: before.checkedIn + 2,
            exchanged: before.exchanged + 2,
          });
          throw rollback;
        }),
      ),
    ).rejects.toBe(rollback);
  });
});

describe.skipIf(!reviewDb)('coupon redemption after reminders in PostgreSQL', () => {
  it('counts exact retained coupon snapshots once and guards immature, pre-send, and cross-member data', async () => {
    const rollback = new Error('rollback coupon reminder fixtures');
    await expect(
      reviewDb!.transaction((tx) =>
        withDbExecutor(tx, async () => {
          const before = (await getMemberStats()).expiryReminderCouponRedemption!;
          const now = Date.now();
          const date = (days: number) => new Date(now + days * 86_400_000);
          const [member, other] = await tx
            .insert(schema.members)
            .values([{ nickname: 'Reminder QA' }, { nickname: 'Other reminder QA' }])
            .returning({ id: schema.members.id });
          const terms = {
            name: 'Reminder stats QA',
            type: 'amount' as const,
            faceValue: 100,
            threshold: 0,
            maxDiscount: null,
          };
          const [coupon] = await tx.insert(schema.coupons).values(terms).returning();
          const fixtures = [
            { memberId: member.id, usedAt: date(-1), expireAt: date(-0.5) },
            { memberId: member.id, usedAt: null, expireAt: date(-0.5) },
            { memberId: member.id, usedAt: date(-3), expireAt: date(-1) },
            { memberId: member.id, usedAt: date(-0.5), expireAt: date(-1) },
            { memberId: member.id, usedAt: null, expireAt: date(1) },
            { memberId: member.id, usedAt: null, expireAt: date(-31) },
            { memberId: other.id, usedAt: date(-1), expireAt: date(-0.5) },
            { memberId: member.id, usedAt: null, expireAt: date(-0.5) },
          ];
          const [redeemed, unused, usedBefore, usedAfterExpiry, immature, outsideWindow, otherMember, suppressed] =
            await tx
              .insert(schema.memberCoupons)
              .values(
                fixtures.map((row) => ({
                  ...row,
                  terms,
                  couponId: coupon.id,
                  code: randomUUID().replaceAll('-', ''),
                  status: row.usedAt ? ('used' as const) : ('unused' as const),
                })),
              )
              .returning({ id: schema.memberCoupons.id });
          const eventKey = 'member.lifecycle.expiring';
          const recipients = [{ type: 'member' as const, id: member.id }];
          const [original, duplicate, denied, historical] = await tx
            .insert(schema.notificationOutbox)
            .values([
              {
                eventKey,
                recipients,
                vars: {
                  couponIds: [
                    redeemed.id,
                    unused.id,
                    usedBefore.id,
                    usedAfterExpiry.id,
                    immature.id,
                    outsideWindow.id,
                    otherMember.id,
                  ],
                },
                createdAt: date(-2),
              },
              { eventKey, recipients, vars: { couponIds: [redeemed.id, redeemed.id] }, createdAt: date(-0.75) },
              { eventKey, recipients, vars: { couponIds: [suppressed.id] }, createdAt: date(-2) },
              { eventKey, recipients, vars: { assets: '1 张优惠券' }, createdAt: date(-2) },
            ])
            .returning({ id: schema.notificationOutbox.id });
          await tx.insert(schema.notificationDispatches).values(
            [
              { outboxId: original.id, decision: 'sent', createdAt: date(-2) },
              { outboxId: duplicate.id, decision: 'sent', createdAt: date(-0.75) },
              { outboxId: denied.id, decision: 'suppressed', createdAt: date(-2) },
              { outboxId: historical.id, decision: 'sent', createdAt: date(-2) },
            ].map((row) => ({
              ...row,
              decision: row.decision as 'sent' | 'suppressed',
              eventKey,
              channel: 'inapp' as const,
              recipientType: 'member' as const,
              recipientId: member.id,
            })),
          );
          expect((await getMemberStats()).expiryReminderCouponRedemption).toEqual({
            reminded: before.reminded + 3,
            redeemed: before.redeemed + 1,
          });
          await tx
            .insert(schema.retentionPolicies)
            .values({ policyKey: 'notification_outbox', retentionDays: 20 })
            .onConflictDoUpdate({
              target: schema.retentionPolicies.policyKey,
              set: { enabled: true, retentionDays: 20 },
            });
          expect((await getMemberStats()).expiryReminderCouponRedemption).toBeNull();
          throw rollback;
        }),
      ),
    ).rejects.toBe(rollback);
  });
});
