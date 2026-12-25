# 数据库操作规范

本页汇总 Zenith Admin 后端数据库查询与写入规范，覆盖计数、分页、关联查询、条件构造、批量写入、租户过滤与审计字段。

## 计数查询

单表计数使用 `db.$count(table, where)`：

```ts
const total = await db.$count(users, and(eq(users.status, 'enabled'), tenantScope(users)));
```

需要跨表过滤、分组或 distinct 聚合时可使用 `db.select({ cnt: count() }).from(...).join(...).groupBy(...)`。

## `updatedAt` 自动更新

schema 中的 `updatedAt` 统一声明 `.$onUpdate(() => new Date())`。普通 update 不手动传 `updatedAt`：

```ts
await db.update(users).set({ name: 'Alice' }).where(eq(users.id, id));
```

`onConflictDoUpdate({ set })` 不会触发 `$onUpdate`，upsert 的 `set` 中需要显式写更新时间。

## 分页列表的 count + list 并行查询

分页列表的 `total` 与 `list` 是独立查询，应使用 `Promise.all` 并行：

```ts
const [total, rows] = await Promise.all([
  db.$count(xxxs, where),
  withPagination(
    db.select().from(xxxs).where(where).orderBy(xxxs.id).$dynamic(),
    page,
    pageSize,
  ),
]);
```

仪表盘等独立统计同样可以并行读取。要求本次计数与结果共享同一时点时，使用 `db/index.ts` 的 `readSnapshot()`，在只读的 REPEATABLE READ 事务内读取。分页排序需有唯一且稳定的末级排序键。

## SQL 调试日志（Drizzle Logger）

`packages/server/src/db/index.ts` 集成 `DrizzleLogger`。设置：

```dotenv
LOG_SQL=true
LOG_LEVEL=debug
```

`LOG_SQL` 控制是否安装逐条查询日志器。SQL 和参数以 `debug` 写入日志，日志级别用 `debug` 或 `trace`。聚合查询性能使用 SQL 监控。 [SQL 监控](../ops/sql-monitor.md)

## 分页：`withPagination`（SQL-builder）与 `pageOffset`（RQB）

| 查询风格 | 分页方式 | 来源 |
| --- | --- | --- |
| SQL-builder：`db.select().from()` | `withPagination(query.$dynamic(), page, pageSize)` | `lib/where-helpers` |
| RQB：`db.query.xxx.findMany()` | `offset: pageOffset(page, pageSize)` | `lib/pagination` |

```ts
withPagination(
  db.select().from(xxxs).where(where).orderBy(xxxs.id).$dynamic(),
  page,
  pageSize,
);

db.query.xxxs.findMany({
  where,
  orderBy: xxxs.id,
  limit: pageSize,
  offset: pageOffset(page, pageSize),
});
```

不要手写 `(page - 1) * pageSize`。

## 关联查询优先使用 RQB

`db` 实例传入了完整 `schema`，关联统一声明在 `packages/server/src/db/schema/relations.ts`（单一 barrel，定义按来源文件拆在 `relations/` 子目录）。有关联数据时优先使用 RQB：

```ts
const row = await db.query.workflowDefinitions.findFirst({
  where: eq(workflowDefinitions.id, id),
  with: {
    createdByUser: { columns: { nickname: true } },
  },
});
```

若缺少关联，在 `relations/` 下对应来源文件中补充 `xxxRelations`，不要因为缺关联而退回手写 JOIN。

## 大列表的列投影

含 TOAST 大列（富文本 `text`、`tsvector`、可能很大的 `jsonb`）的表，返回多行的读路径不取全行：`db.select().from(table)` 与不带 `columns` 的 `findMany()` 会让 PostgreSQL 为每一行解压、传输大列，应用层再为这些永远用不到的字节付 JSON 解析与正则扫描的成本。

