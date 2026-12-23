import { tenants, paymentMethodConfigs, paymentDeductPlans } from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_PAYMENT_METHOD_CONFIGS } from '@zenith/shared/seed';
import type { PaymentChannel, PaymentMethod } from '@zenith/shared/payment';
import { SEED_PAYMENT_DEDUCT_PLANS } from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedPaymentConfigs(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── 支付方式配置（数据来源：@zenith/shared SEED_PAYMENT_METHOD_CONFIGS）─────────
  const paymentTenantIds = [null, ...(await db.select({ id: tenants.id }).from(tenants)).map((row) => row.id)];
  await db
    .insert(paymentMethodConfigs)
    .values(
      paymentTenantIds.flatMap((tenantId) =>
        SEED_PAYMENT_METHOD_CONFIGS.map(({ method, channel, label, icon, enabled, sort }) => ({
          method: method as PaymentMethod,
          channel: channel as PaymentChannel,
          label,
          icon,
          enabled,
          sort,
          tenantId,
        })),
      ),
    )
    .onConflictDoNothing();
  logger.info('  ✔ Payment method configs seeded (onConflictDoNothing)');

  // ─── 扣款计划（数据来源：@zenith/shared SEED_PAYMENT_DEDUCT_PLANS）──────────────
  await db
    .insert(paymentDeductPlans)
    .overridingSystemValue()
    .values(
      SEED_PAYMENT_DEDUCT_PLANS.map(({ id, name, period, customDays, amount, maxRetries, status, remark }) => ({
        id,
        name,
        period,
        customDays,
        amount,
        maxRetries,
        status,
        remark,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('payment_deduct_plans_id_seq', GREATEST((SELECT MAX(id) FROM payment_deduct_plans), 1))`,
  );
  logger.info('  ✔ Payment deduct plans seeded (onConflictDoNothing)');
}
