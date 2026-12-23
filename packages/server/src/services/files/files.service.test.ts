/**
 * 托管文件读取可见性边界的单测：通用 `content` 接口是**无鉴权**公开接口（契约里 `public: true`），
 * 因此 `restricted` 文件在这里必须按「不存在」处理，既不返回内容也不泄露其存在性。
 *
 * 这条边界是敏感产物的唯一防线：数据库备份这类整库数据注册为 restricted 后，
 * 只有带权限的归属模块路由（如 db-admin 的备份下载）能读到它。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HTTPException } from 'hono/http-exception';
import { PgDialect, QueryBuilder } from 'drizzle-orm/pg-core';
import { fileListQuery } from '@zenith/shared/platform';

const mocks = vi.hoisted(() => ({ select: vi.fn(), count: vi.fn(), head: vi.fn(), hash: vi.fn(), settings: vi.fn() }));

vi.mock('../../db', () => ({ db: { select: mocks.select, $count: mocks.count } }));
vi.mock('../../lib/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/context')>()),
  currentUser: () => ({ userId: 1, tenantId: null }),
}));
vi.mock('../../lib/settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/settings')>()),
  getSettings: mocks.settings,
}));
vi.mock('../../lib/file-storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/file-storage')>()),
  headStoredObject: mocks.head,
  sha256OfStorageObject: mocks.hash,
}));

import { fileStorageConfigs, managedFiles } from '../../db/schema';
import { findReusableFileByHash, getStoredFileForRead, listManagedFiles } from './files.service';

// oxlint-disable-next-line typescript/no-explicit-any
type Chain = Record<string, any>;

const STORAGE = { id: 1, name: '本地磁盘', provider: 'local', basePath: 'storage/uploads' };
const fileRow = (visibility: string) => ({
  id: 'file-1',
  storageConfigId: 1,
  objectKey: 'uploads/x.bin',
  size: 10,
  visibility,
});

/** 按 `.from(表)` 决定返回哪些行的查询替身（两次查询同源：managed_files → file_storage_configs） */
function stubSelect(files: unknown[], storages: unknown[]) {
  mocks.select.mockImplementation(() => {
    let table: unknown;
    const chain: Chain = {};
    for (const m of ['from', 'where', 'orderBy', 'limit']) {
      chain[m] = vi.fn((arg: unknown) => {
        if (m === 'from') table = arg;
        return chain;
      });
    }
    chain.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(table === fileStorageConfigs ? storages : files).then(resolve, reject);
    return chain;
  });
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('文件分页排序', () => {
  it.each([
    [{}, 'created_at', 'desc'],
    [{ sortBy: 'size', sortOrder: 'asc' }, 'size', 'asc'],
    [{ sortBy: 'size', sortOrder: 'desc' }, 'size', 'desc'],
    [{ sortBy: 'createdAt', sortOrder: 'asc' }, 'created_at', 'asc'],
  ])('applies %j to the filtered query before pagination', async (sort, column, direction) => {
    const qb = new QueryBuilder(new PgDialect({ casing: 'snake_case' }));
    const selection = qb.select().from(managedFiles);
    const emptyRows = Promise.resolve([]);
    Object.assign(selection, { then: emptyRows.then.bind(emptyRows) });
    mocks.select.mockReturnValueOnce({ from: () => selection }).mockReturnValueOnce({ from: () => emptyRows });
    mocks.count.mockResolvedValue(23);

    const query = fileListQuery.parse({ ...sort, page: 2, pageSize: 10, provider: 'local' });
    await expect(listManagedFiles(query)).resolves.toMatchObject({ total: 23, page: 2, pageSize: 10 });

    const { sql, params } = selection.toSQL();
    expect(sql).toContain(`order by "managed_files"."${column}" ${direction}, "managed_files"."id" desc limit`);
    expect(params).toEqual(expect.arrayContaining(['public', 'local']));
    expect(params.slice(-2)).toEqual([10, 10]);
  });

  it.each([{ sortBy: 'originalName' }, { sortOrder: 'ascending' }])('rejects unsupported parameters %j', (sort) => {
    expect(fileListQuery.safeParse(sort).success).toBe(false);
  });
});

describe('文件重复检查', () => {
  const hash = 'a'.repeat(64);
  const input = { fileName: '同名文件.txt', fileSize: 10, contentHash: hash };

  it('系统默认保留时跳过存储查找', async () => {
    mocks.settings.mockResolvedValue({ uploadDuplicatePolicy: 'keep' });

    await expect(findReusableFileByHash(input)).resolves.toBeNull();

    expect(mocks.select).not.toHaveBeenCalled();
  });

  it('本批可保留重复文件，即使系统默认跳过', async () => {
    mocks.settings.mockResolvedValue({ uploadDuplicatePolicy: 'skip' });

    await expect(findReusableFileByHash({ ...input, duplicatePolicy: 'keep' })).resolves.toBeNull();

    expect(mocks.select).not.toHaveBeenCalled();
  });

  it('本批可跳过重复文件，匹配时验证底层对象并返回可关联的原记录', async () => {
    const old = { ...fileRow('public'), originalName: input.fileName, contentHash: null };
    const different = { ...old, objectKey: 'uploads/different.txt' };
    stubSelect([different, old], [STORAGE]);
    mocks.head.mockResolvedValue({ size: input.fileSize });
    mocks.hash.mockResolvedValueOnce('b'.repeat(64)).mockResolvedValueOnce(hash);

    const result = await findReusableFileByHash({ ...input, duplicatePolicy: 'skip' });

    expect(result).toMatchObject({ id: old.id, objectKey: old.objectKey, originalName: old.originalName });
    expect(mocks.hash).toHaveBeenNthCalledWith(1, STORAGE, different.objectKey);
    expect(mocks.hash).toHaveBeenNthCalledWith(2, STORAGE, old.objectKey);
  });
});

describe('getStoredFileForRead（通用 content 接口的可见性边界）', () => {
  it('restricted 文件：按不存在处理（404），且不继续读存储配置', async () => {
    stubSelect([fileRow('restricted')], [STORAGE]);

    const failure = getStoredFileForRead('file-1');

    await expect(failure).rejects.toBeInstanceOf(HTTPException);
    await expect(failure).rejects.toMatchObject({ status: 404 });
    expect(mocks.select).toHaveBeenCalledTimes(1);
  });

  it('public 文件：正常返回文件行与存储配置', async () => {
    stubSelect([fileRow('public')], [STORAGE]);

    const result = await getStoredFileForRead('file-1');

    expect(result.file).toMatchObject({ id: 'file-1', visibility: 'public' });
    expect(result.storageConfig.id).toBe(1);
  });

  it('文件不存在：404', async () => {
    stubSelect([], [STORAGE]);

    await expect(getStoredFileForRead('missing')).rejects.toMatchObject({ status: 404 });
  });
});
