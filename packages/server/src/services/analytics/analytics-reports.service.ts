import { and, desc, eq, or } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { requireRow } from '../../lib/db-assert';
import { db } from '../../db';
import { analyticsSavedReports } from '../../db/schema';
import type { AnalyticsSavedReportRow } from '../../db/schema';
import { currentUser } from '../../lib/context';
import { tenantScope, currentCreateTenantId, isPlatformAdmin } from '../../lib/tenant';
import { buildWhere } from '../../lib/where-helpers';
import { formatTimestamps } from '../../lib/datetime';

export function mapSavedReport(row: AnalyticsSavedReportRow) {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    reportType: row.reportType as 'funnel' | 'retention' | 'acquisition' | 'event_query' | 'metric',
    visibility: row.visibility,
    config: row.config,
    createdBy: row.createdBy,
    createdByName: row.createdByName,
    ...formatTimestamps(row),
  };
}

export async function listSavedReports(reportType: string) {
  const user = currentUser();
  const where = buildWhere(
    eq(analyticsSavedReports.reportType, reportType),
    // 团队报表所有人可见；私有报表仅创建者可见（平台管理员保留排查能力）
    isPlatformAdmin(user)
      ? undefined
      : or(eq(analyticsSavedReports.visibility, 'team'), eq(analyticsSavedReports.createdBy, user.userId)),
    tenantScope(analyticsSavedReports),
  );
  const rows = await db
    .select()
    .from(analyticsSavedReports)
    .where(where)
    .orderBy(desc(analyticsSavedReports.id))
    .limit(100);
  return rows.map(mapSavedReport);
}

/** 读取可编辑的报表：创建者或平台管理员；不存在 / 无权时统一 404，避免泄露他人私有报表。 */
async function requireEditableReport(id: number): Promise<AnalyticsSavedReportRow> {
  const user = currentUser();
  const [row] = await db
    .select()
    .from(analyticsSavedReports)
    .where(buildWhere(eq(analyticsSavedReports.id, id), tenantScope(analyticsSavedReports)))
    .limit(1);
  requireRow(row, '报表不存在');
  if (row.createdBy !== user.userId && !isPlatformAdmin(user)) {
    throw new HTTPException(403, { message: '只能修改自己创建的报表' });
  }
  return row;
}

export async function createSavedReport(input: {
  name: string;
  description?: string | null;
  reportType: string;
  visibility: 'team' | 'private';
  config: Record<string, unknown>;
}) {
  const user = currentUser();
  const [row] = await db
    .insert(analyticsSavedReports)
    .values({
      tenantId: currentCreateTenantId(),
      name: input.name,
      description: input.description ?? null,
      reportType: input.reportType,
      visibility: input.visibility,
      config: input.config,
      createdBy: user.userId,
      createdByName: user.username,
    })
    .returning();
  return mapSavedReport(row);
}

export async function updateSavedReport(
  id: number,
  input: {
    name?: string;
    description?: string | null;
    reportType?: string;
    visibility?: 'team' | 'private';
    config?: Record<string, unknown>;
  },
) {
  await requireEditableReport(id);
  const [row] = await db
    .update(analyticsSavedReports)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.reportType !== undefined ? { reportType: input.reportType } : {}),
      ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
      ...(input.config !== undefined ? { config: input.config } : {}),
    })
    .where(and(eq(analyticsSavedReports.id, id), tenantScope(analyticsSavedReports)))
    .returning();
  return mapSavedReport(row);
}

export async function deleteSavedReport(id: number) {
  await requireEditableReport(id);
  await db
    .delete(analyticsSavedReports)
    .where(and(eq(analyticsSavedReports.id, id), tenantScope(analyticsSavedReports)));
}
