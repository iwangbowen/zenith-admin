import type { DbAdminColumn, DbAdminForeignKey, DbAdminIndex, DbAdminRow, DbAdminTableKind } from '@zenith/shared/ops';
import { mockDateTime } from '@/mocks/utils/date';

export interface MockTableDef {
  schema: string;
  name: string;
  kind: DbAdminTableKind;
  comment: string | null;
  columns: DbAdminColumn[];
  indexes: DbAdminIndex[];
  foreignKeys: DbAdminForeignKey[];
  rows: DbAdminRow[];
}

function col(
  name: string,
  dataType: string,
  opts: Partial<Omit<DbAdminColumn, 'name' | 'dataType'>> = {},
): DbAdminColumn {
  return {
    name,
    dataType,
    isNullable: opts.isNullable ?? false,
    defaultValue: opts.defaultValue ?? null,
    identity: opts.identity ?? null,
    generated: opts.generated ?? false,
    isPrimaryKey: opts.isPrimaryKey ?? false,
    comment: opts.comment ?? null,
    maxLength: opts.maxLength ?? null,
    enumValues: opts.enumValues ?? null,
  };
}

// ─── 行版本（Demo 用版本计数模拟 tableoid:ctid:xmin） ────────────────────────────
const rowVersionByRow = new WeakMap<DbAdminRow, string>();
let rowVersionSeq = 0;

function nextRowVersion(): string {
  rowVersionSeq += 1;
  return `mock:${rowVersionSeq}`;
}

export function ensureRowVersion(row: DbAdminRow): string {
  let version = rowVersionByRow.get(row);
  if (!version) {
    version = nextRowVersion();
    rowVersionByRow.set(row, version);
  }
  return version;
}

export function bumpRowVersion(row: DbAdminRow): string {
  const version = nextRowVersion();
  rowVersionByRow.set(row, version);
  return version;
}

// ─── 模拟数据 ───────────────────────────────────────────────────────────────────
const usersRows: DbAdminRow[] = Array.from({ length: 42 }, (_, i) => ({
  id: i + 1,
  username: i === 0 ? 'admin' : `user${i + 1}`,
  nickname: i === 0 ? '超级管理员' : `用户${i + 1}`,
  email: i === 0 ? 'admin@zenith.dev' : `user${i + 1}@example.com`,
  status: i % 7 === 0 ? 'disabled' : 'enabled',
  department_id: (i % 5) + 1,
  created_at: mockDateTime(),
}));

const rolesRows: DbAdminRow[] = [
  {
    id: 1,
    name: '超级管理员',
    code: 'super_admin',
    sort: 1,
    status: 'enabled',
    remark: '拥有全部权限',
    created_at: mockDateTime(),
  },
  {
    id: 2,
    name: '系统管理员',
    code: 'admin',
    sort: 2,
    status: 'enabled',
    remark: '系统管理',
    created_at: mockDateTime(),
  },
  { id: 3, name: '普通用户', code: 'user', sort: 3, status: 'enabled', remark: null, created_at: mockDateTime() },
  { id: 4, name: '访客', code: 'guest', sort: 4, status: 'disabled', remark: '只读访客', created_at: mockDateTime() },
];

const menusRows: DbAdminRow[] = Array.from({ length: 18 }, (_, i) => ({
  id: i + 1,
  parent_id: i < 4 ? 0 : (i % 4) + 1,
  title: `菜单${i + 1}`,
  name: `Menu${i + 1}`,
  path: `/module-${i + 1}`,
  type: i < 4 ? 'directory' : 'menu',
  permission: i % 3 === 0 ? `system:module${i + 1}:view` : null,
  sort: i + 1,
  status: 'enabled',
  created_at: mockDateTime(),
}));

