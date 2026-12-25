import type { MemberSignRenewalInput } from '@zenith/shared/member';
import type {
  CapturePaymentPreauthInput,
  CreatePaymentPreauthInput,
  RefundPaymentDisputeInput,
} from '@zenith/shared/payment';
import { registerCommandEffectHandler, type CommandEffectResult } from '../worker';
import { runWithStoredCommandActor, type StoredCommandActor } from './actor';
import { deductMyRenewalNow, signRenewal, terminateMyRenewal } from '../../../services/member/member-renewal.service';
import { purchaseVip } from '../../../services/member/member-vip-purchase.service';
import { rechargeWallet } from '../../../services/member/member-wallet.service';
import {
  adminCreateContract,
  deductContractById,
  ensureWritableContract,
  recoverContract,
  terminateContract,
} from '../../../services/payment/payment-contract.service';
import {
  capturePreauth,
  createPreauth,
  recoverPreauth,
  releasePreauth,
} from '../../../services/payment/payment-preauth.service';
import { refundDispute, replyDispute, resolveDispute } from '../../../services/payment/payment-dispute.service';
import { payBizPayDemo } from '../../../services/payment/biz-pay-demo.service';
import { payByLink, type PayByLinkInput } from '../../../services/payment/payment-link.service';
import {
  createOpenPaymentIntent,
  createOpenPaymentRefund,
  type OpenPaymentPrincipal,
} from '../../../services/payment/payment-open.service';

type ActorPayload = { actor?: StoredCommandActor | null };

function actorOf(payload: unknown): StoredCommandActor | null {
  return ((payload as ActorPayload | null)?.actor ?? null) as StoredCommandActor | null;
}

