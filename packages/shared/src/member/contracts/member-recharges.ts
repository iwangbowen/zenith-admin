import * as z from 'zod';
import { dateRangeBound, keywordQuery, paginated, paginationQuery, queryEnum } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { sensitive } from '../../core/sensitive';
import { PAYMENT_CHANNELS, PAYMENT_ORDER_STATUSES } from '../../payment/constants';
import { MEMBER_RECHARGE_STATUSES } from '../constants';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 会员充值记录：支付订单（bizType = member_recharge）的会员视图 */
export const memberRechargeSchema = z
  .object({
    id: z.int(),
    orderNo: z.string(),
    outTradeNo: z.string(),
    channelTradeNo: z.string().nullable(),
    memberId: z.int().nullable(),
    memberNickname: z.string().nullable(),
    memberPhone: sensitive(z.string().nullable(), 'phone', '会员手机号'),
    subject: z.string(),
    amount: z.int().meta({ description: '充值金额（分）' }),
    channel: z.enum(PAYMENT_CHANNELS),
    payMethod: z.string(),
    status: z.enum(PAYMENT_ORDER_STATUSES),
    paidAmount: z.int().nullable(),
    paidAt: z.string().nullable(),
    expiredAt: z.string().nullable(),
    errorMessage: z.string().nullable(),
    createdAt: z.string(),
  })
  .meta({ id: 'MemberRecharge' });

export type MemberRecharge = z.infer<typeof memberRechargeSchema>;

// ─── 契约（后台） ────────────────────────────────────────────────────────────

export const memberRechargeSortFields = ['amount', 'paidAt', 'createdAt'] as const;

export const memberRechargeListQuery = paginationQuery.extend({
  sortBy: z.enum(memberRechargeSortFields).optional().meta({ description: '排序字段，默认按订单 ID 倒序' }),
  sortOrder: z.enum(['asc', 'desc']).optional().meta({ description: '排序方向，默认降序' }),
  keyword: keywordQuery('订单号 / 商户单号 / 会员昵称 / 手机号'),
  status: queryEnum(MEMBER_RECHARGE_STATUSES),
  channel: queryEnum(PAYMENT_CHANNELS),
  dateStart: dateRangeBound('起始日期'),
  dateEnd: dateRangeBound('结束日期', 'end'),
});

export const memberRechargeContract = defineContract(
  '/api/member-recharges',
  {
    list: op.get('/', {
      access: { permission: 'member:recharge:list' },
      query: memberRechargeListQuery,
      response: paginated(memberRechargeSchema),
      summary: '会员充值记录',
    }),
  },
  { tags: ['会员充值'] },
);