const operationLogsRows: DbAdminRow[] = Array.from({ length: 120 }, (_, i) => ({
  id: i + 1,
  username: i % 2 === 0 ? 'admin' : `user${(i % 10) + 1}`,
  module: ['用户管理', '角色管理', '菜单管理', '数据库管理'][i % 4],
  description: ['新增数据', '更新数据', '删除数据', '执行 SQL 查询'][i % 4],
  method: ['POST', 'PATCH', 'DELETE', 'POST'][i % 4],
  duration_ms: 10 + (i % 50) * 3,
  ip: `192.168.1.${(i % 250) + 1}`,
  created_at: mockDateTime(),
}));

const departmentsRows: DbAdminRow[] = [
  { id: 1, parent_id: 0, name: '总公司', sort: 1, status: 'enabled', created_at: mockDateTime() },
  { id: 2, parent_id: 1, name: '研发部', sort: 1, status: 'enabled', created_at: mockDateTime() },
  { id: 3, parent_id: 1, name: '市场部', sort: 2, status: 'enabled', created_at: mockDateTime() },
  { id: 4, parent_id: 1, name: '财务部', sort: 3, status: 'enabled', created_at: mockDateTime() },
  { id: 5, parent_id: 2, name: '前端组', sort: 1, status: 'enabled', created_at: mockDateTime() },
];