- 在表旁定义投影列集并导出对应行类型，函数签名收窄到该类型，任何想在列表里读大列的代码在编译期失败：

  ```ts
  const { body: _body, searchVector: _searchVector, ...listColumns } = getTableColumns(cmsContents);
  export const cmsContentListColumns = listColumns;
  export type CmsContentListRow = { [K in keyof typeof cmsContentListColumns]: CmsContentRow[K] };

  db.select(cmsContentListColumns).from(cmsContents).where(where);
  db.query.cmsContentFavorites.findMany({ with: { content: { columns: { body: false, searchVector: false } } } });
  ```

- 列表需要「由大列派生的小字段」时在写入侧物化，读取时不得从大列临时计算。能用 SQL 表达式描述的用 **PostgreSQL 生成列**（`text().generatedAlwaysAs(sql\`...\`)`），它覆盖全部写入路径（含种子、导入、分发、裸 SQL），PG 只在被引用列变更时重算；表达式无法描述的（分词、跨表）在写入 service 派生并落列。
- 生成列不能被写入：drizzle 的 `insert().values()` 自动跳过它，但 `update().set()` 不会——`set({ ...整行 })` 会被 PG 拒绝，展开整行写回时先剔除生成列。
- 参考实现：`services/cms/cms-content-columns.ts`（`cmsContentListColumns` / `cmsContentLinkColumns` / `listSummaryOf`）与 `cms_contents.excerpt` 生成列；效果见 [渲染与静态化 → 聚合读取的列投影与导语](../cms/static-and-render.md#聚合读取的列投影与导语)。

常用 `with` 字段：

| 表 | 常用 `with` 字段 |
| --- | --- |
| `users` | `department`、`tenant`、`userRoles`、`userPositions`、`userGroupMembers` |
| `roles` | `tenant`、`userRoles`、`roleMenus`、`deptScopes` |
| `managedFiles` | `storageConfig`、`tenant`、`createdByUser` |
| `exportJobs` | `createdByUser` |
| `asyncTasks` | `createdByUser` |
| `workflowInstances` | `definition`、`initiator`、`tenant`、`tasks` |
| `members` | `level`、`tenant`、`pointAccount`、`wallet`、`memberCoupons`、`checkins` |
| `paymentOrders` | `intent`、`channelAccount`、`channelConfig`、`user`、`refunds` |
| `wikiDocs` | `space`、`parent`、`creator`、`updater` |

保留手写 JOIN 的场景：聚合计数需要跨表过滤、WHERE 依赖关联表列、查询系统 catalog / pg_stat_*、Drizzle RQB 无法表达的 SQL。

## 条件算子一律用 drizzle-orm 原生函数

比较、判空、范围筛选使用 `eq` / `ne` / `gt` / `gte` / `lt` / `lte` / `isNull` / `isNotNull` / `inArray` / `notInArray` / `and` / `or` / `like` / `ilike` 等函数。

```ts
where(and(eq(tenants.code, data.code), ne(tenants.id, id)));
where(and(eq(users.username, 'admin'), isNull(users.tenantId)));
```

裸 `sql` 用于 Drizzle 算子难以表达的数据库操作，如系统 catalog、表达式索引和 `excluded.xxx`。时间分桶使用 `lib/datetime-sql.ts`。 [时间与时区](./database.md#时间与时区)

## 条件构造 helper

用户输入参与 WHERE 时优先使用 `packages/server/src/lib/where-helpers.ts`：

| 场景 | 工具 |
| --- | --- |
| 用户输入参与 LIKE / ILIKE（单列或跨列、包含或前缀） | `keywordCondition(keyword, [colA, colB], mode?, match?)` |
| 时间范围闭区间 | `dateRangeConditions(column, start, end)` |
| 合并可选条件（含租户 / 数据权限条件） | `buildWhere(cond1, flag ? cond2 : undefined, ...)`——静态条件直接写成实参，不先攒 `conditions` 数组 |
| SQL-builder 分页 | `withPagination(qb.$dynamic(), page, pageSize)` |

```ts
const where = buildWhere(
  keywordCondition(q.keyword, [users.username, users.nickname], 'ilike'),
  q.status ? eq(users.status, q.status) : undefined,
  ...dateRangeConditions(users.createdAt, q.startTime, q.endTime),
  tenantScope(users),
);
```

`keywordCondition()` 会 trim、处理空串并转义 `%`、`_`、`\`；列参数接受裸列或 SQL 表达式。
时间范围使用闭区间；纯日期起点按 `00:00:00`，终点按 `23:59:59.999`。

## 租户过滤

多租户表查询使用 `tenantCondition(table, user)` 或零参 `tenantScope(table)`；创建记录使用 `getCreateTenantId(user)` 或零参 `currentCreateTenantId()`。

```ts
import { tenantScope, currentCreateTenantId } from '../../lib/tenant';

const where = buildWhere(tenantScope(orders), keywordCondition(q.keyword, [orders.no], 'ilike'));
await db.insert(orders).values({ ...data, tenantId: currentCreateTenantId() });
```

租户模式关闭时过滤条件返回 `undefined`；平台超管未切换视角时不过滤；超管切换视角或普通租户用户按生效租户过滤。

按关联资源归属匹配时，用 `exactTenantCondition(column, tenantId)` 约束到订单、任务或事件持久化的租户，平台归属取 `IS NULL`。允许继承平台配置的场景使用 `inheritedTenantCondition()`。 [请求上下文](./request-context.md#多租户工具-无需-db)

应用层条件之外，数据库会话级 RLS 提供强制兜底：业务运行时连接使用 `DATABASE_URL` 的 `zenith_app`（`NOBYPASSRLS`、非表 owner）；HTTP 请求由中间件按 `user` / `member` / `openPrincipal` / `iotDevice` 自动设置会话 scope，SSR、任务中心、Outbox、调度器、指标采样、seed 等无请求入口必须显式调用 `withSystemDbScope()` / `withDbScope()`（`db/scope.ts`），否则抛 `MissingDbScopeError`。契约声明 `platformOnly` 的平台治理路由由 `platformAdminOnly()` 固定进入 `platform` scope。平台级全局表没有 `tenant_id` 与 RLS，但管理接口必须声明 `platformOnly: 'multi-tenant'`；账户级通知偏好只允许当前登录用户读写自己的 `recipientType + recipientId`。完整规则见 [多租户指南](./multi-tenant.md#postgresql-rls-强制隔离)。

## 批量 upsert 与 `excluded` 引用

不要在循环里逐条 upsert。使用 `.values([...])` 与 `onConflictDoUpdate`：

```ts
await db.insert(dailyMetrics).values(rows).onConflictDoUpdate({
  target: [dailyMetrics.metricId, dailyMetrics.day],
  set: {
    value: sql`excluded.value`,
    updatedAt: new Date(),
  },
});
```

要点：

- `excluded.xxx` 使用实际的数据库列名。需从 schema 反射列名时使用 `dbColumnName(column)`。
- `db/index.ts` 的 Proxy 会为带审计列的 upsert 注入 `updatedBy`。
- `updatedAt` 仍需手动写入，因为 `$onUpdate` 不覆盖 `onConflictDoUpdate`。

## 带 NULL 列的复合唯一约束幂等陷阱

PostgreSQL 的常规唯一约束将可空列的各个 `NULL` 视为不同值。复合业务键允许空值时，由 schema 明确表达冲突语义。

- `unique(...).on(...).nullsNotDistinct()` 将空值纳入唯一性判断，例如权限策略按 `permissionCode` 和 `tenantId` 去重。
- 部分唯一索引可以分别约束平台和租户作用域，例如任务中心的 `async_tasks_dedupe_tenant_uq` 与 `async_tasks_dedupe_platform_uq`。

业务查询按完整键和租户归属匹配。并发提交依靠数据库约束或事务锁串行化，同一幂等键对应的业务结果应可复用。 [数据库事务](./database-transactions.md)

## 审计字段写入

带 `auditColumns()` 的表由 `db/index.ts` 自动注入 `createdBy` / `updatedBy`。业务代码不要手动赋值。非 HTTP 场景需要指定操作者时，用 `runAsUser(userId, fn)` 包裹写入。
