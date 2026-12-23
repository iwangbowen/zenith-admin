import { HttpResponse } from 'msw';
import {
  dbAdminContract,
  DB_ADMIN_IMPORT_TASK_TYPE,
  encodeDbAdminCsv,
  isDbAdminProtectedSchema,
} from '@zenith/shared/ops';
import { mock } from '@/mocks/utils/contract';
import { badRequest, conflict, forbidden, notFound } from '@/mocks/utils/handlers';
import { mockDateTime } from '@/mocks/utils/date';
import { createImmediateMockTask } from './async-tasks';
import { bumpRowVersion, ensureRowVersion, findTable, prettySize, tableSize, tables } from './db-admin-demo-tables';
import {
  applyRowsQuery,
  browseRows,
  browseSql,
  queryHistory,
  recordHistory,
  runMockQuery,
} from './db-admin-demo-query';
import {
  assertWritableTableName,
  buildInsertRow,
  buildPreviewSql,
  columnValueText,
  executeBatchChanges,
  failWith,
  matchesColumnText,
  pkKeyOfRow,
  prepareBatchChanges,
  previewImport,
  previewWarnings,
  primaryKeyColumns,
  rowMatchesPk,
  writableEntries,
  writableTable,
} from './db-admin-demo-writes';

function assertMaintenanceSchema(schema: string): void {
  if (isDbAdminProtectedSchema(schema)) {
    failWith(forbidden(`禁止对系统 schema 执行运维操作：${schema}`, { status: 403 }));
  }
}

