import { describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const { execute, readSnapshot } = vi.hoisted(() => ({
  execute: vi.fn<(query: SQL) => Promise<unknown[]>>(async () => []),
  readSnapshot: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work({ execute })),
}));

vi.mock('../../db', () => ({
  readSnapshot,
  withDbExecutor: (_tx: unknown, work: () => Promise<unknown>) => work(),
}));
vi.mock('../../config', () => ({ config: { database: { maxConnections: 12 } } }));
vi.mock('../../lib/context', () => ({
  currentUser: () => ({ userId: 1, username: 'admin', tenantId: 1, roles: ['user'] }),
}));
vi.mock('../../lib/tenant', () => ({ getTenantScopeId: () => 1 }));

import { runAnalyticsQuery } from './analytics-query-budget';

const dialect = new PgDialect({ casing: 'snake_case' });

describe('runAnalyticsQuery', () => {
  it('sets a bounded work_mem inside the analytics snapshot transaction', async () => {
    await runAnalyticsQuery(async () => 'ok');
    const rendered = execute.mock.calls.map(([query]) => dialect.sqlToQuery(query).sql);
    expect(rendered.some((text) => text.includes('set local work_mem') && text.includes("'32MB'"))).toBe(true);
    expect(rendered.some((text) => text.includes('set local statement_timeout'))).toBe(true);
    expect(readSnapshot).toHaveBeenCalledTimes(1);
  });
});
