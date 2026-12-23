import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { MEMBER_VIP_PURCHASE_BIZ_TYPE } from '@zenith/shared/member';
import type { CmsPageBlock } from '@zenith/shared/cms';
import { withDbExecutor } from '../../db';
import { createPgClient } from '../../db/client';
import * as schema from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import type { PaymentEvent } from '../../lib/payment-event';
import { filterCmsPageBlocksForViewer } from '../cms/cms-page-blocks';
import { hasCmsPageVip } from '../cms/cms-page-vip';
import { settlePaymentEventWithin } from '../payment/payment-local-settlement.service';
import { Hono } from 'hono';
import { contextStorage } from 'hono/context-storage';
import type { MemberAuthEnv } from '../../middleware/member-auth';
import { listMyMemberPaymentOrders } from './member-payment-orders.service';

const databaseUrl = process.env.TEST_MEMBER_VIP_DATABASE_URL;
if (databaseUrl) {
  const target = new URL(databaseUrl);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) || target.pathname !== '/zenith_vip_review') {
    throw new Error('VIP settlement integration requires a disposable local zenith_vip_review database');
  }
}
const client = databaseUrl ? createPgClient(databaseUrl, { max: 1, onnotice: () => undefined }) : null;
const reviewDb = client ? drizzle(client, { schema, casing: 'snake_case' }) : null;
afterAll(async () => {
  await client?.end();
});

async function createFixture(tx: DbTransaction) {
  const uniqueKey = randomUUID();
  const [tenant] = await tx
    .insert(schema.tenants)
    .values({ name: 'VIP settlement QA', code: `vip-${uniqueKey.slice(0, 8)}` })
    .returning();
  const tenantId = tenant.id;
  const [member] = await tx
    .insert(schema.members)
    .values({ nickname: 'VIP settlement QA', tenantId })
    .returning({ id: schema.members.id });
  const [openClient] = await tx
    .insert(schema.oauth2Clients)
    .values({ name: 'VIP settlement QA', clientId: uniqueKey, environment: 'sandbox', tenantId })
    .returning();
  const [account] = await tx
    .insert(schema.paymentChannelAccounts)
    .values({ name: 'VIP sandbox QA', merchantId: uniqueKey, channel: 'alipay', environment: 'sandbox', tenantId })
    .returning();
  const [channel] = await tx
    .insert(schema.paymentChannelConfigs)
    .values({
      channelAccountId: account.id,
      name: 'VIP sandbox QA',
      channel: 'alipay',
      callbackToken: uniqueKey,
      sandboxNotifySecretEncrypted: 'test-only',
      sandbox: true,
      tenantId,
    })
    .returning();
  const [app] = await tx
    .insert(schema.paymentApps)
    .values({ name: 'VIP settlement QA', openClientId: openClient.id, alipayConfigId: channel.id, tenantId })
    .returning();

  async function paidOrder(amount: number, days: number, paidAt: Date) {
    const orderNo = randomUUID();
    const biz = { bizType: MEMBER_VIP_PURCHASE_BIZ_TYPE, bizId: String(member.id) };
    const [intent] = await tx
      .insert(schema.paymentIntents)
      .values({
        ...biz,
        appId: app.id,
        tenantId,
        kind: 'checkout',
        environment: 'sandbox',
        receivableKey: orderNo,
        amount,
        currency: 'CNY',
      })
      .returning();
    const [order] = await tx
      .insert(schema.paymentOrders)
      .values({
        ...biz,
        intentId: intent.id,
        appId: app.id,
        tenantId,
        channelAccountId: account.id,
        channelConfigId: channel.id,
        orderNo,
        outTradeNo: orderNo,
        subject: 'VIP settlement QA',
        amount,
        paidAmount: amount,
        paidAt,
        feeAmount: 0,
        channel: 'alipay',
        payMethod: 'alipay_wap',
        status: 'success',
        memberVipTerms: { period: 'custom', customDays: days, contractNo: null },
      })
      .returning();
    const event: PaymentEvent = {
      ...biz,
      eventId: randomUUID(),
      type: 'payment.succeeded',
      occurredAt: paidAt.toISOString(),
      orderNo,
      outTradeNo: order.outTradeNo,
      amount,
      currency: order.currency,
      channel: order.channel,
      channelConfigId: channel.id,
      appId: app.id,
      tenantId,
      payMethod: order.payMethod,
    };
    return { order, event };
  }

  async function refundOrder(
    { order, event }: Awaited<ReturnType<typeof paidOrder>>,
    refundAmount: number,
    full: boolean,
  ) {
    const refundNo = randomUUID();
    const refundedAt = new Date();
    await tx.insert(schema.paymentRefunds).values({
      refundNo,
      outRefundNo: refundNo,
      orderNo: order.orderNo,
      orderId: order.id,
      channel: order.channel,
      channelAccountId: account.id,
      refundAmount,
      totalAmount: order.amount,
      status: 'success',
      refundedAt,
      tenantId,
    });
    if (full)
      await tx.update(schema.paymentOrders).set({ status: 'refunded' }).where(eq(schema.paymentOrders.id, order.id));
    return {
      ...event,
      eventId: randomUUID(),
      type: 'refund.succeeded' as const,
      occurredAt: refundedAt.toISOString(),
      refundNo,
      refundAmount,
    };
  }

  return { memberId: member.id, tenantId, paidOrder, refundOrder };
}

