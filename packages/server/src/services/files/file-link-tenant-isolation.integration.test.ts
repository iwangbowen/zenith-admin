import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { contextStorage } from 'hono/context-storage';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { exportJobContract } from '@zenith/shared/tasks';
import { businessFileContract, fileAuditContract, fileContract } from '@zenith/shared/platform';

/**
 * 文件下载 / 预览 / 导出链接的租户边界回归。
 *
 * 1. access-url 需要登录且只能为当前租户文件签发；匿名、跨租户访问均不可用。
 * 2. 受控文件的通用 content 链接始终 404；受控文件审计链接还必须同时通过权限和租户条件。
 * 3. 导出下载链接必须携带登录态并命中当前租户任务；脱离上下文匿名访问与跨租户访问均被拒绝。
 * 4. 公共文件按文档约定是「持有 UUID 即可读」的能力链接，但仅限 `public` 可见性；受控文件不会因
 *    链接脱离租户上下文而泄露。
 */
const connection = process.env.RLS_TEST_DATABASE_URL;

describe.skipIf(!connection)('file download / preview / export links across tenant contexts (PostgreSQL)', () => {
  let tempRoot = '';
  let app: Hono;
  let database: typeof import('../../db');
  let schema: typeof import('../../db/schema');
  let withSystemDbScope: typeof import('../../db/scope').withSystemDbScope;
  let signToken: typeof import('../../lib/jwt').signToken;

  const label = `file-link-${randomUUID().slice(0, 8)}`;
  let tenantA = 0;
  let tenantB = 0;
  let userA = 0;
  let userB = 0;
  let roleA = 0;
  let roleB = 0;
  let storageConfigId = 0;
  let publicFileA = '';
  let restrictedFileA = '';
  let restrictedFileB = '';
  let exportJobA = 0;
  let announcementA = 0;
  let businessFileA = 0;
  let tokenA = '';
  let tokenB = '';

  beforeAll(async () => {
    if (!connection) return;
    vi.stubEnv('DATABASE_URL', connection);
    vi.stubEnv('MULTI_TENANT_MODE', 'true');
    vi.stubEnv('LICENSE_MODE', 'off');
    database = await import('../../db');
    schema = await import('../../db/schema');
    withSystemDbScope = (await import('../../db/scope')).withSystemDbScope;
    signToken = (await import('../../lib/jwt')).signToken;
    const [filesRoutes, exportJobsRoutes, fileAuditRoutes, businessFilesRoutes] = await Promise.all([
      import('../../routes/files/files'),
      import('../../routes/tasks/export-jobs'),
      import('../../routes/files/file-audit'),
      import('../../routes/files/business-files'),
    ]);
    app = new Hono();
    app.use('*', contextStorage());
    app.onError((error, c) => {
      if (error instanceof HTTPException) {
        return c.json({ code: error.status, message: error.message, data: null }, error.status);
      }
      return c.json({ code: 500, message: 'internal error', data: null }, 500);
    });
    app.route(fileContract.basePath, filesRoutes.default);
    app.route(exportJobContract.basePath, exportJobsRoutes.default);
    app.route(fileAuditContract.basePath, fileAuditRoutes.default);
    app.route(businessFileContract.basePath, businessFilesRoutes.default);

    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'zenith-file-link-'));
    await mkdir(path.join(tempRoot, 'objects'), { recursive: true });
    await writeFile(path.join(tempRoot, 'objects', 'public-a.txt'), 'public-tenant-a', 'utf8');
    await writeFile(path.join(tempRoot, 'objects', 'restricted-a.txt'), 'restricted-tenant-a', 'utf8');
    await writeFile(path.join(tempRoot, 'objects', 'restricted-b.txt'), 'restricted-tenant-b', 'utf8');

    const { db } = database;
    await withSystemDbScope('test:file-link:setup', async () => {
      const [first, second] = await db
        .insert(schema.tenants)
        .values([
          { name: label, code: `${label}-a` },
          { name: label, code: `${label}-b` },
        ])
        .returning({ id: schema.tenants.id });
      tenantA = first.id;
      tenantB = second.id;
      const [a, b] = await db
        .insert(schema.users)
        .values([
          { username: `${label}-a`, nickname: 'A', password: 'test-only', status: 'enabled', tenantId: tenantA },
          { username: `${label}-b`, nickname: 'B', password: 'test-only', status: 'enabled', tenantId: tenantB },
        ])
        .returning({ id: schema.users.id });
      userA = a.id;
      userB = b.id;
      const [ra, rb] = await db
        .insert(schema.roles)
        .values([
          {
            code: `${label}-a`,
            name: 'auditor A',
            status: 'enabled',
            tenantId: tenantA,
            permissionCodes: ['system:file:audit', 'system:announcement:list'],
          },
          {
            code: `${label}-b`,
            name: 'auditor B',
            status: 'enabled',
            tenantId: tenantB,
            permissionCodes: ['system:file:audit', 'system:announcement:list'],
          },
        ])
        .returning({ id: schema.roles.id });
      roleA = ra.id;
      roleB = rb.id;
      await db.insert(schema.userRoles).values([
        { userId: userA, roleId: roleA },
        { userId: userB, roleId: roleB },
      ]);
      const [storage] = await db
        .insert(schema.fileStorageConfigs)
        .values({
          name: `${label}-storage`,
          provider: 'local',
          status: 'enabled',
          isDefault: false,
          accessStrategy: 'proxy',
          uploadMode: 'server-proxy',
          localRootPath: tempRoot,
        })
        .returning({ id: schema.fileStorageConfigs.id });
      storageConfigId = storage.id;
      const inserted = await db
        .insert(schema.managedFiles)
        .values([
          {
            id: randomUUID(),
            storageConfigId,
            storageName: `${label}-storage`,
            provider: 'local',
            originalName: 'public-a.txt',
            objectKey: 'objects/public-a.txt',
            size: 15,
            mimeType: 'text/plain',
            extension: 'txt',
            accessStrategy: 'proxy',
            visibility: 'public',
            gcState: 'live',
            tenantId: tenantA,
          },
          {
            id: randomUUID(),
            storageConfigId,
            storageName: `${label}-storage`,
            provider: 'local',
            originalName: 'restricted-a.txt',
            objectKey: 'objects/restricted-a.txt',
            size: 19,
            mimeType: 'text/plain',
            extension: 'txt',
            accessStrategy: 'proxy',
            visibility: 'restricted',
            gcState: 'live',
            tenantId: tenantA,
          },
          {
            id: randomUUID(),
            storageConfigId,
            storageName: `${label}-storage`,
            provider: 'local',
            originalName: 'restricted-b.txt',
            objectKey: 'objects/restricted-b.txt',
            size: 19,
            mimeType: 'text/plain',
            extension: 'txt',
            accessStrategy: 'proxy',
            visibility: 'restricted',
            gcState: 'live',
            tenantId: tenantB,
          },
        ])
        .returning({ id: schema.managedFiles.id });
      publicFileA = inserted[0].id;
      restrictedFileA = inserted[1].id;
      restrictedFileB = inserted[2].id;
      const [job] = await db
        .insert(schema.exportJobs)
        .values({
          entity: 'system.api-access-logs',
          moduleName: 'api-access-log',
          format: 'xlsx',
          status: 'success',
          executionMode: 'async',
          fileId: restrictedFileA,
          filename: 'export-a.xlsx',
          expiresAt: new Date(Date.now() + 3_600_000),
          tenantId: tenantA,
          createdBy: userA,
          updatedBy: userA,
        })
        .returning({ id: schema.exportJobs.id });
      exportJobA = job.id;
      const [announcement] = await db
        .insert(schema.announcements)
        .values({ title: label, content: label, tenantId: tenantA, createdBy: userA, updatedBy: userA })
        .returning({ id: schema.announcements.id });
      announcementA = announcement.id;
      const [businessFile] = await db
        .insert(schema.businessFiles)
        .values({
          businessType: 'announcement',
          businessId: announcementA,
          fileId: restrictedFileA,
          name: 'restricted-a.txt',
          sortOrder: 0,
          tenantId: tenantA,
        })
        .returning({ id: schema.businessFiles.id });
      businessFileA = businessFile.id;
    });
    tokenA = await signToken({ userId: userA, username: `${label}-a`, tenantId: tenantA, roles: [] }, 600);
    tokenB = await signToken({ userId: userB, username: `${label}-b`, tenantId: tenantB, roles: [] }, 600);
  }, 60_000);

  afterAll(async () => {
    if (connection) {
      try {
        if (database && schema) {
          const { db } = database;
          const ids = [publicFileA, restrictedFileA, restrictedFileB].filter(Boolean);
          await withSystemDbScope('test:file-link:cleanup', async () => {
            if (ids.length) {
              await db.delete(schema.managedFileAccessLogs).where(inArray(schema.managedFileAccessLogs.fileId, ids));
            }
            if (exportJobA) await db.delete(schema.exportJobs).where(eq(schema.exportJobs.id, exportJobA));
            if (businessFileA) {
              await db.delete(schema.businessFiles).where(eq(schema.businessFiles.id, businessFileA));
            }
            if (announcementA) {
              await db.delete(schema.announcements).where(eq(schema.announcements.id, announcementA));
            }
            if (ids.length) await db.delete(schema.managedFiles).where(inArray(schema.managedFiles.id, ids));
            if (storageConfigId) {
              await db.delete(schema.fileStorageConfigs).where(eq(schema.fileStorageConfigs.id, storageConfigId));
            }
            if (userA || userB) {
              await db.delete(schema.users).where(inArray(schema.users.id, [userA, userB].filter(Boolean)));
            }
            if (roleA || roleB) {
              await db.delete(schema.roles).where(inArray(schema.roles.id, [roleA, roleB].filter(Boolean)));
            }
            if (tenantA || tenantB) {
              await db.delete(schema.tenants).where(inArray(schema.tenants.id, [tenantA, tenantB].filter(Boolean)));
            }
          });
          await database.closeDb();
        }
      } finally {
        if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
        vi.unstubAllEnvs();
      }
    }
  });

  it('签发文件访问链接必须绑定当前租户，通用 content 链路不泄露受控文件', async () => {
    if (!connection) return;
    const accessUrl = (fileId: string) =>
      app.request(`${fileContract.basePath}/${fileId}/access-url?purpose=preview`, {
        headers: { Authorization: `Bearer ${tokenA}` },
      });
    // 脱离登录上下文时不能匿名签发访问链接
    const anonymous = await app.request(`${fileContract.basePath}/${publicFileA}/access-url?purpose=preview`);
    expect(anonymous.status).toBe(401);
    // 租户 B 无法为租户 A 的文件签发链接
    const foreign = await app.request(`${fileContract.basePath}/${publicFileA}/access-url?purpose=preview`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(foreign.status).toBe(404);
    // 本租户可以签发公共文件代理链接
    const own = await accessUrl(publicFileA);
    expect(own.status).toBe(200);
    const ownBody = (await own.json()) as { data: { url: string; strategy: string } };
    expect(ownBody.data).toMatchObject({
      url: `${fileContract.basePath}/${publicFileA}/content`,
      strategy: 'proxy',
    });
    // 受控文件不能通过通用 access-url / content 链路读取（即使本租户）
    expect((await accessUrl(restrictedFileA)).status).toBe(404);
    expect((await app.request(`${fileContract.basePath}/${restrictedFileA}/content`)).status).toBe(404);
    // 公共文件的能力链接可在脱离登录态时按 UUID 读取（契约定义的 public 可见性）
    const publicContent = await app.request(ownBody.data.url);
    expect(publicContent.status).toBe(200);
    expect(await publicContent.text()).toBe('public-tenant-a');
  });

  it('受控文件审计预览链接在匿名或跨租户时拒绝，同租户授权后可读取', async () => {
    if (!connection) return;
    const url = `${fileAuditContract.basePath}/files/${restrictedFileA}/content?download=true`;
    expect((await app.request(url)).status).toBe(401);
    const foreign = await app.request(url, { headers: { Authorization: `Bearer ${tokenB}` } });
    expect(foreign.status).toBe(404);
    const own = await app.request(url, { headers: { Authorization: `Bearer ${tokenA}` } });
    expect(own.status).toBe(200);
    expect(await own.text()).toBe('restricted-tenant-a');
    // 租户 A 也读不到租户 B 的受控文件
    const foreignFile = await app.request(`${fileAuditContract.basePath}/files/${restrictedFileB}/content`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(foreignFile.status).toBe(404);
  });

  it('业务附件预览/下载链接校验业务归属租户', async () => {
    if (!connection) return;
    const url = `${businessFileContract.basePath}/managed/${restrictedFileA}/content`;
    expect((await app.request(url)).status).toBe(401);
    const foreign = await app.request(url, { headers: { Authorization: `Bearer ${tokenB}` } });
    expect(foreign.status).toBe(404);
    const own = await app.request(url, { headers: { Authorization: `Bearer ${tokenA}` } });
    expect(own.status).toBe(200);
    expect(await own.text()).toBe('restricted-tenant-a');
  });

  it('导出下载链接脱离登录态或跨租户时不可下载', async () => {
    if (!connection) return;
    const detailUrl = `${exportJobContract.basePath}/${exportJobA}`;
    expect((await app.request(detailUrl)).status).toBe(401);
    expect((await app.request(detailUrl, { headers: { Authorization: `Bearer ${tokenB}` } })).status).toBe(404);
    expect((await app.request(detailUrl, { headers: { Authorization: `Bearer ${tokenA}` } })).status).toBe(200);
    const url = `${exportJobContract.basePath}/${exportJobA}/download`;
    expect((await app.request(url)).status).toBe(401);
    const foreign = await app.request(url, { headers: { Authorization: `Bearer ${tokenB}` } });
    expect(foreign.status).toBe(404);
  });
});
