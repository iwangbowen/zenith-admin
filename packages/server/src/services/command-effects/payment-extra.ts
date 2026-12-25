import { resolvePaymentException } from '../payment/payment-exception.service';
import { submitStatementImport } from '../payment/payment-recon-tasks';
import { closeOrderById, refreshOrderById } from '../payment/queries';
import { refreshRefundById } from '../payment/refunds';
import { syncTransferStatus } from '../payment/payment-transfer.service';
import { dispatchSharing } from '../payment/payment-sharing.service';
import { querySharingReversal } from '../payment/payment-sharing-reversal.service';
import { testSubscription } from '../open-platform/app-webhooks.service';
import { inputBody, inputParams, registerPayloadEffect } from './payload';

export function registerPaymentExtraCommandEffects(): void {
  registerPayloadEffect('payment.ops.exceptions.id.handle.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    const body = inputBody(input) as Parameters<typeof resolvePaymentException>[1];
    return resolvePaymentException(id, body);
  });

  registerPayloadEffect('payment.orders.id.query.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return refreshOrderById(id);
  });

  registerPayloadEffect('payment.orders.id.close.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    await closeOrderById(id);
    return null;
  });

  registerPayloadEffect('payment.refunds.id.query.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return refreshRefundById(id);
  });

  registerPayloadEffect('payment.transfers.id.query.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return syncTransferStatus(id);
  });

  registerPayloadEffect('payment.recon.imports.post', async ({ input }) => {
    const body = inputBody(input) as Parameters<typeof submitStatementImport>[0];
    return submitStatementImport(body);
  });

  registerPayloadEffect('payment.sharing.orders.post', async ({ input }) => {
    const body = inputBody(input) as unknown as Parameters<typeof dispatchSharing>[0];
    return dispatchSharing(body);
  });

  registerPayloadEffect('payment.sharing.reversals.id.query.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return querySharingReversal(id);
  });

  registerPayloadEffect('open-platform.app-webhooks.test', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return testSubscription(id, 'all');
  });

  registerPayloadEffect('payment.webhooks.test', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return testSubscription(id, 'payment');
  });
}
