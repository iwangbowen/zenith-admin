import { eq } from 'drizzle-orm';
import type { CommandResourceRef } from '@zenith/shared/core';
import type { PaymentRefundResult } from '@zenith/shared/payment';
import { paymentIntents, paymentOrders, paymentRefunds, paymentTransfers } from '../../../db/schema';
import { requireRow } from '../../db-assert';
import { registerCommandFinalizer } from '../execute';
import { registerCommandEffectHandler } from '../worker';
import { submitPaymentAttempt } from '../../../services/payment/orders';
import { executeRefundChannelById } from '../../../services/payment/refunds';
import { executeTransferById, mapTransfer } from '../../../services/payment/payment-transfer.service';
import {
  executeSharingReversalById,
  getSharingReversalInternal,
} from '../../../services/payment/payment-sharing-reversal.service';

function refId(ref: CommandResourceRef | null, type: string): number {
  if (!ref || ref.type !== type) throw new Error(`命令缺少 ${type} 资源引用`);
  const id = Number(ref.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`命令 ${type} 资源引用非法`);
  return id;
}

export function registerPaymentCommandEffects(): void {
  registerCommandEffectHandler('payment.order.channel', async ({ payload }) => {
    const attemptId = Number((payload as { attemptId?: unknown } | null)?.attemptId);
    if (!Number.isSafeInteger(attemptId) || attemptId <= 0) throw new Error('支付下单 effect 缺少 attemptId');
    const result = await submitPaymentAttempt(attemptId);
    return { data: result, resourceRef: { type: 'payment.order', id: attemptId } };
  });

  registerCommandEffectHandler('payment.refund.channel', async ({ payload }) => {
    const refundId = Number((payload as { refundId?: unknown } | null)?.refundId);
    if (!Number.isSafeInteger(refundId) || refundId <= 0) throw new Error('退款 effect 缺少 refundId');
    const result = await executeRefundChannelById(refundId);
    return { data: result, resourceRef: { type: 'payment.refund', id: refundId } };
  });

  registerCommandEffectHandler('payment.transfer.channel', async ({ payload }) => {
    const transferId = Number((payload as { transferId?: unknown } | null)?.transferId);
    if (!Number.isSafeInteger(transferId) || transferId <= 0) throw new Error('转账 effect 缺少 transferId');
    const result = await executeTransferById(transferId);
    return { data: result, resourceRef: { type: 'payment.transfer', id: transferId } };
  });

  registerCommandEffectHandler('payment.sharing.reversal.channel', async ({ payload }) => {
    const reversalId = Number((payload as { reversalId?: unknown } | null)?.reversalId);
    if (!Number.isSafeInteger(reversalId) || reversalId <= 0) throw new Error('分账冲正 effect 缺少 reversalId');
    const result = await executeSharingReversalById(reversalId);
    return { data: result, resourceRef: { type: 'payment.sharing_reversal', id: reversalId } };
  });

  registerCommandFinalizer('payment.order.create', async ({ tx, resourceRef }) => {
    const attemptId = refId(resourceRef, 'payment.order');
    const [order] = await tx.select().from(paymentOrders).where(eq(paymentOrders.id, attemptId)).limit(1);
    requireRow(order, '支付订单不存在', 404);
    const [intent] = await tx.select().from(paymentIntents).where(eq(paymentIntents.id, order.intentId)).limit(1);
    requireRow(intent, '支付意图不存在', 404);
    if (!order.payParams) throw new Error('支付渠道下单结果尚未生成');
    return {
      data: { orderNo: order.orderNo, paymentNo: intent.paymentNo, payParams: order.payParams },
      resourceRef,
    };
  });

  for (const commandType of ['payment.refund.create', 'payment.refund.approve']) {
    registerCommandFinalizer(commandType, async ({ tx, resourceRef }) => {
      const refundId = refId(resourceRef, 'payment.refund');
      const [row] = await tx.select().from(paymentRefunds).where(eq(paymentRefunds.id, refundId)).limit(1);
      requireRow(row, '退款记录不存在', 404);
      const data: PaymentRefundResult = { refundNo: row.refundNo, status: row.status };
      return { data, resourceRef };
    });
  }

  for (const commandType of ['payment.transfer.create', 'payment.transfer.approve']) {
    registerCommandFinalizer(commandType, async ({ tx, resourceRef }) => {
      const transferId = refId(resourceRef, 'payment.transfer');
      const [row] = await tx.select().from(paymentTransfers).where(eq(paymentTransfers.id, transferId)).limit(1);
      requireRow(row, '转账单不存在', 404);
      return { data: mapTransfer(row), resourceRef };
    });
  }

  registerCommandFinalizer('payment.sharing.reversal.create', async ({ resourceRef }) => {
    const reversalId = refId(resourceRef, 'payment.sharing_reversal');
    const data = await withDbExecutorSafe(reversalId);
    return { data, resourceRef };
  });
}

async function withDbExecutorSafe(reversalId: number) {
  // finalizeDurableCommand wraps finalizer in withDbExecutor(tx), so db points at the command tx.
  return getSharingReversalInternal(reversalId);
}
