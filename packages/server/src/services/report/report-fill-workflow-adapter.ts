import { and, eq, isNull, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { reportFillRecords } from '../../db/schema';
import { requireRow } from '../../lib/db-assert';
import { exactTenantCondition } from '../../lib/tenant';
import type { WorkflowBusinessAdapter } from '../../lib/workflow-business-types';
import { queueApprovedReportFill } from './report-fill-task.service';

export const REPORT_FILL_BUSINESS_TYPE = 'report_fill';

export const reportFillWorkflowAdapter: WorkflowBusinessAdapter = {
  businessType: REPORT_FILL_BUSINESS_TYPE,
  businessLaunchOnly: true,
  async attachInTransaction(tx, instance) {
    const id = Number(instance.bizId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new HTTPException(400, { message: '填报记录业务编号无效' });
    const [link] = await tx
      .update(reportFillRecords)
      .set({ workflowInstanceId: instance.id, status: 'in_review' })
      .where(
        and(
          eq(reportFillRecords.id, id),
          exactTenantCondition(reportFillRecords.tenantId, instance.tenantId),
          eq(reportFillRecords.submitterId, instance.initiatorId),
          eq(reportFillRecords.workflowDefinitionIdSnapshot, instance.definitionId),
          eq(reportFillRecords.status, 'submitted'),
          isNull(reportFillRecords.workflowInstanceId),
        ),
      )
      .returning({ id: reportFillRecords.id });
    requireRow(link, '填报记录已变更，无法关联审批', 409);
  },
  async onOutcomeInTransaction(tx, instance, actorId, comment) {
    const outcome = instance.status;
    if (outcome !== 'approved' && outcome !== 'rejected' && outcome !== 'withdrawn' && outcome !== 'cancelled') return;
    const reviewed = outcome === 'approved' || outcome === 'rejected';
    const [record] = await tx
      .update(reportFillRecords)
      .set({
        status: reviewed ? outcome : 'cancelled',
        reviewedAt: reviewed ? new Date() : undefined,
        reviewedBy: reviewed ? (actorId && actorId > 0 ? actorId : null) : undefined,
        reviewComment: comment?.slice(0, 1000),
        revision: sql`${reportFillRecords.revision} + 1`,
      })
      .where(
        and(
          eq(reportFillRecords.workflowInstanceId, instance.id),
          exactTenantCondition(reportFillRecords.tenantId, instance.tenantId),
          eq(reportFillRecords.status, 'in_review'),
        ),
      )
      .returning();
    if (record && outcome === 'approved') await queueApprovedReportFill(tx, record);
  },
  assertDeletable() {
    throw new HTTPException(409, { message: '填报审批流程用于保留审核记录，不能直接删除' });
  },
};
