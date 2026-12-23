import { and, eq, inArray } from 'drizzle-orm';
import { paymentRefunds } from '../../db/schema';
import { hasPermission } from '../../lib/context';
import { exactTenantCondition } from '../../lib/tenant';
import type { RelationAction, ResolveRelationActions } from '../platform/relations/types';

export const findRefundRelationActions: ResolveRelationActions = async (ids, anchor, access) => {
  const actions = new Map<number, RelationAction>();
  if (await hasPermission('payment:refund:approve')) {
    const rows = await access.db
      .select({ id: paymentRefunds.id })
      .from(paymentRefunds)
      .where(
        and(
          inArray(paymentRefunds.id, ids),
          exactTenantCondition(paymentRefunds.tenantId, anchor.tenantId),
          eq(paymentRefunds.approvalStatus, 'pending'),
        ),
      );
    for (const row of rows)
      actions.set(row.id, { label: '审核退款', target: { type: 'payment.refund', key: String(row.id) } });
  }
  return actions;
};