const blocks: CmsPageBlock[] = [
  { id: 'public', type: 'richtext', props: { html: '<p>Public</p>' } },
  { id: 'vip', type: 'richtext', props: { html: '<p>VIP</p>' }, displayCondition: { audience: 'vip' } },
];

describe.skipIf(!reviewDb)('VIP payment settlement and CMS entitlements', () => {
  it('settles both paid snapshots once and recomputes CMS access after refunds and replays', async () => {
    const rollback = new Error('rollback VIP settlement fixture');
    await expect(
      reviewDb!.transaction((tx) =>
        withDbExecutor(tx, async () => {
          const { memberId, tenantId, paidOrder, refundOrder } = await createFixture(tx);
          const ordersApp = new Hono<MemberAuthEnv>();
          ordersApp.use(contextStorage());
          ordersApp.get('/', async (c) => {
            c.set('member', { memberId, tenantId, type: 'member', identifier: 'qa', jti: 'qa' });
            return c.json(await listMyMemberPaymentOrders({ page: 1, pageSize: 10 }));
          });
          const initialPaidAt = new Date();
          const laterPaidAt = new Date(initialPaidAt.getTime() + 1_000);
          const first = await paidOrder(1_000, 12, initialPaidAt);
          const second = await paidOrder(2_000, 25, laterPaidAt);
          const grants = () =>
            tx
              .select()
              .from(schema.memberVipRenewals)
              .where(eq(schema.memberVipRenewals.memberId, memberId))
              .orderBy(asc(schema.memberVipRenewals.paidAt));
          const expiry = async () =>
            (
              await tx
                .select({ at: schema.members.vipExpireAt })
                .from(schema.members)
                .where(eq(schema.members.id, memberId))
            )[0]?.at;
          const cmsBlocks = async () =>
            filterCmsPageBlocksForViewer(blocks, {
              member: true,
              vip: await hasCmsPageVip({ memberId, tenantId }),
            }).map(({ id }) => id);
          const addDays = (base: Date, days: number) => base.getTime() + days * 86_400_000;

          expect(await cmsBlocks()).toEqual(['public']);
          await settlePaymentEventWithin(tx, second.event);
          expect((await expiry())?.getTime()).toBe(addDays(laterPaidAt, 25));
          await settlePaymentEventWithin(tx, first.event);
          await settlePaymentEventWithin(tx, second.event);
          expect((await expiry())?.getTime()).toBe(addDays(initialPaidAt, 37));
          expect((await grants()).map(({ orderNo, customDays, amount }) => ({ orderNo, customDays, amount }))).toEqual([
            { orderNo: first.order.orderNo, customDays: 12, amount: 1_000 },
            { orderNo: second.order.orderNo, customDays: 25, amount: 2_000 },
          ]);
          expect(await cmsBlocks()).toEqual(['public', 'vip']);
          expect(await hasCmsPageVip({ memberId, tenantId: null })).toBe(false);
          expect(await (await ordersApp.request('/')).json()).toMatchObject({
            total: 2,
            list: [
              expect.objectContaining({ type: 'vip', fulfillmentStatus: 'completed' }),
              expect.objectContaining({ type: 'vip', fulfillmentStatus: 'completed' }),
            ],
          });

          const partial = await refundOrder(first, 400, false);
          await settlePaymentEventWithin(tx, partial);
          expect((await expiry())?.getTime()).toBe(addDays(initialPaidAt, 37));
          const firstRefund = await refundOrder(first, 600, true);
          await settlePaymentEventWithin(tx, firstRefund);
          await settlePaymentEventWithin(tx, firstRefund);
          expect((await expiry())?.getTime()).toBe(addDays(laterPaidAt, 25));
          expect(await cmsBlocks()).toEqual(['public', 'vip']);

          const secondRefund = await refundOrder(second, 2_000, true);
          await settlePaymentEventWithin(tx, secondRefund);
          await settlePaymentEventWithin(tx, secondRefund);
          await settlePaymentEventWithin(tx, first.event);
          expect(await expiry()).toBeNull();
          expect((await grants()).map(({ revokedAt }) => revokedAt)).toEqual([expect.any(Date), expect.any(Date)]);
          expect(await cmsBlocks()).toEqual(['public']);
          expect(await (await ordersApp.request('/')).json()).toMatchObject({
            total: 2,
            list: [
              expect.objectContaining({ refundAmount: 2_000, fulfillmentStatus: 'revoked' }),
              expect.objectContaining({ refundAmount: 1_000, fulfillmentStatus: 'revoked' }),
            ],
          });
          throw rollback;
        }),
      ),
    ).rejects.toBe(rollback);
  });
});
