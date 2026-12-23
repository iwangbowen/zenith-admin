import { HTTPException } from 'hono/http-exception';
import { dbAdminBrowseCriteriaSchema, dbAdminTableParam } from '@zenith/shared/ops';
import type { JwtPayload } from '../../../middleware/auth';
import { defineExport } from '../../../lib/export-center/registry';
import { getUserPermissions, isSuperAdmin } from '../../../lib/permissions';
import { compileTableBrowse, countTableBrowseRows, withTableBrowseSnapshot } from '../table-crud';

const querySchema = dbAdminTableParam.extend({ criteria: dbAdminBrowseCriteriaSchema });

async function authorize(query: Record<string, unknown>, user: JwtPayload) {
  const parsed = querySchema.parse(query);
  if (!isSuperAdmin(user)) {
    const permissions = await getUserPermissions(user.userId);
    if (
      !permissions.includes('system:db-admin:view') ||
      (parsed.criteria.where?.trim() && !permissions.includes('system:db-admin:query'))
    ) {
      throw new HTTPException(403, { message: '当前账号无权读取该表查询范围' });
    }
  }
  return parsed;
}

export const dbAdminTableExport = defineExport<Record<string, unknown>, Record<string, unknown>>({
  entity: 'ops.db-admin-table',
  moduleName: '数据库管理',
  filenamePrefix: '数据库表数据',
  sourcePath: '/system/db-admin',
  // 后台导出仅提供 Excel 安全工作簿；可回导 CSV 由表工作台直接流式导出，避免导出中心共享 CSV writer 无法区分 NULL / 空串。
  formats: ['xlsx'],
  permissions: { export: 'system:db-admin:export' },
  execution: { mode: 'async' },
  columns: [],
  prepareQuery: authorize,
  authorizeDownload: async (query, user) => {
    await authorize(query, user);
  },
  resolveColumns: async (query, user) => {
    const { schema, name, criteria } = await authorize(query, user);
    const plan = await compileTableBrowse(schema, name, criteria);
    return plan.columns.map((column) => ({ key: column.name, header: column.name }));
  },
  countRows: async (query, user) => {
    const { schema, name, criteria } = await authorize(query, user);
    return (await countTableBrowseRows(schema, name, criteria)).total;
  },
  withSnapshot: async (context, consume) => {
    const { schema, name, criteria } = await authorize(context.query, context.currentUser);
    return withTableBrowseSnapshot(schema, name, criteria, consume);
  },
  streamRows: () => [],
});
