import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { HTTPException } from 'hono/http-exception';
import {
  MEMBER_VIP_PURCHASE_BIZ_TYPE,
  type MemberVipPurchaseOffer,
  type memberVipPurchaseSchema,
} from '@zenith/shared/member';
import { config } from '../../config';
import { formatNullableDateTime } from '../../lib/datetime';
import { currentMember } from '../../lib/member-context';
import { getSettings } from '../../lib/settings';
import { createPayment } from '../payment/payment.service';
import { ensureMemberExists } from './member-auth.service';
import { listMemberPaymentOptions } from './member-payment-options.service';

async function resolveOffer() {
  const { vipPurchaseApplicationId, vipPurchaseAmount, vipPurchaseDays } = await getSettings('member');
  if (!vipPurchaseApplicationId || vipPurchaseAmount <= 0) return null;
  const app = (await listMemberPaymentOptions()).find((item) => item.id === vipPurchaseApplicationId);
  const methods = app?.cashierMethods.filter(({ method }) => !['wechat_jsapi', 'alipay_jsapi'].includes(method)) ?? [];
  if (!app || !methods.length) return null;
  return {
    applicationId: app.id,
    offer: { name: 'VIP 会员', amount: vipPurchaseAmount, days: vipPurchaseDays, methods },
  };
}

export async function getVipPurchaseOffer(): Promise<MemberVipPurchaseOffer | null> {
  return (await resolveOffer())?.offer ?? null;
}

export async function getMyVipStatus() {
  const member = await ensureMemberExists(currentMember().memberId);
  return {
    vipExpireAt: formatNullableDateTime(member.vipExpireAt),
    vipStatus: !member.vipExpireAt
      ? ('none' as const)
      : member.vipExpireAt > new Date()
        ? ('active' as const)
        : ('expired' as const),
  };
}

export async function purchaseVip(
  input: z.output<typeof memberVipPurchaseSchema>,
  clientIp?: string,
  allocationKey?: string,
) {
  const { memberId, tenantId } = currentMember();
  const configuration = await resolveOffer();
  if (!configuration?.offer.methods.some(({ method }) => method === input.payMethod)) {
    throw new HTTPException(409, { message: '该 VIP 方案或支付方式当前不可用' });
  }
  const { offer, applicationId } = configuration;
  const returnUrl = new URL('/member.html#/payment-orders', config.payment.cashierBaseUrl).toString();
  const receivableToken = allocationKey ?? randomUUID();
  return createPayment({
    bizType: MEMBER_VIP_PURCHASE_BIZ_TYPE,
    bizId: String(memberId),
    receivableKey: `${memberId}:${receivableToken}`,
    subject: `${offer.name} · ${offer.days} 天`,
    applicationId,
    amount: offer.amount,
    currency: 'CNY',
    payMethod: input.payMethod,
    allocationKey: `member-vip:${memberId}:${receivableToken}`,
    expireMinutes: 30,
    returnUrl,
    tenantId: tenantId ?? null,
    clientIp,
    memberVipTerms: { period: 'custom', customDays: offer.days, contractNo: null },
  });
}
