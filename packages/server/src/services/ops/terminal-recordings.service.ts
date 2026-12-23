import { eq, desc, asc, gte, lt, inArray, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { QueryOutputOf } from '@zenith/shared/core';
import { terminalRecordingContract } from '@zenith/shared/ops';
import { db } from '../../db';
import { terminalRecordings, users, type RecordingEvent } from '../../db/schema';
import { formatDateTime, formatTimestamps } from '../../lib/datetime';
import { buildListResult } from '../../lib/list-query';
import { requireFirstRow } from '../../lib/db-assert';
import { buildWhere, dateRangeConditions, withPagination, keywordCondition } from '../../lib/where-helpers';
import { getSettings } from '../../lib/settings';
import { localDate } from '../../lib/datetime-sql';

export interface CreateRecordingInput {
  title: string;
  shell: string | null;
  cols: number;
  rows: number;
  duration: number;
  events: RecordingEvent[];
}

type RecordingRow = {
  id: number;
  title: string;
  userId: number;
  shell: string | null;
  cols: number;
  rows: number;
  duration: number;
  createdAt: Date;
  updatedAt: Date;
  nickname?: string | null;
  sizeBytes?: number | string | null;
  commandCount?: number | null;
};

function mapRow(r: RecordingRow) {
  return {
    id: r.id,
    title: r.title,
    userId: r.userId,
    username: r.nickname ?? '',
    shell: r.shell,
    cols: r.cols,
    rows: r.rows,
    duration: r.duration,
    sizeBytes: Number(r.sizeBytes ?? 0),
    commandCount: Number(r.commandCount ?? 0),
    ...formatTimestamps(r),
  };
}

/** events JSON 文本字节长度（用于容量统计与清理，动态计算，不落库）。 */
const sizeExpr = sql<number>`length(${terminalRecordings.events}::text)`;

/** 输入事件中包含回车/换行的条数（近似命令数，动态计算）。 */
const commandCountExpr = sql<number>`(
        select count(*)::int
        from jsonb_array_elements(${terminalRecordings.events}) as e
        where (e->>1) = 'i'
          and (position(chr(13) in (e->>2)) > 0 or position(chr(10) in (e->>2)) > 0)
      )`;

/** 列表 / 详情 / 审计快照共用的选择列（不含 events 与 commandCount）。 */
const recordingBaseColumns = {
  id: terminalRecordings.id,
  title: terminalRecordings.title,
  userId: terminalRecordings.userId,
  nickname: users.nickname,
  shell: terminalRecordings.shell,
  cols: terminalRecordings.cols,
  rows: terminalRecordings.rows,
  duration: terminalRecordings.duration,
  sizeBytes: sizeExpr,
  createdAt: terminalRecordings.createdAt,
  updatedAt: terminalRecordings.updatedAt,
};

export async function createRecording(userId: number, tenantId: number | null, input: CreateRecordingInput) {
  const [row] = await db
    .insert(terminalRecordings)
    .values({
      title: input.title,
      userId,
      tenantId,
      shell: input.shell,
      cols: input.cols,
      rows: input.rows,
      duration: input.duration,
      events: input.events,
    })
    .returning();
  return mapRow({ ...row, sizeBytes: Buffer.byteLength(JSON.stringify(row.events), 'utf8') });
}

/** 分页查询全局录屏列表（管理员审计，不返回 events 字段）。 */
export async function listRecordings(params: QueryOutputOf<typeof terminalRecordingContract.list>) {
  const { page, pageSize, keyword, operatorUserId, startTime, endTime } = params;
  const direction = params.sortOrder === 'asc' ? asc : desc;
  const orderBy = params.sortBy
    ? [
        sql`${direction(params.sortBy === 'commandCount' ? commandCountExpr : terminalRecordings[params.sortBy])} nulls last`,
        desc(terminalRecordings.id),
      ]
    : [desc(terminalRecordings.createdAt), desc(terminalRecordings.id)];
  const where = buildWhere(
    keywordCondition(keyword, [terminalRecordings.title], 'ilike'),
    operatorUserId ? eq(terminalRecordings.userId, operatorUserId) : undefined,
    ...dateRangeConditions(terminalRecordings.createdAt, startTime, endTime),
  );

  const baseQuery = db
    .select({ ...recordingBaseColumns, commandCount: commandCountExpr })
    .from(terminalRecordings)
    .leftJoin(users, eq(terminalRecordings.userId, users.id))
    .where(where)
    .orderBy(...orderBy)
    .$dynamic();

  return buildListResult({
    page,
    pageSize,
    count: () => db.$count(terminalRecordings, where),
    rows: () => withPagination(baseQuery, page, pageSize),
    map: (r) => mapRow({ ...r, nickname: r.nickname ?? null }),
  });
}

/** 获取单条录屏详情（含 events）。管理员审计，可访问任意录屏。 */
export async function getRecording(id: number) {
  const row = await requireFirstRow(
    db
      .select({ ...recordingBaseColumns, events: terminalRecordings.events })
      .from(terminalRecordings)
      .leftJoin(users, eq(terminalRecordings.userId, users.id))
      .where(eq(terminalRecordings.id, id)),
    '录屏不存在',
  );
  return { ...mapRow({ ...row, nickname: row.nickname ?? null }), events: row.events };
}

export async function getRecordingBeforeAudit(id: number) {
  const row = await requireFirstRow(
    db
      .select({ ...recordingBaseColumns, commandCount: commandCountExpr })
      .from(terminalRecordings)
      .leftJoin(users, eq(terminalRecordings.userId, users.id))
      .where(eq(terminalRecordings.id, id)),
    '录屏不存在',
  );
  return mapRow({ ...row, nickname: row.nickname ?? null });
}

function toAsciinemaCast(row: {
  id: number;
  title: string;
  shell: string | null;
  cols: number;
  rows: number;
  events: RecordingEvent[];
  createdAt: Date;
}) {
  const header = {
    version: 2,
    width: row.cols,
    height: row.rows,
    timestamp: Math.floor(row.createdAt.getTime() / 1000),
    title: row.title || `Terminal recording #${row.id}`,
    env: row.shell ? { SHELL: row.shell } : undefined,
  };
  const lines = [
    JSON.stringify(header),
    ...row.events.map(([time, type, data]) => JSON.stringify([Number(time.toFixed(3)), type, data])),
  ];
  return `${lines.join('\n')}\n`;
}

/** 导出 asciinema v2 cast 文件。 */
export async function exportRecordingAsciinema(id: number) {
  const row = await requireFirstRow(
    db
      .select({
        id: terminalRecordings.id,
        title: terminalRecordings.title,
        shell: terminalRecordings.shell,
        cols: terminalRecordings.cols,
        rows: terminalRecordings.rows,
        events: terminalRecordings.events,
        createdAt: terminalRecordings.createdAt,
      })
      .from(terminalRecordings)
      .where(eq(terminalRecordings.id, id)),
    '录屏不存在',
  );
  return {
    content: toAsciinemaCast(row),
    filename: `terminal-recording-${row.id}.cast`,
    contentType: 'application/x-asciicast; charset=utf-8',
  };
}

/** 删除录屏。管理员审计，可删除任意录屏。 */
export async function deleteRecording(id: number) {
  const rows = await db
    .delete(terminalRecordings)
    .where(eq(terminalRecordings.id, id))
    .returning({ id: terminalRecordings.id });
  if (rows.length === 0) {
    throw new HTTPException(404, { message: '录屏不存在' });
  }
}

/** 手动清除指定天数之前的录屏记录。 */
export async function cleanRecordings(days: number) {
  const rows = await db
    .delete(terminalRecordings)
    .where(lt(terminalRecordings.createdAt, new Date(Date.now() - days * 86_400_000)))
    .returning({ id: terminalRecordings.id });
  return rows.length;
}

/** 全局录屏统计（管理员审计）。 */
export async function getRecordingStats() {
  const [summaryRows, byOperatorRows, byShellRows, trendRows, retainDays, maxSizeMb] = await Promise.all([
    db
      .select({
        totalCount: sql<number>`count(*)::int`,
        totalSizeBytes: sql<string>`coalesce(sum(length(${terminalRecordings.events}::text)), 0)::bigint`,
        totalDuration: sql<number>`coalesce(sum(${terminalRecordings.duration}), 0)`,
        avgDuration: sql<number>`coalesce(avg(${terminalRecordings.duration}), 0)`,
        earliestAt: sql<Date | null>`min(${terminalRecordings.createdAt})`,
        latestAt: sql<Date | null>`max(${terminalRecordings.createdAt})`,
      })
      .from(terminalRecordings),
    db
      .select({
        userId: terminalRecordings.userId,
        nickname: users.nickname,
        count: sql<number>`count(*)::int`,
        sizeBytes: sql<string>`coalesce(sum(length(${terminalRecordings.events}::text)), 0)::bigint`,
      })
      .from(terminalRecordings)
      .leftJoin(users, eq(terminalRecordings.userId, users.id))
      .groupBy(terminalRecordings.userId, users.nickname)
      .orderBy(desc(sql`count(*)`))
      .limit(10),
    db
      .select({
        shell: terminalRecordings.shell,
        count: sql<number>`count(*)::int`,
        sizeBytes: sql<string>`coalesce(sum(length(${terminalRecordings.events}::text)), 0)::bigint`,
      })
      .from(terminalRecordings)
      .groupBy(terminalRecordings.shell)
      .orderBy(desc(sql`count(*)`)),
    db
      .select({
        date: localDate(terminalRecordings.createdAt),
        count: sql<number>`count(*)::int`,
        sizeBytes: sql<string>`coalesce(sum(length(${terminalRecordings.events}::text)), 0)::bigint`,
      })
      .from(terminalRecordings)
      .where(gte(terminalRecordings.createdAt, sql`now() - interval '30 days'`))
      .groupBy(localDate(terminalRecordings.createdAt))
      .orderBy(localDate(terminalRecordings.createdAt)),
    getSettings('terminal').then((s) => s.recordingRetainDays),
    getSettings('terminal').then((s) => s.recordingMaxSizeMb),
  ]);

  const summary = summaryRows[0];
  const totalSizeBytes = Number(summary?.totalSizeBytes ?? 0);
  const maxBytes = maxSizeMb > 0 ? maxSizeMb * 1024 * 1024 : 0;
  return {
    totalCount: Number(summary?.totalCount ?? 0),
    totalSizeBytes,
    totalDuration: Number(summary?.totalDuration ?? 0),
    avgDuration: Number(summary?.avgDuration ?? 0),
    earliestAt: summary?.earliestAt ? formatDateTime(summary.earliestAt) : null,
    latestAt: summary?.latestAt ? formatDateTime(summary.latestAt) : null,
    byOperator: byOperatorRows.map((r) => ({
      userId: r.userId,
      username: r.nickname ?? '',
      count: Number(r.count),
      sizeBytes: Number(r.sizeBytes),
    })),
    byShell: byShellRows.map((r) => ({
      shell: r.shell,
      count: Number(r.count),
      sizeBytes: Number(r.sizeBytes),
    })),
    trend: trendRows.map((r) => ({
      date: r.date,
      count: Number(r.count),
      sizeBytes: Number(r.sizeBytes),
    })),
    retainDays,
    maxSizeMb,
    remainingBytes: maxBytes > 0 ? Math.max(0, maxBytes - totalSizeBytes) : 0,
  };
}

/** 根据系统配置（保留天数 / 容量上限，任一满足即清理）全局清理录屏。 */
export async function cleanupRecordings(): Promise<{
  deletedByAge: number;
  deletedBySize: number;
  freedBytes: number;
  remainingBytes: number;
}> {
  const { recordingRetainDays: retainDays, recordingMaxSizeMb: maxSizeMb } = await getSettings('terminal');
  let deletedByAge = 0;
  let deletedBySize = 0;
  let freedBytes = 0;

  // 1. 按保留天数清理
  if (retainDays > 0) {
    const cutoff = new Date(Date.now() - retainDays * 24 * 60 * 60 * 1000);
    const deleted = await db
      .delete(terminalRecordings)
      .where(lt(terminalRecordings.createdAt, cutoff))
      .returning({ size: sizeExpr });
    deletedByAge = deleted.length;
    freedBytes += deleted.reduce((sum, d) => sum + Number(d.size), 0);
  }

  // 2. 按全局总容量上限清理（从最旧开始删，直到不超过上限）
  if (maxSizeMb > 0) {
    const maxBytes = maxSizeMb * 1024 * 1024;
    const [agg] = await db
      .select({ total: sql<string>`coalesce(sum(length(${terminalRecordings.events}::text)), 0)::bigint` })
      .from(terminalRecordings);
    let currentTotal = Number(agg?.total ?? 0);
    if (currentTotal > maxBytes) {
      const rows = await db
        .select({ id: terminalRecordings.id, size: sizeExpr })
        .from(terminalRecordings)
        .orderBy(asc(terminalRecordings.createdAt));
      const idsToDelete: number[] = [];
      for (const row of rows) {
        if (currentTotal <= maxBytes) break;
        idsToDelete.push(row.id);
        const sz = Number(row.size);
        currentTotal -= sz;
        freedBytes += sz;
      }
      if (idsToDelete.length > 0) {
        await db.delete(terminalRecordings).where(inArray(terminalRecordings.id, idsToDelete));
        deletedBySize = idsToDelete.length;
      }
    }
  }

  const [after] = await db
    .select({ total: sql<string>`coalesce(sum(length(${terminalRecordings.events}::text)), 0)::bigint` })
    .from(terminalRecordings);
  return { deletedByAge, deletedBySize, freedBytes, remainingBytes: Number(after?.total ?? 0) };
}
