import type { PaymentEvent } from '../../lib/payment-event';
import { registerEventConsumer } from '../../lib/domain-events/registry';
import { formatDateTime } from '../../lib/datetime';
import { rememberTransactionEffect } from '../../lib/transaction-effects';
import { sendToUser } from '../../lib/ws-manager';

let registered = false;
function readPaymentEvent(fact: { eventId: string; occurredAt: Date; payload: Record<string, unknown> }): PaymentEvent {
  const payload = fact.payload as unknown as PaymentEvent;
  if (!payload.type || !payload.orderNo || !payload.bizType || !payload.bizId)
    throw new Error('Payment event snapshot is incomplete');
  return { ...payload, eventId: fact.eventId, occurredAt: formatDateTime(fact.occurredAt) };
}

function paymentWsMessage(event: PaymentEvent): Parameters<typeof sendToUser>[1] {
  switch (event.type) {
    case 'payment.succeeded':
      return {
        type: 'payment:success',
        payload: { orderNo: event.orderNo, bizType: event.bizType, bizId: event.bizId, amount: event.amount },
      };
    case 'payment.closed':
      return {
        type: 'payment:closed',
        payload: { orderNo: event.orderNo, bizType: event.bizType, bizId: event.bizId },
      };
    case 'payment.failed':
      return {
        type: 'payment:failed',
        payload: { orderNo: event.orderNo, bizType: event.bizType, bizId: event.bizId },
      };
    case 'refund.succeeded':
      return {
        type: 'payment:refunded',
        payload: { orderNo: event.orderNo, refundNo: event.refundNo!, refundAmount: event.refundAmount ?? 0 },
      };
    case 'refund.failed':
      return {
        type: 'payment:refund-failed',
        payload: { orderNo: event.orderNo, refundNo: event.refundNo!, refundAmount: event.refundAmount ?? 0 },
      };
  }
}

/** Payment facts have one local settlement consistency unit; optional handoffs follow it. */
export function registerPaymentEventConsumers(): void {
  if (registered) return;
  registered = true;
  registerEventConsumer({
    key: 'payment.local-settlement',
    matches: (event) => event.domain === 'payment',
    handle: async (tx, fact) => {
      await (await import('./payment-local-settlement.service')).settlePaymentEventWithin(tx, readPaymentEvent(fact));
      return { outcome: 'completed' };
    },
  });
  registerEventConsumer({
    key: 'payment.ws',
    after: ['payment.local-settlement'],
    matches: (event) => event.domain === 'payment',
    handle: async (tx, fact) => {
      const event = readPaymentEvent(fact);
      if (!event.userId) return { outcome: 'skipped', reason: 'no online recipient' };
      rememberTransactionEffect(tx, `payment-ws:${event.eventId}:${event.userId}`, async () => {
        sendToUser(event.userId!, paymentWsMessage(event));
      });
      return { outcome: 'completed' };
    },
  });
  registerEventConsumer({
    key: 'payment.open-webhook',
    after: ['payment.local-settlement'],
    matches: (event) => event.domain === 'payment',
    handle: async (tx, fact) => {
      const ids = await (
        await import('./payment-open-webhook-bridge.service')
      ).preparePaymentOpenWebhookWithin(tx, readPaymentEvent(fact));
      return ids.length
        ? { outcome: 'handed_off', refs: { deliveryIds: ids } }
        : { outcome: 'skipped', reason: 'payment application is not bound to an open client' };
    },
  });
  registerEventConsumer({
    key: 'payment.sharing.prepare',
    after: ['payment.local-settlement'],
    matches: (event) => event.domain === 'payment' && event.eventType === 'payment.succeeded',
    handle: async (tx, fact) => {
      const ids = await (
        await import('./payment-sharing.service')
      ).prepareAutomaticSharingWithin(tx, readPaymentEvent(fact));
      return ids.length
        ? { outcome: 'handed_off', refs: { sharingOrderIds: ids } }
        : { outcome: 'skipped', reason: 'no automatic sharing receiver' };
    },
  });
}

export function __resetPaymentEventConsumersForTest(): void {
  registered = false;
}