export const tables: MockTableDef[] = [
  {
    schema: 'public',
    name: 'users',
    kind: 'table',
    comment: '系统用户表',
    columns: [
      col('id', 'integer', { isPrimaryKey: true, identity: 'always', comment: '主键' }),
      col('username', 'character varying', { maxLength: 64, comment: '用户名' }),
      col('nickname', 'character varying', { maxLength: 64, isNullable: true, comment: '昵称' }),
      col('email', 'character varying', { maxLength: 128, isNullable: true, comment: '邮箱' }),
      col('status', 'user_status', {
        defaultValue: "'enabled'::user_status",
        comment: '状态（枚举）',
        enumValues: ['enabled', 'disabled'],
      }),
      col('department_id', 'integer', { isNullable: true, comment: '部门ID' }),
      col('created_at', 'timestamp with time zone', { defaultValue: 'now()', comment: '创建时间' }),
    ],
    indexes: [
      {
        name: 'users_pkey',
        columns: ['id'],
        isUnique: true,
        isPrimary: true,
        definition: 'CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)',
      },
      {
        name: 'users_username_key',
        columns: ['username'],
        isUnique: true,
        isPrimary: false,
        definition: 'CREATE UNIQUE INDEX users_username_key ON public.users USING btree (username)',
      },
    ],
    foreignKeys: [
      {
        name: 'users_department_id_fkey',
        columns: ['department_id'],
        referencedSchema: 'public',
        referencedTable: 'departments',
        referencedColumns: ['id'],
        onUpdate: 'NO ACTION',
        onDelete: 'SET NULL',
      },
    ],
    rows: usersRows,
  },
  {
    schema: 'public',
    name: 'roles',
    kind: 'table',
    comment: '角色表',
    columns: [
      col('id', 'integer', { isPrimaryKey: true, identity: 'always' }),
      col('name', 'character varying', { maxLength: 64, comment: '角色名称' }),
      col('code', 'character varying', { maxLength: 64, comment: '角色编码' }),
      col('sort', 'integer', { defaultValue: '0' }),
      col('status', 'character varying', { maxLength: 16, defaultValue: "'enabled'::character varying" }),
      col('remark', 'text', { isNullable: true, comment: '备注' }),
      col('created_at', 'timestamp with time zone', { defaultValue: 'now()' }),
    ],
    indexes: [
      {
        name: 'roles_pkey',
        columns: ['id'],
        isUnique: true,
        isPrimary: true,
        definition: 'CREATE UNIQUE INDEX roles_pkey ON public.roles USING btree (id)',
      },
    ],
    foreignKeys: [],
    rows: rolesRows,
  },
  {
    schema: 'public',
    name: 'menus',
    kind: 'table',
    comment: '菜单/权限表',
    columns: [
      col('id', 'integer', { isPrimaryKey: true, identity: 'always' }),
      col('parent_id', 'integer', { defaultValue: '0', comment: '父级ID' }),
      col('title', 'character varying', { maxLength: 64 }),
      col('name', 'character varying', { maxLength: 64, isNullable: true }),
      col('path', 'character varying', { maxLength: 200, isNullable: true }),
      col('type', 'character varying', { maxLength: 16 }),
      col('permission', 'character varying', { maxLength: 128, isNullable: true }),
      col('sort', 'integer', { defaultValue: '0' }),
      col('status', 'character varying', { maxLength: 16, defaultValue: "'enabled'::character varying" }),
      col('created_at', 'timestamp with time zone', { defaultValue: 'now()' }),
    ],
    indexes: [
      {
        name: 'menus_pkey',
        columns: ['id'],
        isUnique: true,
        isPrimary: true,
        definition: 'CREATE UNIQUE INDEX menus_pkey ON public.menus USING btree (id)',
      },
    ],
    foreignKeys: [],
    rows: menusRows,
  },
  {
    schema: 'public',
    name: 'departments',
    kind: 'table',
    comment: '部门表',
    columns: [
      col('id', 'integer', { isPrimaryKey: true, identity: 'always' }),
      col('parent_id', 'integer', { defaultValue: '0' }),
      col('name', 'character varying', { maxLength: 64 }),
      col('sort', 'integer', { defaultValue: '0' }),
      col('status', 'character varying', { maxLength: 16, defaultValue: "'enabled'::character varying" }),
      col('created_at', 'timestamp with time zone', { defaultValue: 'now()' }),
    ],
    indexes: [
      {
        name: 'departments_pkey',
        columns: ['id'],
        isUnique: true,
        isPrimary: true,
        definition: 'CREATE UNIQUE INDEX departments_pkey ON public.departments USING btree (id)',
      },
    ],
    foreignKeys: [],
    rows: departmentsRows,
  },
  {
    schema: 'public',
    name: 'operation_logs',
    kind: 'table',
    comment: '操作日志表',
    columns: [
      col('id', 'integer', { isPrimaryKey: true, identity: 'always' }),
      col('username', 'character varying', { maxLength: 64, isNullable: true }),
      col('module', 'character varying', { maxLength: 64, isNullable: true }),
      col('description', 'text', { isNullable: true }),
      col('method', 'character varying', { maxLength: 10, isNullable: true }),
      col('duration_ms', 'integer', { defaultValue: '0' }),
      col('ip', 'character varying', { maxLength: 64, isNullable: true }),
      col('created_at', 'timestamp with time zone', { defaultValue: 'now()' }),
    ],
    indexes: [
      {
        name: 'operation_logs_pkey',
        columns: ['id'],
        isUnique: true,
        isPrimary: true,
        definition: 'CREATE UNIQUE INDEX operation_logs_pkey ON public.operation_logs USING btree (id)',
      },
    ],
    foreignKeys: [],
    rows: operationLogsRows,
  },
  {
    schema: 'public',
    name: 'v_active_users',
    kind: 'view',
    comment: '启用状态用户视图',
    columns: [
      col('id', 'integer', { isNullable: true }),
      col('username', 'character varying', { maxLength: 64, isNullable: true }),
      col('email', 'character varying', { maxLength: 128, isNullable: true }),
    ],
    indexes: [],
    foreignKeys: [],
    rows: usersRows
      .filter((r) => r.status === 'enabled')
      .map((r) => ({ id: r.id, username: r.username, email: r.email })),
  },
];

for (const table of tables) {
  if (table.kind !== 'table') continue;
  for (const row of table.rows) ensureRowVersion(row);
}

export function findTable(schema: string, name: string): MockTableDef | undefined {
  return tables.find((t) => t.schema === schema && t.name === name);
}

export function tableSize(t: MockTableDef): number {
  return 16384 + t.rows.length * 128 + t.columns.length * 96;
}

export function prettySize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// ─── 表写入：保护边界、列校验、精确原值与 SQL 预览 ──────────────────────────────
