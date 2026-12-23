import { reportFillContract } from '@zenith/shared/report';
import type { QueryOutputOf } from '@zenith/shared/core';
import { requireRow } from '../../lib/db-assert';
import { buildListResult, emptyListResult } from '../../lib/list-query';
import { HTTPException } from 'hono/http-exception';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../db';
import type { DbTransaction } from '../../db/types';
import { reportFillRecords, reportFillTemplates, users } from '../../db/schema';
import { currentUser } from '../../lib/context';
import { formatDateTime, formatTimestamps } from '../../lib/datetime';
import { getUserPermissions, isSuperAdmin } from '../../lib/permissions';
import { buildWhere, keywordCondition, withPagination } from '../../lib/where-helpers';
import type {
  CancelReportFillRecordInput,
  CreateReportFillRecordInput,
  ReportFillRecord,
  ReviewReportFillRecordInput,
  SubmitReportFillRecordInput,
  UpdateReportFillRecordInput,
} from '@zenith/shared/report';
import { createBusinessInstance, withdrawInstance, workflowTransaction } from '../workflow/public/business-launch';
import { reportCreateTenantId, reportScopedWhere, reportTenantScope } from './report-access';
import { ensureReportResourceAccess, accessibleReportResourceCondition } from './report-resource-acl.service';
import { ensureReportFillTemplate } from './report-fill-template.service';
import { validateReportFillValues } from './report-fill-validation';
import { REPORT_FILL_BUSINESS_TYPE } from './report-fill-workflow-adapter';
import { queueApprovedReportFill } from './report-fill-task.service';
import { assertReportFillRecordRevision, isReportFillRecordActionAllowed } from './report-fill-state';

type RecordRow = typeof reportFillRecords.$inferSelect;

export function mapReportFillRecord(
  row: RecordRow,
  extras?: { templateName?: string | null; submitterName?: string | null },
): ReportFillRecord {
  return {
    ...row,
    templateName: extras?.templateName ?? null,
    submitterName: extras?.submitterName ?? null,
    submittedAt: row.submittedAt ? formatDateTime(row.submittedAt) : null,
    reviewedAt: row.reviewedAt ? formatDateTime(row.reviewedAt) : null,
    syncedAt: row.syncedAt ? formatDateTime(row.syncedAt) : null,
    ...formatTimestamps(row),
  };
}

/** 列表行选择：join 模板名与提交人昵称（列表展示用，避免前端显示裸 ID） */
function selectRecordListRows() {
  return db
    .select({
      record: reportFillRecords,
      templateName: reportFillTemplates.name,
      submitterNickname: users.nickname,
      submitterUsername: users.username,
    })
    .from(reportFillRecords)
    .leftJoin(reportFillTemplates, eq(reportFillRecords.templateId, reportFillTemplates.id))
    .leftJoin(users, eq(reportFillRecords.submitterId, users.id));
}

function mapRecordListRow(r: {
  record: RecordRow;
  templateName: string | null;
  submitterNickname: string | null;
  submitterUsername: string | null;
}): ReportFillRecord {
  return mapReportFillRecord(r.record, {
    templateName: r.templateName,
    submitterName: r.submitterNickname ?? r.submitterUsername,
  });
}

async function canReviewFillRecords(): Promise<boolean> {
  const user = currentUser();
  if (isSuperAdmin(user)) return true;
  return (await getUserPermissions(user.userId)).includes('report:fill:record:review');
}

async function ensureRecordRow(id: number): Promise<RecordRow> {
  const rowOrUndefined = await db.query.reportFillRecords.findFirst({
    where: reportScopedWhere(reportFillRecords, eq(reportFillRecords.id, id)),
  });
  const row = requireRow(rowOrUndefined, '填报记录不存在');
  return row;
}

async function ensureOwnRecord(id: number): Promise<RecordRow> {
  const row = await ensureRecordRow(id);
  if (row.submitterId !== currentUser().userId) throw new HTTPException(404, { message: '填报记录不存在' });
  return row;
}

async function ensureVisibleRecord(id: number): Promise<RecordRow> {
  const row = await ensureRecordRow(id);
  if (row.submitterId === currentUser().userId) return row;
  if (!(await canReviewFillRecords())) throw new HTTPException(404, { message: '填报记录不存在' });
  await ensureReportResourceAccess('fill_template', row.templateId, 'viewer');
  return row;
}

