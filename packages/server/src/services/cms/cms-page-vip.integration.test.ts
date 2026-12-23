import { afterAll, describe, expect, it } from 'vitest';
import { drizzle } from 'drizzle-orm/postgres-js';
import { sql } from 'drizzle-orm';
import { createPgClient } from '../../db/client';
import { withDbExecutor } from '../../db';
import * as schema from '../../db/schema';
import { hasCmsPageVip } from './cms-page-vip';

const connection = process.env.TEST_CMS_VIP_DATABASE_URL;
if (connection) {
  const url = new URL(connection);
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !['/zenith_review', '/zenith_analytics_review'].includes(url.pathname)
  ) {
    throw new Error('CMS VIP requires a disposable local review database');
  }
}
const client = connection ? createPgClient(connection, { max: 1 }) : null;
const fixtureDb = client ? drizzle(client, { schema, casing: 'snake_case' }) : null;
afterAll(async () => {
  await client?.end();
});

describe.skipIf(!connection)('CMS VIP eligibility from PostgreSQL', () => {
  it('allows only the authenticated active member in the exact tenant and reflects expiry, revocation and deletion', async () => {
    const rollback = new Error('rollback CMS VIP fixture');
    await fixtureDb!
      .transaction((tx) =>
        withDbExecutor(tx, async () => {
          const [member] = await tx.execute<{ id: number }>(sql`
        INSERT INTO ${schema.members} (nickname, status, vip_expire_at)
        VALUES ('CMS VIP test subject', 'active', statement_timestamp() + interval '1 hour') RETURNING id
      `);
          const viewer = { memberId: member.id, tenantId: null };
          expect(await hasCmsPageVip(viewer)).toBe(true);
          expect(await hasCmsPageVip({ ...viewer, tenantId: 2 })).toBe(false);

          await tx.execute(
            sql`UPDATE ${schema.members} SET vip_expire_at = statement_timestamp() WHERE id = ${member.id}`,
          );
          expect(await hasCmsPageVip(viewer)).toBe(false);

          await tx.execute(
            sql`UPDATE ${schema.members} SET vip_expire_at = statement_timestamp() + interval '1 hour', status = 'inactive' WHERE id = ${member.id}`,
          );
          expect(await hasCmsPageVip(viewer)).toBe(false);

          await tx.execute(
            sql`UPDATE ${schema.members} SET status = 'active', deleted_at = statement_timestamp() WHERE id = ${member.id}`,
          );
          expect(await hasCmsPageVip(viewer)).toBe(false);

          await tx.execute(
            sql`UPDATE ${schema.members} SET deleted_at = NULL, vip_expire_at = NULL WHERE id = ${member.id}`,
          );
          expect(await hasCmsPageVip(viewer)).toBe(false);
          throw rollback;
        }),
      )
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
  });
});
