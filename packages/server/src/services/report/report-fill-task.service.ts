import { and, eq, gt, lte, ne, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { ReportField, ReportFieldType, ReportStaticDatasetContent } from '@zenith/shared/report';
import type { WorkflowFormField } from '@zenith/shared/workflow';
import { readSnapshot } from '../../db';
import { reportDatasets, reportDatasources, reportFillRecords, reportFillTemplates } from '../../db/schema';
import type { DbTransaction } from '../../db/types';
import { requireRow } from '../../lib/db-assert';
import { persistSystemAsyncTask, registerTaskHandler, TaskExecutionLostError } from '../../lib/task-center';
import type { TaskRunContext } from '../../lib/task-center';
import { exactTenantCondition } from '../../lib/tenant';
import { rememberTransactionEffect } from '../../lib/transaction-effects';
import { declaredReportFillFields } from './report-fill-validation';

export const REPORT_FILL_SYNC_TASK = 'report-fill-sync';
const MAX_STATIC_FILL_ROWS = 50_000;

type FillTemplate = typeof reportFillTemplates.$inferSelect;
type FillRecord = typeof reportFillRecords.$inferSelect;

function fieldType(field: WorkflowFormField): ReportFieldType {
  if (['number', 'amount', 'slider', 'rate'].includes(field.type)) return 'number';
  if (field.type === 'switch') return 'boolean';
  if (field.type === 'date') return 'date';
  return 'string';
}

function buildDatasetShape(template: FillTemplate, records: { data: FillRecord['data'] }[]) {
  const fields: ReportField[] = declaredReportFillFields(template.publishedSchema ?? template.formSchema).map(
    (field) => ({
      name: field.key,
      label: field.label,
      type: fieldType(field),
    }),
  );
  const columns = fields.map((field) => field.name);
  const content: ReportStaticDatasetContent = {
    columns,
    data: records.map((record) => Object.fromEntries(columns.map((column) => [column, record.data[column] ?? null]))),
  };
  return { fields, content };
}

/** Both the approval and the task are committed by the caller. */
export async function queueApprovedReportFill(tx: DbTransaction, record: FillRecord): Promise<FillRecord> {
  const scope = templateScope(record.templateId, record.tenantId);
  const [updated] = await tx
    .update(reportFillTemplates)
    .set({ dataVersion: sql`${reportFillTemplates.dataVersion} + 1` })
    .where(scope)
    .returning({ version: reportFillTemplates.dataVersion });
  const { version } = requireRow(updated, '填报模板不存在');
  const task = await persistSystemAsyncTask(
    tx,
    {
      taskType: REPORT_FILL_SYNC_TASK,
      title: `同步填报消费数据 #${record.id}`,
      payload: { recordId: record.id, templateId: record.templateId, version },
      idempotencyKey: `${REPORT_FILL_SYNC_TASK}:${record.templateId}:${version}`,
    },
    record.tenantId,
  );
  const [queued] = await tx
    .update(reportFillRecords)
    .set({
      approvedDataVersion: version,
      syncTaskId: task.id,
      syncStatus: 'pending',
      syncError: null,
    })
    .where(and(eq(reportFillRecords.id, record.id), exactTenantCondition(reportFillRecords.tenantId, record.tenantId)))
    .returning();
  return queued;
}

function templateScope(templateId: number, tenantId: number | null) {
  return and(eq(reportFillTemplates.id, templateId), exactTenantCondition(reportFillTemplates.tenantId, tenantId));
}

function coveredRecords(templateId: number, tenantId: number | null, after: number, through: number) {
  return and(
    eq(reportFillRecords.templateId, templateId),
    exactTenantCondition(reportFillRecords.tenantId, tenantId),
    eq(reportFillRecords.status, 'approved'),
    gt(reportFillRecords.approvedDataVersion, after),
    lte(reportFillRecords.approvedDataVersion, through),
  );
}

async function writeStaticDataset(
  tx: DbTransaction,
  template: FillTemplate,
  ownerId: number,
  shape: ReturnType<typeof buildDatasetShape>,
) {
  const marker = `report-fill-template:${template.id}`;
  if (template.generatedDatasetId !== null) {
    const [row] = await tx
      .update(reportDatasets)
      .set(shape)
      .where(
        and(
          eq(reportDatasets.id, template.generatedDatasetId),
          exactTenantCondition(reportDatasets.tenantId, template.tenantId),
          eq(reportDatasets.type, 'static'),
          eq(reportDatasets.remark, marker),
        ),
      )
      .returning({ id: reportDatasets.id });
    return requireRow(row, '填报生成数据集已被改动，请检查数据集配置', 409).id;
  }

  const datasourceName = `填报数据源 #${template.id}`;
  const [existing] = await tx
    .select({ id: reportDatasources.id })
    .from(reportDatasources)
    .where(
      and(
        exactTenantCondition(reportDatasources.tenantId, template.tenantId),
        eq(reportDatasources.name, datasourceName),
        eq(reportDatasources.type, 'static'),
        eq(reportDatasources.remark, marker),
      ),
    )
    .limit(1);
  const sourceValues = { tenantId: template.tenantId, ownerId, type: 'static' as const, remark: marker };
  const [datasource] = existing
    ? [existing]
    : await tx
        .insert(reportDatasources)
        .values({
          ...sourceValues,
          name: datasourceName,
        })
        .returning({ id: reportDatasources.id });
  const [dataset] = await tx
    .insert(reportDatasets)
    .values({
      ...sourceValues,
      ...shape,
      datasourceId: datasource.id,
      name: `填报数据 · ${template.name.slice(0, 42)} #${template.id}`,
    })
    .returning({ id: reportDatasets.id });
  return dataset.id;
}

/** Read an MVCC snapshot, then publish only if no newer snapshot has won the template lock. */
async function synchronizeApprovedFillRecords(ctx: TaskRunContext) {
  const { recordId, templateId, version } = ctx.payload;
  if (
    typeof recordId !== 'number' ||
    typeof templateId !== 'number' ||
    typeof version !== 'number' ||
    ![recordId, templateId, version].every((value) => Number.isSafeInteger(value) && value > 0)
  ) {
    throw new Error('填报同步任务参数无效');
  }
  const scope = templateScope(templateId, ctx.tenantId);
  const snapshot = await readSnapshot(async (tx) => {
    const [templateRow] = await tx.select().from(reportFillTemplates).where(scope).limit(1);
    const template = requireRow(templateRow, '填报模板不存在');
    if (template.publishedDataVersion >= version) return { template } as const;
    if (version > template.dataVersion) throw new Error('填报同步版本尚未提交');
    const [sourceRow] = await tx
      .select({ submitterId: reportFillRecords.submitterId })
      .from(reportFillRecords)
      .where(
        and(
          eq(reportFillRecords.id, recordId),
          eq(reportFillRecords.syncTaskId, ctx.taskId),
          coveredRecords(templateId, ctx.tenantId, version - 1, version),
        ),
      )
      .limit(1);
    const source = requireRow(sourceRow, '填报同步来源不存在');
    const ownerId = template.ownerId ?? template.createdBy ?? source.submitterId;
    const approved = await tx
      .select({ data: reportFillRecords.data })
      .from(reportFillRecords)
      .where(coveredRecords(templateId, ctx.tenantId, 0, template.dataVersion))
      .orderBy(reportFillRecords.id)
      .limit(MAX_STATIC_FILL_ROWS + 1);
    if (approved.length > MAX_STATIC_FILL_ROWS) {
      throw new HTTPException(409, { message: `已批准填报记录超过静态消费数据集上限（${MAX_STATIC_FILL_ROWS}）` });
    }
    return { template, approved, ownerId } as const;
  });
  if (!snapshot.approved)
    return { datasetId: snapshot.template.generatedDatasetId, version: snapshot.template.publishedDataVersion };

  const shape = buildDatasetShape(snapshot.template, snapshot.approved);
  const snapshotVersion = snapshot.template.dataVersion;
  const approvedRecords = snapshot.approved.length;
  return ctx.transaction(async (tx) => {
    const [locked] = await tx.select().from(reportFillTemplates).where(scope).for('update').limit(1);
    const template = requireRow(locked, '填报模板不存在');
    if (template.publishedDataVersion >= snapshotVersion) {
      return { datasetId: template.generatedDatasetId, version: template.publishedDataVersion };
    }
    if (template.publishedRevision !== snapshot.template.publishedRevision) {
      throw new Error('填报模板已发布新版本，需重新读取数据快照');
    }
    const datasetId = await writeStaticDataset(tx, template, snapshot.ownerId, shape);
    await tx
      .update(reportFillTemplates)
      .set({ generatedDatasetId: datasetId, publishedDataVersion: snapshotVersion })
      .where(scope);
    await tx
      .update(reportFillRecords)
      .set({
        generatedDatasetId: datasetId,
        syncStatus: 'succeeded',
        syncError: null,
        syncedAt: new Date(),
      })
      .where(coveredRecords(template.id, template.tenantId, template.publishedDataVersion, snapshotVersion));
    rememberTransactionEffect(tx, `report-dataset-cache:${datasetId}`, async () => {
      const { clearDatasetCache } = await import('./report-dataset-execution.service');
      await clearDatasetCache(datasetId);
    });
    return { datasetId, version: snapshotVersion, approvedRecords };
  });
}

export function registerReportFillTasks(): void {
  registerTaskHandler({
    taskType: REPORT_FILL_SYNC_TASK,
    title: '同步填报消费数据',
    module: '报表填报',
    description: '将已批准填报记录同步到模板唯一的受治理静态数据集',
    lane: 'batch',
    allowConcurrent: true,
    maxAttempts: 3,
    retryDelayMs: 5000,
    retentionDays: 30,
    run: async (ctx) => {
      try {
        return await synchronizeApprovedFillRecords(ctx);
      } catch (error) {
        if (!(error instanceof TaskExecutionLostError)) {
          try {
            await ctx.transaction(async (tx) => {
              await tx
                .update(reportFillRecords)
                .set({
                  syncStatus: 'failed',
                  syncError: '填报消费数据同步任务失败，请在任务中心查看详情',
                })
                .where(
                  and(
                    eq(reportFillRecords.syncTaskId, ctx.taskId),
                    exactTenantCondition(reportFillRecords.tenantId, ctx.tenantId),
                    ne(reportFillRecords.syncStatus, 'succeeded'),
                  ),
                );
            });
          } catch (statusError) {
            if (!(statusError instanceof TaskExecutionLostError)) throw statusError;
          }
        }
        throw error;
      }
    },
  });
}