export async function listMyReportFillRecords(query: QueryOutputOf<typeof reportFillContract.myRecords>) {
  const { page, pageSize } = query;
  // 关键字匹配模板名称 / 编码：子查询换成模板 id 集合
  const matchedTemplateIds = query.keyword
    ? db
        .select({ id: reportFillTemplates.id })
        .from(reportFillTemplates)
        .where(
          and(
            reportTenantScope(reportFillTemplates),
            keywordCondition(query.keyword, [reportFillTemplates.name, reportFillTemplates.code], 'ilike'),
          ),
        )
    : undefined;
  const where = buildWhere(
    reportTenantScope(reportFillRecords),
    eq(reportFillRecords.submitterId, currentUser().userId),
    query.status ? eq(reportFillRecords.status, query.status) : undefined,
    query.templateId ? eq(reportFillRecords.templateId, query.templateId) : undefined,
    matchedTemplateIds ? inArray(reportFillRecords.templateId, matchedTemplateIds) : undefined,
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(reportFillRecords, where),
    rows: () =>
      withPagination(
        selectRecordListRows()
          .where(where)
          .orderBy(
            query.sortBy
              ? query.sortOrder === 'asc'
                ? asc(reportFillRecords.submittedAt)
                : desc(reportFillRecords.submittedAt)
              : desc(reportFillRecords.updatedAt),
          )
          .$dynamic(),
        page,
        pageSize,
      ),
    map: mapRecordListRow,
  });
}

export async function listAdminReportFillRecords(query: QueryOutputOf<typeof reportFillContract.adminRecords>) {
  const { page, pageSize } = query;
  const visible = await accessibleReportResourceCondition('fill_template', reportFillRecords.templateId);
  if (visible === null) return emptyListResult(page, pageSize);
  const where = buildWhere(
    reportTenantScope(reportFillRecords),
    visible,
    query.status ? eq(reportFillRecords.status, query.status) : undefined,
    query.templateId ? eq(reportFillRecords.templateId, query.templateId) : undefined,
    query.submitterId ? eq(reportFillRecords.submitterId, query.submitterId) : undefined,
  );
  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(reportFillRecords, where),
    rows: () =>
      withPagination(
        selectRecordListRows()
          .where(where)
          .orderBy(
            query.sortBy
              ? query.sortOrder === 'asc'
                ? asc(reportFillRecords.submittedAt)
                : desc(reportFillRecords.submittedAt)
              : desc(reportFillRecords.updatedAt),
          )
          .$dynamic(),
        page,
        pageSize,
      ),
    map: mapRecordListRow,
  });
}

export async function getReportFillRecord(id: number): Promise<ReportFillRecord> {
  const row = await ensureVisibleRecord(id);
  const [joined] = await selectRecordListRows().where(eq(reportFillRecords.id, row.id)).limit(1);
  return joined ? mapRecordListRow(joined) : mapReportFillRecord(row);
}

export async function createReportFillRecord(input: CreateReportFillRecordInput): Promise<ReportFillRecord> {
  const template = await ensureReportFillTemplate(input.templateId, 'viewer');
  if (template.status !== 'published' || !template.publishedSchema || !template.publishedRevision) {
    throw new HTTPException(409, { message: '填报模板未发布或发布快照无效' });
  }
  const data = input.data ?? {};
  validateReportFillValues(template.publishedSchema, data);
  const [row] = await db
    .insert(reportFillRecords)
    .values({
      tenantId: reportCreateTenantId(),
      templateId: template.id,
      submitterId: currentUser().userId,
      status: 'draft',
      data,
      templateRevision: template.publishedRevision,
      templateSchemaSnapshot: template.publishedSchema,
      templateNeedReview: template.needReview,
      workflowDefinitionIdSnapshot: template.workflowDefinitionId,
    })
    .returning();
  return mapReportFillRecord(row);
}

export async function updateReportFillRecord(
  id: number,
  input: UpdateReportFillRecordInput,
): Promise<ReportFillRecord> {
  const existing = await ensureOwnRecord(id);
  if (!isReportFillRecordActionAllowed(existing.status, 'edit')) {
    throw new HTTPException(409, { message: '当前状态不允许编辑' });
  }
  assertReportFillRecordRevision(existing.revision, input.expectedRevision);
  validateReportFillValues(existing.templateSchemaSnapshot, input.data);
  const [rowOrUndefined] = await db
    .update(reportFillRecords)
    .set({
      data: input.data,
      revision: sql`${reportFillRecords.revision} + 1`,
    })
    .where(
      and(
        eq(reportFillRecords.id, id),
        eq(reportFillRecords.revision, input.expectedRevision),
        inArray(reportFillRecords.status, ['draft', 'rejected']),
      ),
    )
    .returning();
  const row = requireRow(rowOrUndefined, '记录已被其他操作更新，请刷新后重试', 409);
  return mapReportFillRecord(row);
}

