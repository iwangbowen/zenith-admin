import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../db', () => ({ db: {} }));
vi.mock('../../db/schema', () => ({ retentionPolicies: {} }));
vi.mock('../../lib/retention', () => ({
  findPolicy: vi.fn(),
  listRetentionPolicies: vi.fn(),
  previewPolicy: vi.fn(),
  runPolicy: vi.fn(),
}));
vi.mock('./db-admin.service', () => ({
  getTableRows: vi.fn(),
  getTableStructure: vi.fn(),
}));

const { findPolicy } = await import('../../lib/retention');
const { getTableRows, getTableStructure } = await import('./db-admin.service');
const { listPolicyRows } = await import('./retention.service');

const policy = {
  key: 'operation_logs',
  title: '操作日志',
  module: '系统管理',
  tableName: 'operation_logs',
  timeColumn: 'created_at',
  defaultDays: 180,
  description: '',
};

const query = { page: 1, pageSize: 20 };

describe('listPolicyRows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('从策略键解析物理表，并默认按时间列倒序', async () => {
    vi.mocked(findPolicy).mockReturnValue(policy);
    vi.mocked(getTableStructure).mockResolvedValue({ columns: [], indexes: [], foreignKeys: [], primaryKey: [] });
    vi.mocked(getTableRows).mockResolvedValue({ list: [], rowVersions: [], total: 0, page: 1, pageSize: 20 });

    const result = await listPolicyRows('operation_logs', query);

    expect(getTableRows).toHaveBeenCalledWith(
      'public',
      'operation_logs',
      expect.objectContaining({
        page: 1,
        pageSize: 20,
        orderBy: 'created_at',
        orderDir: 'desc',
      }),
    );
    expect(result).toMatchObject({ key: 'operation_logs', tableName: 'operation_logs', timeColumn: 'created_at' });
  });

  it('未知策略键在读取表数据前直接拒绝', async () => {
    vi.mocked(findPolicy).mockReturnValue(undefined);

    await expect(listPolicyRows('missing', query)).rejects.toThrow('保留策略不存在');
    expect(getTableRows).not.toHaveBeenCalled();
    expect(getTableStructure).not.toHaveBeenCalled();
  });
});