export const dbAdminHandlers = [
  // 数据库终端可用性（Demo 模式无真实服务端，统一不可用）
  mock(dbAdminContract.terminalAvailability, ({ ok }) =>
    ok({ available: false, version: null, reason: 'Demo 模式不支持数据库终端（psql 会话需真实服务端）' }),
  ),

  mock(dbAdminContract.tables, ({ ok }) => {
    return ok(
      tables.map((t) => {
        const size = tableSize(t);
        return {
          schema: t.schema,
          name: t.name,
          kind: t.kind,
          rowEstimate: t.rows.length,
          sizeBytes: size,
          sizeText: prettySize(size),
          comment: t.comment,
        };
      }),
      'success',
    );
  }),

  mock(dbAdminContract.overview, ({ ok }) => {
    const tableDefs = tables.filter((t) => t.kind === 'table');
    const viewDefs = tables.filter((t) => t.kind !== 'table');
    const totalRows = tableDefs.reduce((s, t) => s + t.rows.length, 0);
    const dbSize = tables.reduce((s, t) => s + tableSize(t), 0) + 8 * 1024 * 1024;
    const topTables = [...tables]
      .map((t) => ({
        schema: t.schema,
        name: t.name,
        sizeBytes: tableSize(t),
        sizeText: prettySize(tableSize(t)),
        rowEstimate: t.rows.length,
      }))
      .sort((a, b) => b.sizeBytes - a.sizeBytes)
      .slice(0, 10);
    return ok(
      {
        version: '16.4',
        databaseName: 'zenith_admin',
        databaseSize: dbSize,
        databaseSizeText: prettySize(dbSize),
        schemaCount: 3,
        tableCount: tableDefs.length,
        viewCount: viewDefs.length,
        indexCount: tables.reduce((s, t) => s + t.indexes.length, 0),
        totalRowEstimate: totalRows,
        activeConnections: 5,
        maxConnections: 100,
        startedAt: mockDateTime(),
        uptimeSeconds: 86400 * 3 + 3600 * 5,
        topTables,
      },
      'success',
    );
  }),

  mock(dbAdminContract.tableStructure, ({ params, ok }) => {
    const t = findTable(params.schema, params.name);
    if (!t) return notFound('表不存在', { status: 404 });
    return ok(
      {
        columns: t.columns,
        indexes: t.indexes,
        foreignKeys: t.foreignKeys,
        primaryKey: t.columns.filter((c) => c.isPrimaryKey).map((c) => c.name),
      },
      'success',
    );
  }),

  mock(dbAdminContract.tableRows, ({ params, query, ok }) => {
    const t = findTable(params.schema, params.name);
    if (!t) return notFound('表不存在', { status: 404 });
    if (query.where?.trim()) return badRequest('演示模式仅支持条件筛选。', { status: 400 });
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const filtered = applyRowsQuery(t, {
      orderBy: query.orderBy,
      orderDir: query.orderDir,
      filtersStr: query.filters,
      search: query.search,
    });
    const start = (page - 1) * pageSize;
    const list = filtered.slice(start, start + pageSize);
    const hasRowVersions = t.kind === 'table' && t.columns.some((column) => column.isPrimaryKey);
    const rowVersions = list.map((row) => (hasRowVersions ? ensureRowVersion(row) : null));
    return ok({ list, rowVersions, total: filtered.length, page, pageSize }, 'success');
  }),

  mock(dbAdminContract.tableBrowse, ({ params, body, ok }) => {
    const table = findTable(params.schema, params.name);
    if (!table) return notFound('表不存在', { status: 404 });
    if (body.where?.trim()) return badRequest('演示模式仅支持条件筛选。', { status: 400 });
    const { page, pageSize } = body;
    const rows = browseRows(table, body);
    const start = (page - 1) * pageSize;
    const list = rows.slice(start, start + pageSize);
    const versioned = table.kind === 'table' && table.columns.some((column) => column.isPrimaryKey);
    const truncatedCells: Array<{ row: number; column: string }> = [];
    const preview = list.map((record, row) => {
      if (!versioned) return record;
      return Object.fromEntries(
        Object.entries(record).map(([column, value]) => {
          if (typeof value !== 'string' || value.length <= 1024) return [column, value];
          const characters = Array.from(value);
          if (characters.length <= 1024) return [column, value];
          truncatedCells.push({ row, column });
          return [column, characters.slice(0, 1024).join('')];
        }),
      );
    });
    return ok({
      list: preview,
      rowVersions: list.map((row) => (versioned ? ensureRowVersion(row) : null)),
      total: null,
      page,
      pageSize,
      hasMore: start + list.length < rows.length,
      nextCursor: null,
      truncatedCells,
    });
  }),

  mock(dbAdminContract.countTableBrowse, ({ params, body, ok }) => {
    const table = findTable(params.schema, params.name);
    if (!table) return notFound('表不存在', { status: 404 });
    if (body.where?.trim()) return badRequest('演示模式仅支持条件筛选。', { status: 400 });
    return ok({ total: browseRows(table, body).length });
  }),

  mock(dbAdminContract.getTableCell, ({ params, body, ok }) => {
    const table = findTable(params.schema, params.name);
    if (!table) return notFound('表不存在', { status: 404 });
    if (!table.columns.some((column) => column.name === body.column)) return badRequest('字段不存在', { status: 400 });
    const keys = table.columns.filter((column) => column.isPrimaryKey);
    if (!keys.length || !body.version) return badRequest('读取完整值需要当前记录的主键和版本', { status: 400 });
    const row = table.rows.find((record) => keys.every(({ name }) => String(record[name]) === String(body.pk[name])));
    if (!row || ensureRowVersion(row) !== body.version) return conflict('记录已变更，请刷新表数据', { status: 409 });
    return ok({ value: row[body.column] ?? null });
  }),

  mock(dbAdminContract.exportBrowseCsv, ({ params, body }) => {
    const table = findTable(params.schema, params.name);
    if (!table) return notFound('表不存在', { status: 404 });
    if (body.where?.trim()) return badRequest('演示模式仅支持条件筛选。', { status: 400 });
    const csv = encodeDbAdminCsv(table.columns, browseRows(table, body), body.mode);
    return new HttpResponse('\uFEFF' + csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
  }),

  mock(dbAdminContract.tableBrowseSql, ({ params, body, ok }) => {
    const table = findTable(params.schema, params.name);
    if (!table) return notFound('表不存在', { status: 404 });
    if (body.where?.trim()) return badRequest('演示模式仅支持条件筛选。', { status: 400 });
    return ok({ sql: browseSql(table, body) });
  }),

  mock(dbAdminContract.insertRow, ({ params, body, ok }) => {
    const t = writableTable(params.schema, params.name);
    const { row } = executeBatchChanges(t, { inserts: [body.values] });
    return ok(row ?? {}, 'success');
  }),

  mock(dbAdminContract.updateRow, ({ params, body, ok }) => {
    const t = writableTable(params.schema, params.name);
    const { row } = executeBatchChanges(t, { updates: [body] });
    return ok(row ?? {}, 'success');
  }),

  // 批量变更行（事务语义：先全量校验，再按 INSERT → UPDATE → DELETE 应用；失败整批回滚）
  mock(dbAdminContract.batchMutate, ({ params, body, ok }) => {
    const t = writableTable(params.schema, params.name);
    const { result } = executeBatchChanges(t, body);
    return ok(result, 'success');
  }),

  mock(dbAdminContract.previewBatchMutate, ({ params, body, ok }) => {
    const t = writableTable(params.schema, params.name);
    const changes = prepareBatchChanges(t, body);
    const conflicts: import('@zenith/shared/ops').DbAdminMutationConflict[] = [];
    if (body.inspectConflicts) {
      for (const change of changes) {
        if (change.operation === 'insert') continue;
        const row = t.rows.find((item) => rowMatchesPk(item, change.pkConditions));
        const { operation, pk } = change;
        if (!row) {
          conflicts.push({ operation, pk, reason: 'missing', fields: [] });
          continue;
        }
        if (change.operation === 'delete') {
          if (ensureRowVersion(row) !== change.version)
            conflicts.push({ operation, pk, reason: 'changed', fields: [] });
          continue;
        }
        const fields = change.originals.flatMap(({ column, text }) => {
          if (matchesColumnText(column, row[column.name], text)) return [];
          const value = columnValueText(column, row[column.name])?.text ?? null;
          const characters = value === null ? null : Array.from(value);
          return [
            {
              column: column.name,
              current: characters?.slice(0, 4096).join('') ?? null,
              truncated: (characters?.length ?? 0) > 4096,
            },
          ];
        });
        if (fields.length) conflicts.push({ operation, pk, reason: 'changed', fields });
      }
    }
    return ok({ sql: buildPreviewSql(t, changes), warnings: previewWarnings(changes), conflicts }, 'success');
  }),

  mock(dbAdminContract.deleteRow, ({ params, body, ok }) => {
    const t = writableTable(params.schema, params.name);
    executeBatchChanges(t, { deletes: [body] });
    return ok(null, '已删除');
  }),

  mock(dbAdminContract.truncateTable, ({ params, ok }) => {
    assertWritableTableName(params.schema, params.name);
    const t = findTable(params.schema, params.name);
    if (!t) failWith(notFound('表不存在', { status: 404 }));
    if (t.kind !== 'table') failWith(badRequest('只有普通表支持截断', { status: 400 }));
    t.rows.length = 0;
    return ok(null, '已截断');
  }),

  // 执行 SQL
  mock(dbAdminContract.query, ({ body, ok }) => {
    const r = runMockQuery(body.sql);
    const wantPage = body.page != null && body.pageSize != null && body.pageSize > 0 && r.paginatable;
    if (wantPage) {
      const page = body.page!;
      const pageSize = body.pageSize!;
      const total = r.rows.length;
      const start = (page - 1) * pageSize;
      const rows = r.rows.slice(start, start + pageSize);
      recordHistory(body.sql, r.durationMs, rows.length, true, null);
      return ok(
        {
          columns: r.columns,
          rows,
          rowCount: rows.length,
          durationMs: r.durationMs,
          truncated: false,
          paginated: true,
          total,
          page,
          pageSize,
        },
        'success',
      );
    }
    const rows = r.rows.slice(0, 5000);
    recordHistory(body.sql, r.durationMs, rows.length, true, null);
    return ok(
      {
        columns: r.columns,
        rows,
        rowCount: rows.length,
        durationMs: r.durationMs,
        truncated: r.rows.length > 5000,
        paginated: false,
        total: null,
        page: null,
        pageSize: null,
      },
      'success',
    );
  }),

  // 取消查询（Demo 模式下查询瞬时返回，恒为已结束）
  mock(dbAdminContract.cancelQuery, ({ ok }) => ok({ ok: false }, 'success')),

  mock(dbAdminContract.importRows, ({ params, body, ok }) => {
    const t = writableTable(params.schema, params.name);
    if (body.rows.length === 0) failWith(badRequest('没有可导入的数据', { status: 400 }));
    const entriesList = body.rows.map((row) => writableEntries(t, row, 'insert'));
    const pkColumns = primaryKeyColumns(t);
    const originalRows = new Set(t.rows);
    const rows = [...t.rows];
    let rowNumber = 0;
    for (const entries of entriesList) {
      rowNumber += 1;
      const row = buildInsertRow(t, entries, rows);
      if (pkColumns.length > 0) {
        const key = pkKeyOfRow(pkColumns, row);
        if (rows.some((existing) => pkKeyOfRow(pkColumns, existing) === key)) {
          failWith(
            badRequest(
              `导入至第 ${rowNumber} 行（已撤销本次写入）失败：duplicate key value violates unique constraint`,
              { status: 400 },
            ),
          );
        }
      }
      rows.push(row);
    }
    for (const row of rows) {
      if (!originalRows.has(row)) bumpRowVersion(row);
    }
    t.rows.splice(0, t.rows.length, ...rows);
    return ok({ inserted: body.rows.length }, 'success');
  }),

  mock(dbAdminContract.previewImportRows, async ({ params, body, ok }) => {
    const table = writableTable(params.schema, params.name);
    const preview = await previewImport(table, body.rows);
    return ok({
      total: body.rows.length,
      valid: preview.accepted.length,
      errors: preview.errors.slice(0, 200).map(({ duplicate: _duplicate, ...error }) => error),
      truncated: preview.errors.length > 200,
    });
  }),

  mock(dbAdminContract.submitImportRows, async ({ params, body, ok }) => {
    const table = writableTable(params.schema, params.name);
    const preview = await previewImport(table, body.rows);
    if (body.duplicateMode === 'error' && preview.errors.length) {
      return badRequest(preview.errors[0]!.message, { status: 400 });
    }
    for (const row of preview.accepted) bumpRowVersion(row);
    table.rows.push(...preview.accepted);
    const task = createImmediateMockTask({
      taskType: DB_ADMIN_IMPORT_TASK_TYPE,
      title: `导入 ${params.schema}.${params.name}`,
      module: '数据库管理',
    });
    task.totalCount = body.rows.length;
    task.processedCount = body.rows.length;
    task.failedCount = preview.errors.filter((error) => !error.duplicate).length;
    task.result = {
      total: body.rows.length,
      inserted: preview.accepted.length,
      skipped: preview.errors.filter((error) => error.duplicate).length,
      failed: task.failedCount,
    };
    return ok({ taskId: task.id });
  }),

  mock(dbAdminContract.explain, ({ body, ok }) => {
    const analyze = Boolean(body.analyze);
    const plan = {
      Plan: {
        'Node Type': 'Seq Scan',
        'Relation Name': 'users',
        Alias: 'users',
        'Startup Cost': 0.0,
        'Total Cost': 12.34,
        'Plan Rows': 42,
        'Plan Width': 96,
        ...(analyze
          ? { 'Actual Startup Time': 0.012, 'Actual Total Time': 0.187, 'Actual Rows': 42, 'Actual Loops': 1 }
          : {}),
        Filter: "(status = 'enabled'::text)",
      },
      ...(analyze ? { 'Planning Time': 0.123, 'Execution Time': 0.256 } : {}),
    };
    return ok({ plan, durationMs: analyze ? 9 : 4, analyzed: analyze }, 'success');
  }),

  mock(dbAdminContract.history, ({ ok, paginate }) => ok(paginate(queryHistory), 'success')),

  mock(dbAdminContract.removeHistory, ({ params, ok }) => {
    const idx = queryHistory.findIndex((h) => h.id === params.id);
    if (idx !== -1) queryHistory.splice(idx, 1);
    return ok(null, '已删除');
  }),

  mock(dbAdminContract.clearHistory, ({ ok }) => {
    queryHistory.length = 0;
    return ok(null, '已清空');
  }),

  // ER 图
  mock(dbAdminContract.erSchema, ({ ok }) => {
    return ok(
      {
        tables: tables.map((t) => ({
          schema: t.schema,
          name: t.name,
          columns: t.columns.map((c) => ({
            name: c.name,
            dataType: c.dataType.split(' ')[0],
            isPrimaryKey: c.isPrimaryKey,
          })),
        })),
        foreignKeys: tables.flatMap((t) =>
          t.foreignKeys.map((fk) => ({
            schema: t.schema,
            table: t.name,
            columns: fk.columns,
            referencedSchema: fk.referencedSchema,
            referencedTable: fk.referencedTable,
            referencedColumns: fk.referencedColumns,
          })),
        ),
      },
      'success',
    );
  }),

  mock(dbAdminContract.erDiagram, ({ ok }) => {
    return ok(
      tables.flatMap((t) =>
        t.foreignKeys.map((fk) => ({
          schema: t.schema,
          table: t.name,
          columns: fk.columns,
          referencedSchema: fk.referencedSchema,
          referencedTable: fk.referencedTable,
          referencedColumns: fk.referencedColumns,
        })),
      ),
      'success',
    );
  }),

  // 导出（CSV / JSON）— 返回文本，供下载按钮工作
  mock(dbAdminContract.exportQueryCsv, ({ body }) => {
    const result = runMockQuery(body.sql);
    const header = result.columns.map((c) => c.name).join(',');
    const lines = result.rows.map((r) => result.columns.map((c) => String(r[c.name] ?? '')).join(','));
    return new HttpResponse(`\uFEFF${header}\n${lines.join('\n')}`, {
      headers: { 'Content-Type': 'text/csv; charset=utf-8' },
    });
  }),

  mock(dbAdminContract.exportQueryJson, ({ body }) => {
    const result = runMockQuery(body.sql);
    return new HttpResponse(JSON.stringify(result.rows, null, 2), {
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }),

  mock(dbAdminContract.exportTableCsv, ({ params }) => {
    const t = findTable(params.schema, params.name);
    if (!t) return notFound('表不存在', { status: 404 });
    const csv = encodeDbAdminCsv(t.columns, browseRows(t, {}), 'excel');
    return new HttpResponse('\uFEFF' + csv, {
      headers: { 'Content-Type': 'text/csv; charset=utf-8' },
    });
  }),

  mock(dbAdminContract.exportTableSql, ({ params }) => {
    const t = findTable(params.schema, params.name);
    if (!t) return notFound('表不存在', { status: 404 });
    const lines = t.rows.map((r) => {
      const cols = t.columns.map((c) => `"${c.name}"`).join(', ');
      const vals = t.columns
        .map((c) => {
          const v = r[c.name];
          if (v == null) return 'NULL';
          return typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`;
        })
        .join(', ');
      return `INSERT INTO "${t.schema}"."${t.name}" (${cols}) VALUES (${vals});`;
    });
    return new HttpResponse(`-- Demo export: ${t.schema}.${t.name}\n${lines.join('\n')}`, {
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }),

  // ─── 运维：活动连接 ──────────────────────────────────────────────────────────
  mock(dbAdminContract.activity, ({ ok }) => {
    const now = mockDateTime();
    return ok(
      [
        {
          pid: 101,
          username: 'postgres',
          applicationName: 'zenith-admin',
          clientAddr: '172.18.0.1',
          database: 'zenith_admin',
          state: 'active',
          waitEventType: null,
          waitEvent: null,
          backendType: 'client backend',
          query: 'SELECT * FROM pg_stat_activity WHERE datname = current_database()',
          querySeconds: 0.03,
          xactSeconds: 0.03,
          backendSeconds: 1820,
          queryStart: now,
          backendStart: now,
          blockedBy: [],
          isCurrent: true,
        },
        {
          pid: 102,
          username: 'postgres',
          applicationName: 'zenith-admin',
          clientAddr: '172.18.0.1',
          database: 'zenith_admin',
          state: 'idle',
          waitEventType: 'Client',
          waitEvent: 'ClientRead',
          backendType: 'client backend',
          query: 'SELECT id, username FROM users WHERE status = $1',
          querySeconds: 12.4,
          xactSeconds: null,
          backendSeconds: 3600,
          queryStart: now,
          backendStart: now,
          blockedBy: [],
          isCurrent: false,
        },
        {
          pid: 103,
          username: 'app',
          applicationName: 'worker',
          clientAddr: '172.18.0.5',
          database: 'zenith_admin',
          state: 'active',
          waitEventType: 'Lock',
          waitEvent: 'transactionid',
          backendType: 'client backend',
          query: 'UPDATE operation_logs SET module = $1 WHERE id = $2',
          querySeconds: 45.8,
          xactSeconds: 46.0,
          backendSeconds: 600,
          queryStart: now,
          backendStart: now,
          blockedBy: [104],
          isCurrent: false,
        },
        {
          pid: 104,
          username: 'app',
          applicationName: 'worker',
          clientAddr: '172.18.0.6',
          database: 'zenith_admin',
          state: 'idle in transaction',
          waitEventType: null,
          waitEvent: null,
          backendType: 'client backend',
          query: 'BEGIN',
          querySeconds: 60.1,
          xactSeconds: 62.0,
          backendSeconds: 700,
          queryStart: now,
          backendStart: now,
          blockedBy: [],
          isCurrent: false,
        },
      ],
      'success',
    );
  }),

  mock(dbAdminContract.cancelBackend, ({ ok }) => ok({ ok: true }, 'success')),
  mock(dbAdminContract.terminateBackend, ({ ok }) => ok({ ok: true }, 'success')),

  // ─── 运维：表维护 ────────────────────────────────────────────────────────────
  mock(dbAdminContract.maintenanceTables, ({ ok }) => {
    const now = mockDateTime();
    return ok(
      tables
        .filter((t) => t.kind === 'table')
        .map((t, i) => {
          const live = t.rows.length;
          const dead = Math.round(live * [0.28, 0.05, 0.12, 0.02, 0.01][i % 5]);
          const total = live + dead;
          const size = tableSize(t);
          return {
            schema: t.schema,
            name: t.name,
            liveTuples: live,
            deadTuples: dead,
            deadRatio: total > 0 ? Math.round((dead / total) * 10000) / 100 : 0,
            sizeBytes: size,
            sizeText: prettySize(size),
            lastVacuum: i % 3 === 0 ? now : null,
            lastAutovacuum: now,
            lastAnalyze: i % 2 === 0 ? now : null,
            lastAutoanalyze: now,
            vacuumCount: i,
            autovacuumCount: i * 3,
            analyzeCount: i,
            autoanalyzeCount: i * 2,
          };
        })
        .sort((a, b) => b.deadTuples - a.deadTuples),
      'success',
    );
  }),

  mock(dbAdminContract.runMaintenance, ({ params, ok }) => {
    assertMaintenanceSchema(params.schema);
    return ok(null, '已执行');
  }),
  mock(dbAdminContract.refreshMatview, ({ params, ok }) => {
    assertMaintenanceSchema(params.schema);
    return ok(null, '已刷新');
  }),

  // ─── 运维：索引健康 ──────────────────────────────────────────────────────────
  mock(dbAdminContract.indexHealth, ({ ok }) => {
    return ok(
      {
        unused: [
          {
            schema: 'public',
            table: 'operation_logs',
            index: 'idx_operation_logs_module',
            scans: 0,
            sizeBytes: 32768,
            sizeText: '32 kB',
            isUnique: false,
            isPrimary: false,
            columns: ['module'],
            definition: 'CREATE INDEX idx_operation_logs_module ON public.operation_logs USING btree (module)',
            partitions: 1,
          },
          {
            schema: 'public',
            table: 'users',
            index: 'idx_users_nickname',
            scans: 0,
            sizeBytes: 16384,
            sizeText: '16 kB',
            isUnique: false,
            isPrimary: false,
            columns: ['nickname'],
            definition: 'CREATE INDEX idx_users_nickname ON public.users USING btree (nickname)',
            partitions: 1,
          },
          {
            schema: 'public',
            table: 'menus',
            index: 'idx_menus_name',
            scans: 0,
            sizeBytes: 16384,
            sizeText: '16 kB',
            isUnique: true,
            isPrimary: false,
            columns: ['name'],
            definition: 'CREATE UNIQUE INDEX idx_menus_name ON public.menus USING btree (name)',
            partitions: 1,
          },
          {
            schema: 'public',
            table: 'iot_telemetry',
            index: 'idx_iot_telemetry_time_brin',
            scans: 0,
            sizeBytes: 73728,
            sizeText: '72 kB',
            isUnique: false,
            isPrimary: false,
            columns: ['reported_at'],
            definition:
              'CREATE INDEX idx_iot_telemetry_time_brin ON ONLY public.iot_telemetry USING brin (reported_at)',
            partitions: 9,
          },
        ],
        duplicate: [
          {
            schema: 'public',
            table: 'users',
            columns: ['email'],
            shape: 'USING btree (email)',
            indexes: [
              {
                schema: 'public',
                table: 'users',
                index: 'users_email_key',
                scans: 1240,
                sizeBytes: 24576,
                sizeText: '24 kB',
                isUnique: true,
                isPrimary: false,
                columns: ['email'],
                definition: 'CREATE UNIQUE INDEX users_email_key ON public.users USING btree (email)',
                partitions: 1,
              },
              {
                schema: 'public',
                table: 'users',
                index: 'idx_users_email',
                scans: 12,
                sizeBytes: 24576,
                sizeText: '24 kB',
                isUnique: false,
                isPrimary: false,
                columns: ['email'],
                definition: 'CREATE INDEX idx_users_email ON public.users USING btree (email)',
                partitions: 1,
              },
            ],
          },
        ],
        totalIndexes: 38,
        totalIndexBytes: 1572864,
      },
      'success',
    );
  }),

  // ─── 对象浏览 ────────────────────────────────────────────────────────────────
  mock(dbAdminContract.objects, ({ ok }) => {
    return ok(
      {
        sequences: [
          {
            schema: 'public',
            name: 'users_id_seq',
            dataType: 'bigint',
            startValue: '1',
            incrementBy: '1',
            lastValue: '42',
          },
          {
            schema: 'public',
            name: 'roles_id_seq',
            dataType: 'bigint',
            startValue: '1',
            incrementBy: '1',
            lastValue: '4',
          },
          {
            schema: 'public',
            name: 'menus_id_seq',
            dataType: 'bigint',
            startValue: '1',
            incrementBy: '1',
            lastValue: '18',
          },
        ],
        functions: [
          {
            schema: 'public',
            name: 'set_updated_at',
            kind: 'function',
            language: 'plpgsql',
            args: '',
            result: 'trigger',
            definition:
              'CREATE OR REPLACE FUNCTION public.set_updated_at()\n RETURNS trigger\n LANGUAGE plpgsql\nAS $function$\nBEGIN\n  NEW.updated_at = now();\n  RETURN NEW;\nEND;\n$function$\n',
          },
          {
            schema: 'public',
            name: 'user_full_name',
            kind: 'function',
            language: 'sql',
            args: 'u users',
            result: 'text',
            definition: null,
          },
        ],
        triggers: [
          {
            schema: 'public',
            table: 'users',
            name: 'trg_users_updated_at',
            enabled: true,
            definition:
              'CREATE TRIGGER trg_users_updated_at BEFORE UPDATE ON public.users FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
          },
        ],
        enums: [
          { schema: 'public', name: 'status', values: ['enabled', 'disabled'] },
          { schema: 'public', name: 'menu_type', values: ['directory', 'menu'] },
          { schema: 'public', name: 'data_scope', values: ['all', 'custom', 'dept_only', 'dept', 'self'] },
        ],
        extensions: [
          { name: 'plpgsql', version: '1.0', schema: 'pg_catalog', comment: 'PL/pgSQL procedural language' },
          { name: 'pg_trgm', version: '1.6', schema: 'public', comment: 'text similarity measurement' },
        ],
      },
      'success',
    );
  }),

  // ─── Drizzle Schema 漂移对照 ──────────────────────────────────────────────────
  mock(dbAdminContract.schemaDrift, ({ ok }) => {
    return ok(
      {
        inSync: false,
        expectedTables: 109,
        actualTables: 110,
        drifts: [
          {
            schema: 'public',
            table: 'users',
            status: 'column_diff',
            columns: [
              { column: 'avatar_url', issue: 'missing_in_db', expected: 'varchar(255)', actual: null },
              { column: 'last_login_at', issue: 'type_mismatch', expected: 'timestamptz', actual: 'timestamp' },
              { column: 'legacy_flag', issue: 'extra_in_db', expected: null, actual: 'boolean' },
            ],
          },
          { schema: 'public', table: 'audit_archive', status: 'extra_in_db', columns: [] },
        ],
      },
      'success',
    );
  }),
];