export async function submitReportFillRecord(
  id: number,
  input: SubmitReportFillRecordInput,
): Promise<ReportFillRecord> {
  const existing = await ensureOwnRecord(id);
  if (['submitted', 'in_review', 'approved', 'cancelled'].includes(existing.status)) {
    return mapReportFillRecord(existing);
  }
  if (!isReportFillRecordActionAllowed(existing.status, 'submit')) {
    throw new HTTPException(409, { message: '当前状态不允许提交' });
  }
  assertReportFillRecordRevision(existing.revision, input.expectedRevision);
  validateReportFillValues(existing.templateSchemaSnapshot, existing.data);

  const nextStatus = existing.templateNeedReview ? 'submitted' : 'approved';
  async function submitWithin(tx: DbTransaction) {
    const [updated] = await tx
      .update(reportFillRecords)
      .set({
        status: nextStatus,
        submittedAt: new Date(),
        submitComment: input.comment,
        reviewedAt: nextStatus === 'approved' ? new Date() : null,
        reviewedBy: nextStatus === 'approved' ? currentUser().userId : null,
        reviewComment: null,
        workflowInstanceId: null,
        revision: sql`${reportFillRecords.revision} + 1`,
      })
      .where(
        buildWhere(
          reportTenantScope(reportFillRecords),
          eq(reportFillRecords.id, id),
          eq(reportFillRecords.submitterId, currentUser().userId),
          eq(reportFillRecords.revision, input.expectedRevision),
          inArray(reportFillRecords.status, ['draft', 'rejected']),
        ),
      )
      .returning();
    return requireRow(updated, '记录已被其他操作更新，请刷新后重试', 409);
  }

  if (nextStatus === 'submitted' && existing.workflowDefinitionIdSnapshot) {
    const template = await ensureReportFillTemplate(existing.templateId, 'viewer');
    await createBusinessInstance(
      {
        definitionId: existing.workflowDefinitionIdSnapshot,
        title: `${template.name} #${existing.id}`,
        formData: existing.data,
        bizType: REPORT_FILL_BUSINESS_TYPE,
        bizId: String(existing.id),
      },
      (insert) =>
        workflowTransaction(async (tx) => {
          await submitWithin(tx);
          return insert(tx);
        }),
    );
    return mapReportFillRecord(await ensureOwnRecord(id));
  }

  const updated = await workflowTransaction(async (tx) => {
    const record = await submitWithin(tx);
    return nextStatus === 'approved' ? queueApprovedReportFill(tx, record) : record;
  });
  return mapReportFillRecord(updated);
}

export async function cancelReportFillRecord(
  id: number,
  input: CancelReportFillRecordInput,
): Promise<ReportFillRecord> {
  const existing = await ensureOwnRecord(id);
  if (existing.status === 'cancelled') return mapReportFillRecord(existing);
  assertReportFillRecordRevision(existing.revision, input.expectedRevision);
  if (existing.workflowInstanceId && ['submitted', 'in_review'].includes(existing.status)) {
    await withdrawInstance(existing.workflowInstanceId);
    return mapReportFillRecord(await ensureRecordRow(id));
  }
  if (!isReportFillRecordActionAllowed(existing.status, 'cancel')) {
    throw new HTTPException(409, { message: '当前状态不允许取消或撤回' });
  }
  const [rowOrUndefined] = await db
    .update(reportFillRecords)
    .set({
      status: 'cancelled',
      reviewComment: input.reason,
      revision: sql`${reportFillRecords.revision} + 1`,
    })
    .where(
      and(
        eq(reportFillRecords.id, id),
        eq(reportFillRecords.revision, input.expectedRevision),
        inArray(reportFillRecords.status, ['draft', 'rejected', 'submitted']),
      ),
    )
    .returning();
  const row = requireRow(rowOrUndefined, '记录已被其他操作更新，请刷新后重试', 409);
  return mapReportFillRecord(row);
}

export async function reviewReportFillRecord(
  id: number,
  input: ReviewReportFillRecordInput,
): Promise<ReportFillRecord> {
  const existing = await ensureVisibleRecord(id);
  if (!isReportFillRecordActionAllowed(existing.status, 'review')) {
    throw new HTTPException(409, { message: '当前状态不允许审核' });
  }
  assertReportFillRecordRevision(existing.revision, input.expectedRevision);
  await ensureReportFillTemplate(existing.templateId, 'viewer');
  if (!existing.templateNeedReview || existing.workflowDefinitionIdSnapshot || existing.workflowInstanceId) {
    throw new HTTPException(409, { message: '该记录必须通过绑定的工作流审批，不能直接审核' });
  }
  const status = input.decision;
  const updated = await workflowTransaction(async (tx) => {
    const [row] = await tx
      .update(reportFillRecords)
      .set({
        status,
        reviewedAt: new Date(),
        reviewedBy: currentUser().userId,
        reviewComment: input.comment,
        revision: sql`${reportFillRecords.revision} + 1`,
      })
      .where(
        buildWhere(
          reportTenantScope(reportFillRecords),
          eq(reportFillRecords.id, id),
          eq(reportFillRecords.revision, input.expectedRevision),
          eq(reportFillRecords.status, 'submitted'),
        ),
      )
      .returning();
    const record = requireRow(row, '记录已被其他审核操作处理，请刷新后重试', 409);
    return status === 'approved' ? queueApprovedReportFill(tx, record) : record;
  });
  return mapReportFillRecord(updated);
}
