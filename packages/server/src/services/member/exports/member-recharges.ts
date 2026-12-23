import { desc, sql } from 'drizzle-orm';
import { db } from '../../../db/index';
import { paymentOrders, members } from '../../../db/schema';
import { buildRechargeWhere, type MemberRechargeFilter } from '../member-recharge.service';
import { batchIterable } from '../../../lib/excel-export';
import { defineExport } from '../../../lib/export-center/registry';
import { RETENTION_7_DAYS } from '../../../lib/export-center/presets';
import type { ExportColumn } from '../../../lib/export-center/types';
import { PAYMENT_ORDER_STATUS_LABELS, PAYMENT_CHANNEL_LABELS } from '@zenith/shared/payment';

const STATUS_LABELS: Record<string, string> = PAYMENT_ORDER_STATUS_LABELS;
const CHANNEL_LABELS: Record<string, string> = { ...PAYMENT_CHANNEL_LABELS, mock: '模拟支付' };

type Query = MemberRechargeFilter;

const columns: ExportColumn[] = [
  { key: 'id', header: 'ID', width: 10, type: 'number' },
  { key: 'orderNo', header: '订单号', width: 26 },
  { key: 'memberName', header: '会员昵称', width: 16 },
  { key: 'memberPhone', header: '会员手机号', width: 16, sensitive: true, maskKey: 'MemberRecharge.memberPhone' },
  { key: 'amount', header: '充值金额(元)', width: 14, type: 'money' },
  { key: 'paidAmount', header: '实付金额(元)', width: 14, type: 'money' },
  { key: 'channel', header: '支付渠道', width: 12, enumMap: CHANNEL_LABELS },
  { key: 'payMethod', header: '支付方式', width: 16 },
  { key: 'status', header: '状态', width: 12, enumMap: STATUS_LABELS },
  { key: 'paidAt', header: '支付时间', width: 22, type: 'datetime' },
  { key: 'createdAt', header: '创建时间', width: 22, type: 'datetime' },
];

export const memberRechargesExportDefinition = defineExport<Query & Record<string, unknown>, Record<string, unknown>>({
  entity: 'member.recharges',
  moduleName: '会员充值',
  filenamePrefix: '充值记录',
  sourcePath: '/member/recharges',
  sheetName: '充值记录',
  permissions: {
    export: 'member:recharge:list',
    exportRaw: 'member:recharge:export-raw',
    requireExportRawPermission: true,
  },
  execution: { mode: 'auto' },
  retention: RETENTION_7_DAYS,
  columns,
  countRows: async (query) => {
    const joinOn = sql`${members.id}::text = ${paymentOrders.bizId}`;
    const rows = await db
      .select({ v: sql<number>`count(*)::int` })
      .from(paymentOrders)
      .leftJoin(members, joinOn)
      .where(buildRechargeWhere(query));
    return rows[0]?.v ?? 0;
  },
  streamRows: async (query) => {
    const where = buildRechargeWhere(query);
    const joinOn = sql`${members.id}::text = ${paymentOrders.bizId}`;
    return batchIterable(async (limit, offset) => {
      const rows = await db
        .select({
          id: paymentOrders.id,
          orderNo: paymentOrders.orderNo,
          memberName: members.nickname,
          memberPhone: members.phone,
          amount: paymentOrders.amount,
          paidAmount: paymentOrders.paidAmount,
          channel: paymentOrders.channel,
          payMethod: paymentOrders.payMethod,
          status: paymentOrders.status,
          paidAt: paymentOrders.paidAt,
          createdAt: paymentOrders.createdAt,
        })
        .from(paymentOrders)
        .leftJoin(members, joinOn)
        .where(where)
        .orderBy(desc(paymentOrders.id))
        .limit(limit)
        .offset(offset);
      return rows;
    });
  },
});