export function registerPaymentOpsCommandEffects(): void {
  registerCommandEffectHandler('member.renewal.sign', async ({ payload }) => {
    const p = payload as ActorPayload & { memberId: number; input: MemberSignRenewalInput };
    const result = await runWithStoredCommandActor(actorOf(payload), () => signRenewal(p.memberId, p.input));
    return { data: result, resourceRef: { type: 'payment.contract', id: result.contract.id } };
  });

  registerCommandEffectHandler('member.renewal.terminate', async ({ payload }) => {
    const p = payload as ActorPayload & { memberId: number; applicationId: number };
    await runWithStoredCommandActor(actorOf(payload), () => terminateMyRenewal(p.memberId, p.applicationId));
    return { data: null };
  });

  registerCommandEffectHandler('member.renewal.deduct', async ({ payload }) => {
    const p = payload as ActorPayload & { memberId: number; applicationId: number };
    const result = await runWithStoredCommandActor(actorOf(payload), () =>
      deductMyRenewalNow(p.memberId, p.applicationId),
    );
    return { data: result };
  });

  registerCommandEffectHandler('member.vip.purchase', async ({ commandId, payload }) => {
    const p = payload as ActorPayload & { input: Parameters<typeof purchaseVip>[0]; clientIp?: string };
    const result = await runWithStoredCommandActor(actorOf(payload), () =>
      purchaseVip(p.input, p.clientIp, `command:${commandId}`),
    );
    return {
      data: result,
      resourceRef: { type: 'payment.intent', id: result.paymentNo },
    } satisfies CommandEffectResult;
  });

  registerCommandEffectHandler('member.self.recharge', async ({ commandId, payload }) => {
    const p = payload as ActorPayload & {
      memberId: number;
      input: Parameters<typeof rechargeWallet>[1];
      clientIp?: string;
    };
    const result = await runWithStoredCommandActor(actorOf(payload), () =>
      rechargeWallet(p.memberId, p.input, p.clientIp, { allocationKey: `command:${commandId}` }),
    );
    return { data: result };
  });

  registerCommandEffectHandler('payment.contract.create', async ({ payload }) => {
    const p = payload as ActorPayload & { input: Parameters<typeof adminCreateContract>[0] };
    const result = await runWithStoredCommandActor(actorOf(payload), () => adminCreateContract(p.input));
    return { data: result, resourceRef: { type: 'payment.contract', id: result.contract.id } };
  });

  registerCommandEffectHandler('payment.contract.terminate', async ({ payload }) => {
    const p = payload as ActorPayload & { id: number; applicationId: number };
    const result = await runWithStoredCommandActor(actorOf(payload), async () => {
      const row = await ensureWritableContract(p.id, p.applicationId);
      return terminateContract(row);
    });
    return { data: result, resourceRef: { type: 'payment.contract', id: result.id } };
  });

  registerCommandEffectHandler('payment.contract.deduct', async ({ payload }) => {
    const p = payload as ActorPayload & { id: number; applicationId: number };
    const result = await runWithStoredCommandActor(actorOf(payload), () => deductContractById(p.id, p.applicationId));
    return { data: result, resourceRef: { type: 'payment.contract', id: result.contract.id } };
  });

  registerCommandEffectHandler('payment.contract.recover', async ({ payload }) => {
    const p = payload as ActorPayload & { id: number; applicationId: number };
    const result = await runWithStoredCommandActor(actorOf(payload), () => recoverContract(p.id, p.applicationId));
    return { data: result, resourceRef: { type: 'payment.contract', id: result.id } };
  });

  registerCommandEffectHandler('payment.preauth.create', async ({ payload }) => {
    const p = payload as ActorPayload & { input: CreatePaymentPreauthInput };
    const result = await runWithStoredCommandActor(actorOf(payload), () => createPreauth(p.input));
    return { data: result, resourceRef: { type: 'payment.preauth', id: result.id } };
  });

  registerCommandEffectHandler('payment.preauth.capture', async ({ payload }) => {
    const p = payload as ActorPayload & { id: number; applicationId: number; input: CapturePaymentPreauthInput };
    const result = await runWithStoredCommandActor(actorOf(payload), () =>
      capturePreauth(p.id, p.applicationId, p.input),
    );
    return { data: result, resourceRef: { type: 'payment.preauth', id: result.id } };
  });

  registerCommandEffectHandler('payment.preauth.release', async ({ payload }) => {
    const p = payload as ActorPayload & { id: number; applicationId: number };
    const result = await runWithStoredCommandActor(actorOf(payload), () => releasePreauth(p.id, p.applicationId));
    return { data: result, resourceRef: { type: 'payment.preauth', id: result.id } };
  });

  registerCommandEffectHandler('payment.preauth.recover', async ({ payload }) => {
    const p = payload as ActorPayload & { id: number; applicationId: number };
    const result = await runWithStoredCommandActor(actorOf(payload), () => recoverPreauth(p.id, p.applicationId));
    return { data: result, resourceRef: { type: 'payment.preauth', id: result.id } };
  });

  registerCommandEffectHandler('payment.dispute.reply', async ({ payload }) => {
    const p = payload as ActorPayload & { id: number; content: string };
    const result = await runWithStoredCommandActor(actorOf(payload), () => replyDispute(p.id, p.content));
    return { data: result, resourceRef: { type: 'payment.dispute', id: p.id } };
  });

  registerCommandEffectHandler('payment.dispute.resolve', async ({ payload }) => {
    const p = payload as ActorPayload & { id: number; remark?: string };
    const result = await runWithStoredCommandActor(actorOf(payload), () => resolveDispute(p.id, p.remark));
    return { data: result, resourceRef: { type: 'payment.dispute', id: p.id } };
  });

  registerCommandEffectHandler('payment.dispute.refund', async ({ payload }) => {
    const p = payload as ActorPayload & { id: number; input: RefundPaymentDisputeInput };
    const result = await runWithStoredCommandActor(actorOf(payload), () => refundDispute(p.id, p.input));
    return { data: result, resourceRef: { type: 'payment.dispute', id: p.id } };
  });

  registerCommandEffectHandler('biz.pay-demo.pay', async ({ payload }) => {
    const p = payload as ActorPayload & {
      id: number;
      input: Parameters<typeof payBizPayDemo>[1];
      clientIp?: string;
    };
    const result = await runWithStoredCommandActor(actorOf(payload), () => payBizPayDemo(p.id, p.input, p.clientIp));
    return { data: result, resourceRef: { type: 'biz_pay_demo', id: p.id } };
  });

  registerCommandEffectHandler('open.payment.intent.create', async ({ commandId, payload }) => {
    const p = payload as {
      principal: OpenPaymentPrincipal;
      data: Parameters<typeof createOpenPaymentIntent>[0]['data'];
      clientIp?: string;
    };
    const result = await createOpenPaymentIntent({
      principal: p.principal,
      data: p.data,
      clientIp: p.clientIp,
      allocationKey: `command:${commandId}`,
    });
    return {
      data: result,
      resourceRef: { type: 'payment.intent', id: result.intent.paymentNo },
    };
  });

  registerCommandEffectHandler('open.payment.refund.create', async ({ commandId, payload }) => {
    const p = payload as {
      principal: OpenPaymentPrincipal;
      data: Parameters<typeof createOpenPaymentRefund>[0]['data'];
    };
    const result = await createOpenPaymentRefund({
      principal: p.principal,
      data: p.data,
      allocationKey: `command:${commandId}`,
    });
    return {
      data: result,
      resourceRef: { type: 'payment.refund', id: result.refundNo },
    };
  });

  registerCommandEffectHandler('payment.link.pay', async ({ payload }) => {
    const p = payload as { token: string; input: PayByLinkInput };
    const result = await payByLink(p.token, p.input);
    return { data: result, resourceRef: { type: 'payment.link_session', id: result.sessionToken } };
  });
}
