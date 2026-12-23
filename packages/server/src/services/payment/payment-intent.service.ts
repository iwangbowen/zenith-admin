import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import {
  paymentAttemptRequests,
  paymentIntents,
  paymentOrders,
  type PaymentIntentRow,
  type PaymentOrderRow,
} from '../../db/schema';
import type { DbExecutor, DbTransaction } from '../../db/types';
import { requireRow } from '../../lib/db-assert';
import { exactTenantCondition } from '../../lib/tenant';

export const ACTIVE_PAYMENT_ATTEMPTS = ['pending', 'paying', 'unknown'] as const;

type RequestScope = Pick<PaymentIntentRow, 'tenantId' | 'appId'>;

export async function findPaymentAttemptRequest(executor: DbExecutor, scope: RequestScope, key: string | null) {
  if (!key) return undefined;
  const [row] = await executor
    .select({
      attemptId: paymentAttemptRequests.attemptId,
      requestHash: paymentAttemptRequests.requestHash,
    })
    .from(paymentAttemptRequests)
    .where(
      and(
        exactTenantCondition(paymentAttemptRequests.tenantId, scope.tenantId),
        eq(paymentAttemptRequests.appId, scope.appId),
        eq(paymentAttemptRequests.idempotencyKey, key),
      ),
    )
    .limit(1);
  return row;
}

export async function bindPaymentAttemptRequest(
  tx: DbTransaction,
  attempt: PaymentOrderRow,
  key: string | null,
  requestHash: string,
) {
  if (!key) return;
  const [inserted] = await tx
    .insert(paymentAttemptRequests)
    .values({
      appId: attempt.appId,
      tenantId: attempt.tenantId,
      attemptId: attempt.id,
      idempotencyKey: key,
      requestHash,
    })
    .onConflictDoNothing()
    .returning({ id: paymentAttemptRequests.id });
  if (inserted) return;
  const existing = await findPaymentAttemptRequest(tx, attempt, key);
  if (existing?.attemptId !== attempt.id || existing.requestHash !== requestHash) {
    throw new HTTPException(409, { message: '同一幂等键对应的支付请求不一致' });
  }
}

type IntentInput = Pick<
  PaymentIntentRow,
  'tenantId' | 'appId' | 'environment' | 'kind' | 'bizType' | 'bizId' | 'receivableKey' | 'amount' | 'currency'
>;

export function paymentIntentBusinessScope(input: Omit<IntentInput, 'amount' | 'bizId'>) {
  return and(
    exactTenantCondition(paymentIntents.tenantId, input.tenantId),
    eq(paymentIntents.appId, input.appId),
    eq(paymentIntents.environment, input.environment),
    eq(paymentIntents.kind, input.kind),
    eq(paymentIntents.bizType, input.bizType),
    eq(paymentIntents.receivableKey, input.receivableKey),
    eq(paymentIntents.currency, input.currency),
  );
}

export async function ensurePaymentIntentWithin(tx: DbTransaction, input: IntentInput): Promise<PaymentIntentRow> {
  await tx.insert(paymentIntents).values(input).onConflictDoNothing();
  const [row] = await tx.select().from(paymentIntents).where(paymentIntentBusinessScope(input)).for('update').limit(1);
  const intent = requireRow(row, '支付单创建失败', 409);
  if (intent.amount !== input.amount || intent.bizId !== input.bizId) {
    throw new HTTPException(409, { message: '同一业务应收的金额和业务标识不可变更' });
  }
  return intent;
}

export async function findSuccessfulAttempt(
  executor: DbExecutor,
  intent: Pick<PaymentIntentRow, 'id' | 'tenantId'>,
): Promise<PaymentOrderRow | undefined> {
  const [row] = await executor
    .select()
    .from(paymentOrders)
    .where(
      and(
        eq(paymentOrders.intentId, intent.id),
        exactTenantCondition(paymentOrders.tenantId, intent.tenantId),
        eq(paymentOrders.exceptionalPayment, false),
        isNotNull(paymentOrders.paidAt),
      ),
    )
    .limit(1);
  return row;
}

export async function findActiveAttempt(
  executor: DbExecutor,
  intent: Pick<PaymentIntentRow, 'id' | 'tenantId'>,
): Promise<PaymentOrderRow | undefined> {
  const [row] = await executor
    .select()
    .from(paymentOrders)
    .where(
      and(
        eq(paymentOrders.intentId, intent.id),
        exactTenantCondition(paymentOrders.tenantId, intent.tenantId),
        inArray(paymentOrders.status, ACTIVE_PAYMENT_ATTEMPTS),
      ),
    )
    .limit(1);
  return row;
}

export async function findLatestAttempt(
  executor: DbExecutor,
  intent: Pick<PaymentIntentRow, 'id' | 'tenantId'>,
): Promise<PaymentOrderRow | undefined> {
  const [row] = await executor
    .select()
    .from(paymentOrders)
    .where(
      and(
        eq(paymentOrders.intentId, intent.id),
        exactTenantCondition(paymentOrders.tenantId, intent.tenantId),
        eq(paymentOrders.exceptionalPayment, false),
      ),
    )
    .orderBy(desc(paymentOrders.id))
    .limit(1);
  return row;
}
