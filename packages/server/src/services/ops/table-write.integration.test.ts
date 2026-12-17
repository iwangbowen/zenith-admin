import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

function getIsolatedDatabaseUrl(): string | undefined {
  const value = process.env.TEST_DB_ADMIN_DATABASE_URL;
  if (!value) return undefined;
  const url = new URL(value);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
    || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || !/^\/zenith_db_admin_qa_\d+$/.test(url.pathname) || url.search || url.hash) {
    throw new Error('TEST_DB_ADMIN_DATABASE_URL must name a disposable localhost Zenith database');
  }
  return url.href;
}

const databaseUrl = getIsolatedDatabaseUrl();

describe.skipIf(!databaseUrl)('db-admin writes against PostgreSQL', () => {
  let storage: typeof import('../../db');
  let read: typeof import('./table-crud');
  let write: typeof import('./table-write');
  const table = 'db_admin_qa_rows';

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl!);
    [storage, read, write] = await Promise.all([import('../../db'), import('./table-crud'), import('./table-write')]);
    await storage.db.execute(sql`CREATE TABLE db_admin_qa_rows (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      description text NOT NULL DEFAULT 'initial',
      short_text varchar(3),
      note text DEFAULT 'note',
      amount numeric(24, 6) DEFAULT 0,
      details jsonb,
      items bigint[],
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
  const change = (input: Parameters<typeof write.batchMutateTableRows>[2]) => write.batchMutateTableRows('public', table, input);

  it('previews without writing and preserves exact numbers / JSON / array values and defaults', async () => {
    const input = { inserts: [{}, {
      description: 'NULL',
      note: null,
      amount: '123456789012345.123456',
      details: '{"id":9007199254740993}',
      items: ['9007199254740993', null],
    }, { details: 'null', note: '', amount: '1.1234567' }] };
    const preview = await write.previewBatchTableRows('public', table, input);
    expect(preview.sql).toContain('DEFAULT VALUES');
    expect(preview.warnings.join(' ')).toContain('1.123457');
    expect((await browse()).list).toHaveLength(0);
    await expect(change(input)).resolves.toMatchObject({ result: { inserted: 3 } });
    const rows = await browse();
    expect(rows.list).toMatchObject([
      { description: 'initial', note: 'note', amount: '0.000000', details: null, derived: 'INITIAL' },
      { description: 'NULL', note: null, amount: '123456789012345.123456', details: '{"id": 9007199254740993}', items: '{9007199254740993,NULL}' },
      { details: 'null', note: '', amount: '1.123457' },
    ]);
    expect(rows.rowVersions).toHaveLength(3);
    expect(rows.rowVersions.every(Boolean)).toBe(true);
  });

  it('merges different fields and rolls back an entire conflicting batch', async () => {
    await change({ inserts: [{}, {}] });
    const initial = await browse();
    await change({ updates: [{ pk: { id: '1' }, changes: { note: 'new note' }, originals: { note: 'note' } }] });
    const independent = await change({ updates: [{ pk: { id: '1' }, changes: { description: 'edited' }, originals: { description: 'initial' } }] });
    expect(independent.auditBefore.rows).toMatchObject([{ values: { id: '1', description: 'initial' } }]);
    expect(independent.auditAfter.rows).toMatchObject([{ values: { id: '1', description: 'edited' } }]);
    await expect(change({
      inserts: [{ description: 'rolled back' }],
      updates: [{ pk: { id: '2' }, changes: { note: 'rolled back' }, originals: { note: 'note' } }],
      deletes: [{ pk: { id: '1' }, version: initial.rowVersions[0]! }],
    })).rejects.toMatchObject({ status: 409 });
    await expect(change({
      updates: [{ pk: { id: '1' }, changes: { description: 'stale' }, originals: { description: 'initial' } }],
    })).rejects.toMatchObject({ status: 409 });
    const latest = await browse();
    expect(latest.list).toMatchObject([{ description: 'edited', note: 'new note' }, { description: 'initial', note: 'note' }]);
    await expect(change({ deletes: [{ pk: { id: '1' }, version: latest.rowVersions[0]! }] }))
      .resolves.toMatchObject({ result: { deleted: 1 } });
  });

  it('lets only one concurrent update commit when both sessions edited the same original value', async () => {
    await change({ inserts: [{}] });
    const requests = ['left', 'right'].map((description) => change({
      updates: [{ pk: { id: '1' }, changes: { description }, originals: { description: 'initial' } }],
    }));
    const results = await Promise.allSettled(requests);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
    expect(['left', 'right']).toContain((await browse()).list[0]?.description);
  });

  it('rejects unknown, computed and protected columns before executing a change', async () => {
    for (const row of [{ typo: 'x' }, { derived: 'x' }, { id: '9' }, { short_text: 'abcd' }]) {
      await expect(change({ inserts: [row] })).rejects.toMatchObject({ status: 400 });
    }
    await expect(write.batchMutateTableRows('public', 'operation_logs', { inserts: [{}] }))
      .rejects.toMatchObject({ status: 403 });
    expect((await browse()).list).toHaveLength(0);
  });

  it('applies type-aware rules before paging and keeps equal sort values in primary-key order', async () => {
    await change({ inserts: [
      { description: 'one', amount: '90' },
      { description: 'two', amount: '9' },
      { description: 'three', amount: '90' },
      { description: 'four', amount: '90', note: null },
    ] });
    const criteria = {
      filters: [
        { column: 'amount', op: 'between' as const, values: ['9.0', '100'] },
        { column: 'amount', op: 'in' as const, values: ['090.000', '9.000'] },
      ],
      join: 'and' as const,
      sort: [{ column: 'amount', dir: 'desc' as const }, { column: 'note', dir: 'asc' as const }],
    };
    const first = await read.getTableBrowseRows('public', table, { ...criteria, page: 1, pageSize: 2 });
    const second = await read.getTableBrowseRows('public', table, { ...criteria, page: 2, pageSize: 2 });
    expect(first.total).toBe(4);
    expect(first.list.map((row) => row.id)).toEqual(['1', '3']);
    expect(second.list.map((row) => row.id)).toEqual(['4', '2']);
    const preview = await read.getTableBrowseSql('public', table, criteria);
    const consoleRows = await storage.db.execute(sql.raw(preview.sql));
    expect(consoleRows.map((row) => row.id)).toEqual(['1', '3', '4', '2']);
  });
});
