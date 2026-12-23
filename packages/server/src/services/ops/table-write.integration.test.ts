import { sql } from 'drizzle-orm';
import { parseDbAdminCsv } from '@zenith/shared/ops';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

function getIsolatedDatabaseUrl(): string | undefined {
  const value = process.env.TEST_DB_ADMIN_DATABASE_URL;
  if (!value) return undefined;
  const url = new URL(value);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !/^\/zenith_db_admin_qa_\d+$/.test(url.pathname) ||
    url.search ||
    url.hash
  ) {
    throw new Error('TEST_DB_ADMIN_DATABASE_URL must name a disposable localhost Zenith database');
  }
  return url.href;
}

const databaseUrl = getIsolatedDatabaseUrl();

describe.skipIf(!databaseUrl)('db-admin writes against PostgreSQL', () => {
  let storage: typeof import('../../db');
  let read: typeof import('./table-crud');
  let write: typeof import('./table-write');
  let imports: typeof import('./table-import');
  const table = 'db_admin_qa_rows';

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl!);
    [storage, read, write, imports] = await Promise.all([
      import('../../db'),
      import('./table-crud'),
      import('./table-write'),
      import('./table-import'),
    ]);
    await storage.db.execute(sql`CREATE TABLE db_admin_qa_rows (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      description text NOT NULL DEFAULT 'initial',
      short_text varchar(3),
      note text DEFAULT 'note',
      amount numeric(24, 6) DEFAULT 0,
      details jsonb,
      items bigint[],
      observed_at timestamptz,
      derived text GENERATED ALWAYS AS (upper(description)) STORED
    )`);
    await storage.db.execute(sql`DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zenith_readonly') THEN
          GRANT SELECT ON db_admin_qa_rows TO zenith_readonly;
        END IF;
      END $$`);
  });

  beforeEach(async () => {
    await storage.db.execute(sql`TRUNCATE TABLE db_admin_qa_rows RESTART IDENTITY`);
  });

  afterAll(async () => {
    try {
      await storage?.db.execute(sql`DROP TABLE IF EXISTS db_admin_qa_rows`);
    } finally {
      await storage?.closeDb();
      vi.unstubAllEnvs();
    }
  });

  const browse = () => read.getTableRows('public', table, { page: 1, pageSize: 20, orderDir: 'asc' });
  const change = (input: Parameters<typeof write.batchMutateTableRows>[2]) =>
    write.batchMutateTableRows('public', table, input);

  it('previews without writing and preserves exact numbers / JSON / array values and defaults', async () => {
    const input = {
      inserts: [
        {},
        {
          description: 'NULL',
          note: null,
          amount: '123456789012345.123456',
          details: '{"id":9007199254740993}',
          items: ['9007199254740993', null],
        },
        { details: 'null', note: '', amount: '1.1234567' },
      ],
    };
    const preview = await write.previewBatchTableRows('public', table, input);
    expect(preview.sql).toContain('DEFAULT VALUES');
    expect(preview.warnings.join(' ')).toContain('1.123457');
    expect((await browse()).list).toHaveLength(0);
    await expect(change(input)).resolves.toMatchObject({ result: { inserted: 3 } });
    const rows = await browse();
    expect(rows.list).toMatchObject([
      { description: 'initial', note: 'note', amount: '0.000000', details: null, derived: 'INITIAL' },
      {
        description: 'NULL',
        note: null,
        amount: '123456789012345.123456',
        details: '{"id": 9007199254740993}',
        items: '{9007199254740993,NULL}',
      },
      { details: 'null', note: '', amount: '1.123457' },
    ]);
    expect(rows.rowVersions).toHaveLength(3);
    expect(rows.rowVersions.every(Boolean)).toBe(true);
  });

  it('merges different fields and rolls back an entire conflicting batch', async () => {
    await change({ inserts: [{}, {}] });
    const initial = await browse();
    await change({ updates: [{ pk: { id: '1' }, changes: { note: 'new note' }, originals: { note: 'note' } }] });
    const independent = await change({
      updates: [{ pk: { id: '1' }, changes: { description: 'edited' }, originals: { description: 'initial' } }],
    });
    expect(independent.auditBefore.rows).toMatchObject([{ values: { id: '1', description: 'initial' } }]);
    expect(independent.auditAfter.rows).toMatchObject([{ values: { id: '1', description: 'edited' } }]);
    await expect(
      change({
        inserts: [{ description: 'rolled back' }],
        updates: [{ pk: { id: '2' }, changes: { note: 'rolled back' }, originals: { note: 'note' } }],
        deletes: [{ pk: { id: '1' }, version: initial.rowVersions[0]! }],
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      change({
        updates: [{ pk: { id: '1' }, changes: { description: 'stale' }, originals: { description: 'initial' } }],
      }),
    ).rejects.toMatchObject({ status: 409 });
    const latest = await browse();
    expect(latest.list).toMatchObject([
      { description: 'edited', note: 'new note' },
      { description: 'initial', note: 'note' },
    ]);
    await expect(change({ deletes: [{ pk: { id: '1' }, version: latest.rowVersions[0]! }] })).resolves.toMatchObject({
      result: { deleted: 1 },
    });
  });

  it('lets only one concurrent update commit when both sessions edited the same original value', async () => {
    await change({ inserts: [{}] });
    const requests = ['left', 'right'].map((description) =>
      change({
        updates: [{ pk: { id: '1' }, changes: { description }, originals: { description: 'initial' } }],
      }),
    );
    const results = await Promise.allSettled(requests);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
    expect(['left', 'right']).toContain((await browse()).list[0]?.description);
  });

  it('inspects changed and missing draft targets without writing or returning unrelated fields', async () => {
    await change({ inserts: [{ details: 'null' }, {}, {}] });
    const initial = await browse();
    await change({
      updates: [
        {
          pk: { id: '1' },
          changes: { details: '{"id":9007199254740993}', note: null },
          originals: { details: 'null', note: 'note' },
        },
        { pk: { id: '3' }, changes: { note: 'new' }, originals: { note: 'note' } },
      ],
      deletes: [{ pk: { id: '2' }, version: initial.rowVersions[1]! }],
    });
    const draft = {
      updates: [
        {
          pk: { id: '1' },
          changes: { details: '{}', note: 'draft', description: 'mine' },
          originals: { details: 'null', note: 'note', description: 'initial' },
        },
        { pk: { id: '2' }, changes: { note: 'draft' }, originals: { note: 'note' } },
      ],
      deletes: [{ pk: { id: '3' }, version: initial.rowVersions[2]! }],
    };
    expect((await write.previewBatchTableRows('public', table, draft)).conflicts).toEqual([]);
    const preview = await write.previewBatchTableRows('public', table, { ...draft, inspectConflicts: true });
    expect(preview.conflicts).toEqual(
      expect.arrayContaining([
        {
          operation: 'update',
          pk: { id: '1' },
          reason: 'changed',
          fields: [
            { column: 'details', current: '{"id": 9007199254740993}', truncated: false },
            { column: 'note', current: null, truncated: false },
          ],
        },
        { operation: 'update', pk: { id: '2' }, reason: 'missing', fields: [] },
        { operation: 'delete', pk: { id: '3' }, reason: 'changed', fields: [] },
      ]),
    );
    expect((await browse()).list).toMatchObject([
      { id: '1', description: 'initial', note: null },
      { id: '3', note: 'new' },
    ]);
  });

  it('rejects unknown, computed and protected columns before executing a change', async () => {
    for (const row of [{ typo: 'x' }, { derived: 'x' }, { id: '9' }, { short_text: 'abcd' }]) {
      await expect(change({ inserts: [row] })).rejects.toMatchObject({ status: 400 });
    }
    await expect(write.batchMutateTableRows('public', 'operation_logs', { inserts: [{}] })).rejects.toMatchObject({
      status: 403,
    });
    expect((await browse()).list).toHaveLength(0);
  });

  it('applies type-aware rules before paging and keeps equal sort values in primary-key order', async () => {
    await change({
      inserts: [
        { description: 'one', amount: '90' },
        { description: 'two', amount: '9' },
        { description: 'three', amount: '90' },
        { description: 'four', amount: '90', note: null },
      ],
    });
    const criteria = {
      filters: [
        { column: 'amount', op: 'between' as const, values: ['9.0', '100'] },
        { column: 'amount', op: 'in' as const, values: ['090.000', '9.000'] },
      ],
      join: 'and' as const,
      sort: [
        { column: 'amount', dir: 'desc' as const },
        { column: 'note', dir: 'asc' as const },
      ],
    };
    const first = await read.getTableBrowseRows('public', table, { ...criteria, mode: 'page', page: 1, pageSize: 2 });
    const second = await read.getTableBrowseRows('public', table, { ...criteria, mode: 'page', page: 2, pageSize: 2 });
    expect(first.total).toBeNull();
    await expect(read.countTableBrowseRows('public', table, criteria)).resolves.toEqual({ total: 4 });
    expect(first.list.map((row) => row.id)).toEqual(['1', '3']);
    expect(second.list.map((row) => row.id)).toEqual(['4', '2']);
    const preview = await read.getTableBrowseSql('public', table, criteria);
    const consoleRows = await storage.db.execute(sql.raw(preview.sql));
    expect(consoleRows.map((row) => row.id)).toEqual(['1', '3', '4', '2']);
  });

  it('seeks with exact microseconds, stable primary-key ties and nulls last', async () => {
    await change({
      inserts: [
        { observed_at: '2026-12-17 04:00:00.123456+00' },
        { observed_at: '2026-12-17 04:00:00.123456+00' },
        { observed_at: '2026-12-17 04:00:00.123455+00' },
        {},
      ],
    });
    const criteria = { mode: 'scroll' as const, pageSize: 1, sort: [{ column: 'observed_at', dir: 'desc' as const }] };
    const observed: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 1; page <= 4; page += 1) {
      const result = await read.getTableBrowseRows('public', table, { ...criteria, page, cursor });
      observed.push(result.list[0]?.id);
      expect(result.hasMore).toBe(page < 4);
      cursor = result.nextCursor ?? undefined;
      if (page === 1) {
        expect(cursor).toBeTruthy();
        await expect(
          read.getTableBrowseRows('public', table, { ...criteria, search: 'different', page: 2, cursor }),
        ).rejects.toMatchObject({ status: 400 });
      }
    }
    expect(observed).toEqual(['1', '2', '3', '4']);
  });

  it('returns bounded previews, complete versioned values and complete filtered CSV', async () => {
    const long = '汉🧪'.repeat(900);
    await change({ inserts: [{ details: JSON.stringify({ data: long }) }, { description: 'filtered out' }] });
    const criteria = { filters: [{ column: 'id', op: 'eq' as const, values: ['1'] }] };
    const rows = await read.getTableBrowseRows('public', table, { ...criteria, mode: 'scroll', page: 1, pageSize: 20 });
    expect(rows.truncatedCells).toEqual([{ row: 0, column: 'details' }]);
    expect(Array.from(String(rows.list[0]?.details))).toHaveLength(1024);
    const cell = { pk: { id: '1' }, column: 'details', version: rows.rowVersions[0]! };
    expect((await read.getTableCellValue('public', table, cell)).value).toContain(long);
    const file = await read.streamTableBrowseCsv('public', table, criteria);
    const csv = await new Response(file).text();
    expect(csv).toContain(long);
    expect(csv).not.toContain('filtered out');
    const reimportFile = await read.streamTableBrowseCsv('public', table, criteria, 'reimport');
    const reimportCsv = await new Response(reimportFile).text();
    expect(reimportCsv).toContain('description');
    expect(reimportCsv).toContain(long);
    await change({ updates: [{ pk: { id: '1' }, changes: { note: 'new' }, originals: { note: 'note' } }] });
    await expect(read.getTableCellValue('public', table, cell)).rejects.toMatchObject({ status: 409 });
  });

  it('streams reimportable CSV preserving NULL / empty / text NULL / negative decimals and keeps Excel-safe mode safe', async () => {
    await change({
      inserts: [
        { description: '=1+1', short_text: '', note: null, amount: '-12.340000' },
        { description: 'NULL', short_text: null, note: 'NULL', amount: '-0.500000' },
      ],
    });
    const reimportCsv = await new Response(await read.streamTableBrowseCsv('public', table, {}, 'reimport')).text();
    const parsed = parseDbAdminCsv(reimportCsv, 'reimport');
    const formulaRow = parsed.rows.find((row) => row.description === '=1+1');
    expect(formulaRow).toMatchObject({ short_text: '', note: null, amount: '-12.340000' });
    const textNullRow = parsed.rows.find((row) => row.description === 'NULL');
    expect(textNullRow).toMatchObject({ short_text: null, note: 'NULL', amount: '-0.500000' });

    const excelCsv = await new Response(await read.streamTableBrowseCsv('public', table, {}, 'excel')).text();
    expect(excelCsv).toContain("'=1+1");
    expect(excelCsv).toContain('-12.340000');
    expect(excelCsv).not.toContain("'-12.340000");
  });

  it('locates invalid import cells after a failed cast without writing any rows', async () => {
    const result = await imports.previewTableImport('public', table, [{ amount: '1.23' }, { amount: 'invalid' }]);
    expect(result).toMatchObject({
      total: 2,
      valid: 1,
      truncated: false,
      errors: [{ row: 2, column: 'amount' }],
    });
    expect((await browse()).list).toHaveLength(0);
  });
});
