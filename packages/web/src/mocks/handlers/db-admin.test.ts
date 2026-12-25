import { MOCK_ORIGIN } from '@/mocks/utils/origin';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setupServer } from 'msw/node';
import { dbAdminContract, parseDbAdminCsv } from '@zenith/shared/ops';
import { dbAdminHandlers } from './db-admin';

const server = setupServer(...dbAdminHandlers);
const url = (path: string) => new URL(path, MOCK_ORIGIN).href;

function tablePath(suffix: string, schema = 'public', name = 'departments'): string {
  return `/api/db-admin/tables/${schema}/${name}/${suffix}`;
}

async function requestJson(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: { code: number; message: string; data: unknown } }> {
  const headers: Record<string, string> = {
    ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    ...(init?.method && init.method !== 'GET' ? { 'Idempotency-Key': crypto.randomUUID() } : {}),
    ...(init?.headers as Record<string, string> | undefined),
  };
  const response = await fetch(url(path), { ...init, headers });
  return { status: response.status, body: await response.json() };
}

async function tableRows(
  schema: string,
  name: string,
  query = '',
): Promise<{
  list: Array<Record<string, unknown>>;
  rowVersions: Array<string | null>;
  total: number;
}> {
  const result = await requestJson(`${tablePath('rows', schema, name)}${query}`);
  expect(result.status).toBe(200);
  return result.body.data as {
    list: Array<Record<string, unknown>>;
    rowVersions: Array<string | null>;
    total: number;
  };
}

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('Demo db-admin contract parity', () => {
  it('filters and sorts the complete result before taking a page', async () => {
    const criteria = {
      filters: [
        { column: 'id', op: 'in', values: ['1', '3', '4'] },
        { column: 'id', op: 'gt', values: ['1'] },
      ],
      sort: [{ column: 'id', dir: 'desc' }],
    };
    const browse = await requestJson(tablePath('browse', 'public', 'roles'), {
      method: 'POST',
      body: JSON.stringify({ ...criteria, page: 2, pageSize: 1 }),
    });
    expect(browse).toMatchObject({
      status: 200,
      body: { data: { list: [{ id: 3 }], page: 2, total: null, hasMore: false } },
    });
    const counted = await requestJson(tablePath('browse-count', 'public', 'roles'), {
      method: 'POST',
      body: JSON.stringify(criteria),
    });
    expect(counted).toMatchObject({ status: 200, body: { data: { total: 2 } } });
    const handoff = await requestJson(tablePath('browse-sql', 'public', 'roles'), {
      method: 'POST',
      body: JSON.stringify(criteria),
    });
    expect(handoff).toMatchObject({
      status: 200,
      body: { data: { sql: expect.stringContaining('ORDER BY "id" DESC') } },
    });
  });

  it('exposes identity/generated column metadata and aligned rowVersions', async () => {
    const structure = await requestJson(tablePath('structure', 'public', 'users'));
    expect(structure.status).toBe(200);
    const columns = (structure.body.data as { columns: Array<Record<string, unknown>> }).columns;
    expect(columns[0]).toMatchObject({ name: 'id', isPrimaryKey: true, identity: 'always', generated: false });
    expect(columns[1]).toMatchObject({ name: 'username', identity: null, generated: false });

    const rows = await tableRows('public', 'departments', '?page=1&pageSize=20');
    expect(rows.list).toHaveLength(5);
    expect(rows.rowVersions).toHaveLength(rows.list.length);
    expect(rows.rowVersions.every((version) => typeof version === 'string' && version.length > 0)).toBe(true);

    const viewRows = await tableRows('public', 'v_active_users', '?page=1&pageSize=20');
    expect(viewRows.rowVersions).toEqual(viewRows.list.map(() => null));
    expect(viewRows.rowVersions).toHaveLength(viewRows.list.length);
  });

  it('treats empty insert values as defaults and checks delete version', async () => {
    const inserted = await requestJson(tablePath('rows'), {
      method: 'POST',
      body: JSON.stringify({ values: {} }),
    });
    expect(inserted.status).toBe(200);
    const row = inserted.body.data as Record<string, unknown>;
    expect(row).toMatchObject({ parent_id: 0, name: null, sort: 0, status: 'enabled' });
    expect(typeof row.id).toBe('number');
    expect(typeof row.created_at).toBe('string');

    const rows = await tableRows('public', 'departments', '?page=1&pageSize=100');
    const index = rows.list.findIndex((item) => item.id === row.id);
    expect(index).toBeGreaterThanOrEqual(0);
    const version = rows.rowVersions[index];
    expect(typeof version).toBe('string');

    const stale = await requestJson(tablePath('rows'), {
      method: 'DELETE',
      body: JSON.stringify({ pk: { id: row.id }, version: 'stale-version' }),
    });
    expect(stale.status).toBe(409);
    expect(
      (await tableRows('public', 'departments', '?page=1&pageSize=100')).list.some((item) => item.id === row.id),
    ).toBe(true);

    const deleted = await requestJson(tablePath('rows'), {
      method: 'DELETE',
      body: JSON.stringify({ pk: { id: row.id }, version }),
    });
    expect(deleted.status).toBe(200);
    expect(
      (await tableRows('public', 'departments', '?page=1&pageSize=100')).list.some((item) => item.id === row.id),
    ).toBe(false);
  });

  it('previews batch SQL without writing data', async () => {
    const before = await tableRows('public', 'roles', '?page=1&pageSize=100');
    const role1 = before.list.find((item) => item.id === 1)!;
    const role4 = before.list.find((item) => item.id === 4)!;
    const role4Version = before.rowVersions[before.list.indexOf(role4)]!;
    const preview = await requestJson(tablePath('batch-preview', 'public', 'roles'), {
      method: 'POST',
      body: JSON.stringify({
        inserts: [{ name: '预览角色', code: 'preview_role', status: 'enabled' }],
        updates: [{ pk: { id: 1 }, changes: { remark: '预览备注' }, originals: { remark: role1.remark } }],
        deletes: [{ pk: { id: 4 }, version: role4Version }],
      }),
    });
    expect(preview.status).toBe(200);
    const data = preview.body.data as { sql: string; warnings: string[] };
    expect(data.sql).toContain('INSERT INTO "public"."roles"');
    expect(data.sql).toContain('UPDATE "public"."roles" SET "remark" = \'预览备注\'');
    expect(data.sql).toContain('DELETE FROM "public"."roles"');
    expect(data.sql).toContain("(tableoid::text || ':' || ctid::text || ':' || xmin::text) =");
    expect(Array.isArray(data.warnings)).toBe(true);

    const after = await tableRows('public', 'roles', '?page=1&pageSize=100');
    expect(after.list).toHaveLength(before.list.length);
    expect(after.list.find((item) => item.id === 1)?.remark).toBe(role1.remark);
    expect(after.list.some((item) => item.id === 4)).toBe(true);
  });

  it('rejects invalid columns, originals and versions and rolls back the whole batch', async () => {
    const before = await tableRows('public', 'roles', '?page=1&pageSize=100');
    const role1 = before.list.find((item) => item.id === 1)!;
    const role2 = before.list.find((item) => item.id === 2)!;
    const role2Version = before.rowVersions[before.list.indexOf(role2)]!;

    const staleDelete = await requestJson(tablePath('batch-mutate', 'public', 'roles'), {
      method: 'POST',
      body: JSON.stringify({
        inserts: [{ name: '回滚角色', code: 'rollback_role', status: 'enabled' }],
        updates: [{ pk: { id: 1 }, changes: { remark: '不应保存' }, originals: { remark: role1.remark } }],
        deletes: [{ pk: { id: 2 }, version: 'wrong-version' }],
      }),
    });
    expect(staleDelete.status).toBe(409);
    const afterFailure = await tableRows('public', 'roles', '?page=1&pageSize=100');
    expect(afterFailure.list).toHaveLength(before.list.length);
    expect(afterFailure.list.find((item) => item.id === 1)?.remark).toBe(role1.remark);

    const wrongOriginal = await requestJson(tablePath('batch-mutate', 'public', 'roles'), {
      method: 'POST',
      body: JSON.stringify({
        updates: [{ pk: { id: 1 }, changes: { remark: '原值错误' }, originals: { remark: '不是原值' } }],
      }),
    });
    expect(wrongOriginal.status).toBe(409);

    const missingOriginal = await requestJson(tablePath('batch-mutate', 'public', 'roles'), {
      method: 'POST',
      body: JSON.stringify({
        updates: [{ pk: { id: 1 }, changes: { remark: '缺少原值' }, originals: {} }],
      }),
    });
    expect(missingOriginal.status).toBe(400);
    expect(missingOriginal.body.message).toContain('缺少字段 remark 的原值');

    for (const payload of [
      { inserts: [{ id: 99, name: 'x', code: 'x' }] },
      { inserts: [{ typo: 'x' }] },
      { updates: [{ pk: { id: 1 }, changes: { id: 99 }, originals: { id: 1 } }] },
      {
        updates: [
          { pk: { id: 1 }, changes: { remark: 'x' }, originals: { remark: role1.remark } },
          { pk: { id: 1 }, changes: { remark: 'y' }, originals: { remark: role1.remark } },
        ],
      },
    ]) {
      const rejected = await requestJson(tablePath('batch-mutate', 'public', 'roles'), {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      expect(rejected.status).toBe(400);
    }

    const updatedRows = await tableRows('public', 'roles', '?page=1&pageSize=100');
    const beforeVersion = updatedRows.rowVersions[updatedRows.list.findIndex((item) => item.id === 1)]!;
    const validBatch = await requestJson(tablePath('batch-mutate', 'public', 'roles'), {
      method: 'POST',
      body: JSON.stringify({
        inserts: [{ name: '新增角色', code: 'new_role', status: 'enabled' }],
        updates: [{ pk: { id: 1 }, changes: { remark: '批量更新' }, originals: { remark: role1.remark } }],
        deletes: [{ pk: { id: 2 }, version: role2Version }],
      }),
    });
    expect(validBatch.status).toBe(200);
    expect(validBatch.body.data).toEqual({ inserted: 1, updated: 1, deleted: 1 });
    const finalRows = await tableRows('public', 'roles', '?page=1&pageSize=100');
    expect(finalRows.list).toHaveLength(before.list.length);
    expect(finalRows.list.find((item) => item.id === 1)?.remark).toBe('批量更新');
    expect(finalRows.list.some((item) => item.id === 2)).toBe(false);
    expect(finalRows.list.some((item) => item.code === 'new_role')).toBe(true);
    expect(finalRows.rowVersions[finalRows.list.findIndex((item) => item.id === 1)]).not.toBe(beforeVersion);
  });

  it('keeps SQL NULL distinct from the text value NULL in single-row updates', async () => {
    const initial = await tableRows('public', 'roles', '?page=1&pageSize=100');
    const role3 = initial.list.find((item) => item.id === 3)!;
    expect(role3.remark).toBeNull();

    const textAsNull = await requestJson(tablePath('rows', 'public', 'roles'), {
      method: 'PATCH',
      body: JSON.stringify({ pk: { id: 3 }, changes: { remark: 'NULL' }, originals: { remark: 'NULL' } }),
    });
    expect(textAsNull.status).toBe(409);

    const setTextNull = await requestJson(tablePath('rows', 'public', 'roles'), {
      method: 'PATCH',
      body: JSON.stringify({ pk: { id: 3 }, changes: { remark: 'NULL' }, originals: { remark: null } }),
    });
    expect(setTextNull.status).toBe(200);
    expect((setTextNull.body.data as { remark: unknown }).remark).toBe('NULL');

    const afterSet = await tableRows('public', 'roles', '?page=1&pageSize=100');
    const afterSetVersion = afterSet.rowVersions[afterSet.list.findIndex((item) => item.id === 3)]!;
    expect(afterSet.rowVersions[afterSet.list.findIndex((item) => item.id === 3)]).not.toBe(
      initial.rowVersions[initial.list.findIndex((item) => item.id === 3)],
    );

    const stale = await requestJson(tablePath('rows', 'public', 'roles'), {
      method: 'PATCH',
      body: JSON.stringify({ pk: { id: 3 }, changes: { remark: 'x' }, originals: { remark: null } }),
    });
    expect(stale.status).toBe(409);

    const resetNull = await requestJson(tablePath('rows', 'public', 'roles'), {
      method: 'PATCH',
      body: JSON.stringify({ pk: { id: 3 }, changes: { remark: null }, originals: { remark: 'NULL' } }),
    });
    expect(resetNull.status).toBe(200);
    expect((resetNull.body.data as { remark: unknown }).remark).toBeNull();

    const staleDelete = await requestJson(tablePath('rows', 'public', 'roles'), {
      method: 'DELETE',
      body: JSON.stringify({ pk: { id: 3 }, version: afterSetVersion }),
    });
    expect(staleDelete.status).toBe(409);

    const latest = await tableRows('public', 'roles', '?page=1&pageSize=100');
    const role3Version = latest.rowVersions[latest.list.findIndex((item) => item.id === 3)]!;
    const deleted = await requestJson(tablePath('rows', 'public', 'roles'), {
      method: 'DELETE',
      body: JSON.stringify({ pk: { id: 3 }, version: role3Version }),
    });
    expect(deleted.status).toBe(200);
    const repeated = await requestJson(tablePath('rows', 'public', 'roles'), {
      method: 'DELETE',
      body: JSON.stringify({ pk: { id: 3 }, version: role3Version }),
    });
    expect(repeated.status).toBe(409);
  });

  it('rejects writes to protected tables, system schemas and views', async () => {
    const before = await tableRows('public', 'operation_logs', '?page=1&pageSize=5');
    for (const name of ['operation_logs', 'operation_log_subjects']) {
      const attempts = [
        { path: tablePath('rows', 'public', name), method: 'POST', body: { values: {} } },
        {
          path: tablePath('rows', 'public', name),
          method: 'PATCH',
          body: { pk: { id: 1 }, changes: { description: 'x' }, originals: { description: null } },
        },
        { path: tablePath('rows', 'public', name), method: 'DELETE', body: { pk: { id: 1 }, version: 'x' } },
        { path: tablePath('batch-mutate', 'public', name), method: 'POST', body: { inserts: [{}] } },
        { path: tablePath('batch-preview', 'public', name), method: 'POST', body: { inserts: [{}] } },
        { path: tablePath('import', 'public', name), method: 'POST', body: { rows: [{}] } },
        { path: tablePath('truncate', 'public', name), method: 'POST' },
      ];
      for (const attempt of attempts) {
        const response = await requestJson(attempt.path, {
          method: attempt.method,
          body: attempt.body ? JSON.stringify(attempt.body) : undefined,
        });
        expect(response.status).toBe(403);
      }
    }
    const after = await tableRows('public', 'operation_logs', '?page=1&pageSize=5');
    expect(after.total).toBe(before.total);
    expect(after.list).toEqual(before.list);

    const systemSchema = await requestJson(tablePath('rows', 'pg_catalog', 'pg_class'), {
      method: 'POST',
      body: JSON.stringify({ values: {} }),
    });
    expect(systemSchema.status).toBe(403);

    const viewWrite = await requestJson(tablePath('rows', 'public', 'v_active_users'), {
      method: 'POST',
      body: JSON.stringify({ values: {} }),
    });
    expect(viewWrite.status).toBe(403);
  });

  it('imports rows with defaults atomically and assigns row versions', async () => {
    const empty = await requestJson(tablePath('import', 'public', 'roles'), {
      method: 'POST',
      body: JSON.stringify({ rows: [] }),
    });
    expect(empty.status).toBe(400);

    const badUnknown = await requestJson(tablePath('import', 'public', 'roles'), {
      method: 'POST',
      body: JSON.stringify({ rows: [{ name: '有效' }, { typo: 'x' }] }),
    });
    expect(badUnknown.status).toBe(400);
    const afterBad = await tableRows('public', 'roles', '?page=1&pageSize=100');
    expect(afterBad.list.some((item) => item.name === '有效')).toBe(false);

    const imported = await requestJson(tablePath('import', 'public', 'roles'), {
      method: 'POST',
      body: JSON.stringify({ rows: [{ name: '导入角色', code: 'imported_role', status: 'enabled' }, {}] }),
    });
    expect(imported.status).toBe(200);
    expect(imported.body.data).toEqual({ inserted: 2 });
    const rows = await tableRows('public', 'roles', '?page=1&pageSize=100');
    const importedRow = rows.list.find((item) => item.code === 'imported_role');
    expect(importedRow).toMatchObject({ name: '导入角色', status: 'enabled' });
    const importedVersion = rows.rowVersions[rows.list.indexOf(importedRow!)];
    expect(typeof importedVersion).toBe('string');
  });

  it('uses contract paths for single insert response row', async () => {
    expect(dbAdminContract.insertRow.fullPath).toBe('/api/db-admin/tables/{schema}/{name}/rows');
    const response = await requestJson(tablePath('rows'), {
      method: 'POST',
      body: JSON.stringify({ values: { name: '单行插入', parent_id: 1, sort: 2, status: 'enabled' } }),
    });
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      id: expect.any(Number),
      name: '单行插入',
      parent_id: 1,
      sort: 2,
      status: 'enabled',
    });
  });

  it('exports reimportable and Excel-safe CSV through the same POST route with explicit modes', async () => {
    const imported = await requestJson(tablePath('import', 'public', 'roles'), {
      method: 'POST',
      body: JSON.stringify({
        rows: [
          { name: '空串备注', code: 'csv_probe_empty', sort: 1, status: 'enabled', remark: '' },
          { name: '空值备注', code: 'csv_probe_null', sort: 2, status: 'enabled', remark: null },
          { name: '文本 NULL', code: 'csv_probe_text_null', sort: -7, status: 'enabled', remark: 'NULL' },
          { name: '=1+1', code: 'csv_probe_formula', sort: 3, status: 'enabled', remark: '-cmd' },
        ],
      }),
    });
    expect(imported.status).toBe(200);
    const exportUrl = url(tablePath('browse-export.csv', 'public', 'roles'));
    const postCsv = async (body: Record<string, unknown>): Promise<string> => {
      const response = await fetch(exportUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      return response.text();
    };

    const reimportCsv = await postCsv({ mode: 'reimport' });
    const reimportRows = parseDbAdminCsv(reimportCsv, 'reimport').rows;
    const lineOf = (code: string) => reimportCsv.split('\n').find((line) => line.includes(code)) ?? '';
    expect(lineOf('csv_probe_empty')).toContain(',"",');
    expect(lineOf('csv_probe_null')).toContain(',,');
    expect(reimportRows.find((row) => row.code === 'csv_probe_empty')?.remark).toBe('');
    expect(reimportRows.find((row) => row.code === 'csv_probe_null')?.remark).toBeNull();
    expect(reimportRows.find((row) => row.code === 'csv_probe_text_null')?.remark).toBe('NULL');
    expect(reimportRows.find((row) => row.code === 'csv_probe_text_null')?.sort).toBe('-7');
    expect(reimportRows.find((row) => row.code === 'csv_probe_formula')?.name).toBe('=1+1');
    expect(reimportRows.find((row) => row.code === 'csv_probe_formula')?.remark).toBe('-cmd');

    const excelCsv = await postCsv({ mode: 'excel' });
    const excelRows = parseDbAdminCsv(excelCsv, 'standard').rows;
    expect(excelRows.find((row) => row.code === 'csv_probe_formula')?.name).toBe("'=1+1");
    expect(excelRows.find((row) => row.code === 'csv_probe_formula')?.remark).toBe("'-cmd");
    expect(excelRows.find((row) => row.code === 'csv_probe_text_null')?.sort).toBe('-7');

    const defaultCsv = await postCsv({ filters: [{ column: 'code', op: 'eq', values: ['csv_probe_formula'] }] });
    expect(defaultCsv).toContain("'=1+1");
    const wholeTableCsv = await postCsv({});
    expect(wholeTableCsv).toContain('csv_probe_empty');
    expect(wholeTableCsv).toContain('csv_probe_formula');
  });
});
