# 多租户指南

多租户开关由环境变量 `MULTI_TENANT_MODE` 解析为 `config.multiTenantMode`，不是系统配置项。租户、套餐、权限过滤和数据隔离主要位于 `packages/server/src/lib/tenant.ts`、`packages/server/src/lib/context.ts`、`packages/server/src/lib/permissions.ts` 与 identity 服务。

## 租户模型

| 表 | 说明 |
| --- | --- |
| `tenants` | 租户主表：名称、编码、状态、到期时间、用户上限、套餐、联系人 |
| `tenant_packages` | 套餐主表：名称、状态、配额 JSON、备注 |
| `tenant_package_features` | 套餐功能集合：`package_id` + `feature_key` |
| `menus.feature_key` | 菜单归属功能。`null` 表示核心能力，不受套餐关闭 |

租户管理接口位于 `/api/tenants`，租户套餐接口位于 `/api/tenant-packages`。两组接口均只允许平台管理员访问。

## 平台管理员与租户视角

平台超管判定：`roles` 包含 `super_admin` 且 `tenantId === null`。

JWT 可携带 `viewingTenantId`。平台超管未指定租户视角时可以查看全局数据；指定 `viewingTenantId` 时按该租户执行租户过滤与创建归属。

## 数据隔离工具

常用工具函数：

| 函数 | 用途 |
| --- | --- |
| `isPlatformAdmin(user)` | 判定平台超管 |
| `getEffectiveTenantId(user)` | 返回生效租户：优先 `viewingTenantId`，否则 `tenantId` |
| `tenantCondition(table, user)` | 为带 `tenantId` 的表生成查询条件；平台超管全局视角返回 `undefined` |
| `getCreateTenantId(user)` | 写入数据时计算 `tenantId` |
| `tenantScope(table)` | 基于 `currentUser()` 的零参上下文生成查询条件 |
| `currentCreateTenantId()` | 基于 `currentUser()` 的零参上下文计算创建租户 |
| `exactTenantCondition(column, tenantId)` | 匹配已确认的资源归属。`null` 匹配平台记录 |

Service、导出定义和后台任务应优先复用这些工具，避免手写 `tenant_id` 过滤。

请求视角决定可访问的资源。关联和后台处理从已授权的资源记录取得业务租户，例如用设备租户校验分组、用流程定义租户读取表单版本、用同步源租户读取身份源。平台超管在全局视角操作资源时，关联对象仍须满足该资源的归属规则。

## 创建和查询语义

- 非平台租户用户只能访问自身 `tenantId` 数据。
- 平台超管全局视角读取不附加租户条件。
- 平台超管切换到某租户视角后，读取和创建都使用 `viewingTenantId`。
- 多租户模式下新建带租户字段的数据，会通过 `getCreateTenantId(user)` 写入归属；租户作用域的运行时设置（身份安全、支付风控）同样按此解析写入租户，未覆盖时继承平台值，见[运行时设置](./settings.md)。

## 套餐与菜单

套餐保存的是 feature key 集合，不保存菜单 ID 白名单。权限加载流程会读取 `menus.feature_key`：

- `featureKey === null` 的菜单属于核心能力，始终可见；
- 有 `featureKey` 的菜单只有在租户套餐包含该功能时可见；
- 套餐禁用时功能集为空，按 fail-closed 处理；
- 用户、角色分配菜单时会校验菜单功能是否在租户套餐范围内。

功能集由 `lib/tenant-package.ts` 的 `getTenantPackageFeatureSet(tenantId)` 解析：一次「租户 ⟕ 套餐 ⟕ 功能」JOIN，
结果放进进程内副本（`lib/ttl-cache.ts`，60s TTL、关闭 stale-while-revalidate、单飞）供权限加载、`getMySettings`
的模块门控与菜单 / 角色 / 用户校验共用；失效由 `tenants`（改绑套餐，按租户键）、`tenant_packages` /
`tenant_package_features`（整段清空）表上的 `notify_cache_invalidate` 触发器经 `invalidation-bus` 广播到全部实例
（`0002_integrity-triggers.sql`），TTL 只是 NOTIFY 不可用时的兜底。返回的集合在调用方之间共享，只读。

除菜单 / 权限裁剪外，契约路由还会通过 `middleware/tenant-feature.ts` 在认证之后按路由挂载前缀校验租户套餐功能：
平台超管与无租户主体不受限；未绑定套餐视为不限功能；套餐禁用时功能集为空，所有相关 API 按 fail-closed 拒绝（403）。
该门控覆盖 `access: 'authenticated'` 等没有权限码的路由，并同时适用于会员 / 开放平台 / 设备主体。

## 用户席位与 License

租户创建、用户启用等场景会调用 `reserveTenantSeats(tx, tenantId, adding)`。该函数在事务中使用 advisory lock，并同时检查：

- 部署 License 的 `maxUsers`；
- 租户自身 `maxUsers`；
- 租户套餐配额 `quotas.maxUsers`。

实际可用席位取上述限制中的最小有效值。

## PostgreSQL RLS 强制隔离

运行时连接角色 `zenith_app` 无 `SUPERUSER / BYPASSRLS` 且不是表 owner；应用层 `tenantScope` 过滤保留用于业务语义和索引友好，数据库 RLS 作为兜底。

数据库会话级上下文由 `app_security` schema 读取：

| 上下文 | 含义 |
| --- | --- |
| `app.tenant_scope = 'tenant'` + `app.tenant_id = <id>` | 普通租户请求 / 租户任务，只能访问 `tenant_id = id` 的行 |
| `app.actor_user_id = <uid>` | 平台超管切换租户视角时的当前账号 ID，仅用于放行其自身平台账号行的读取/更新（个人资料、偏好、密码等） |
| `app.tenant_scope = 'tenantless'` | 无租户归属用户，只访问平台行（`tenant_id IS NULL`） |
| `app.tenant_scope = 'platform'` | 平台超管全租户视角 |
| `app.tenant_scope = 'system'` | 系统任务 / seed / 认证前置查询 / 跨租户扫描 |
| 未设置 | fail-closed，租户表查不到行且写入被拒绝 |

`db/scope.ts` 提供 `withDbScope()` / `withSystemDbScope()`；`db/scoped-client.ts` 为每次独立查询预留独占连接并先覆盖会话 GUC；`db/index.ts` 的 `wrapExecutor` 在 Drizzle 事务的 `SET TRANSACTION` 之后注入事务级 `set_config(..., true)`。HTTP 请求自动从 Hono 上下文解析 `user` / `member` / `openPrincipal` / `iotDevice` 到对应 scope；契约声明 `platformOnly` 的路由由 `platformAdminOnly()` 额外固定进入 `platform` scope（即使平台超管切换了租户视角，平台治理数据也不受租户过滤）。SSR、任务中心、Outbox、调度器、后台采样、IoT 设备派生队列和 seed 等无请求入口必须显式包 `withSystemDbScope` / `withDbScope`，否则抛 `MissingDbScopeError`。`db-admin` 只读控制台 / 导出 / 只读 psql 终端使用 `adminPgClient` / 独立 psql 连接时，会显式把当前请求 scope 写入事务或 `PGOPTIONS`，避免 `SET ROLE zenith_readonly` 后 fail-closed；表编辑写操作仍使用 `zenith_app` 并受请求 scope 约束。

静态 RLS 策略的唯一来源是 Drizzle 原生 RLS DSL：`schema/rls.ts` 用 `pgPolicy` / `pgRole(...).existing()` 声明策略，`schema/pg-core.ts` 将 `drizzle-orm/pg-core` 的 `pgTable` 包装为按 `tenant_id` 自动 `enableRLS()` 的工厂（每次读取元数据都生成新的 `PgPolicy` 实例，不跨表共享可变对象）。`schema/` 下所有业务表文件都从 `./pg-core`（`payment/` 下为 `../pg-core`）导入 `pgTable`；严格 / 继承分类以 `rls-table-classification.json` 为准，全量表归属与平台全局登记以 `tenant-table-audit.json` 为准，校验见 `src/db/rls-baseline.test.ts` 与 `src/db/tenant-table-audit.test.ts`。

迁移链按依赖顺序为：`0000_security-bootstrap.sql`（`app_security` 函数、角色校验与授权、基础设施 schema，先于策略创建）→ `0001_baseline.sql`（drizzle-kit 从 schema 生成全量结构、390 张租户表的 `ENABLE ROW LEVEL SECURITY` 与全部静态策略）→ `0002_integrity-triggers.sql`（扩展、初始分区、触发器与租户一致性）→ `0003_rls-enforcement.sql`（custom migration，包含 drizzle-kit 0.31.11 不支持的 `FORCE ROW LEVEL SECURITY`、分区子表动态策略与 `pg_stat_statements` 授权）→ `0004_perpetual_sentinels.sql`（命令账本 `commands`、`command_payloads`、`command_effects` 三张严格租户表及策略、`FORCE RLS`）→ `0005_lethal_loki.sql`（删除已由 Command Kernel 替代的 `workflow_launch_receipts` 请求幂等表）→ `0006_shallow_sersi.sql`（删除 `export_jobs.request_key`）→ `0007_payment_idempotency_cleanup.sql`（删除 `payment_attempt_requests` 表及支付退款 / 转账 / 分账冲正请求幂等字段）→ `0008_cms_interaction_request_key_cleanup.sql`（删除 `cms_interaction_responses.request_key`）→ `0009_async_task_command_link.sql` / `0010_drop_async_task_idempotency_key.sql`（任务中心切换 `command_id` / `dedupe_key`）。`0001_baseline.sql` 为 390 张带 `tenant_id` 的表生成共 425 条策略（390 条 `tenant_isolation` + 33 条 `tenant_isolation_read` + 1 条 `tenant_self_update` + 1 条 `tenant_platform_global_counter`；全量表均直接带 `tenant_id`，`tenantChildTables` 为空）；加上 0004 的三张命令表、删除 0005 与 0007 的旧请求幂等表后，当前 schema 共 391 张租户表 / 426 条策略：

- 严格独占表：`is_exempt() OR tenant_id = tenant_id() OR (is_tenantless() AND tenant_id IS NULL)`；
- 平台共享 / 默认值继承表（33 张：`channels`、`coupons`、`dict_items`、`dicts`、`identity_permission_policies`、`identity_role_versions`、`notification_event_overrides`、`numbering_bindings`、`numbering_rules`、`numbering_versions`、`payment_risk_rules`、`report_print_templates`、`role_menus`、`roles`、`rule_decision_flows`、`rule_decision_table_versions`、`rule_decision_tables`、`rule_list_items`、`rule_lists`、`rule_scorecards`、`sms_configs`、`sms_templates`、`system_settings`、`system_settings_revisions`、`user_events`、`user_roles`、`users`、`wiki_tags`、`wiki_templates`、`workflow_connectors`、`workflow_definitions`、`workflow_event_subscriptions`、`workflow_forms`）：额外挂一条 `FOR SELECT` 的 `tenant_isolation_read` 策略允许租户读取 `tenant_id IS NULL` 的平台行，`FOR ALL` 的写入策略仍只允许自身租户；字典按「租户覆盖优先、平台默认回退」解析；`users` 另允许 `tenant` 作用域在 `app.actor_user_id` 与行 `id` 一致时更新自身平台账号行；`user_events` 仅允许租户额外读取 `tenant_id IS NULL AND properties->>'trustedCms' = 'true'` 的可信 CMS 事实；
- `tenant_id = 0` 作为平台 / 无租户哨兵的聚合表（`analytics_daily_rollup`、`analytics_event_quality_daily`、`analytics_ingest_receipts`、`analytics_ingest_daily`、`analytics_ingest_rejection_daily`）：`tenantless` 访问 `tenant_id = 0` 行，`tenant` 只能访问自身 ID；
- 全局事件字典 `analytics_event_meta`：任意已认证作用域共享读写，未设置 scope 仍 fail-closed；
- `numbering_counters` 为平台级全局计数规则（`numbering_rules.tenant_id IS NULL` 且当前版本 `config.scope = 'global'`，如支付编号）增加 `tenant_platform_global_counter` 策略，使跨租户唯一号段使用同一平台计数行；租户规则 / 非全局平台默认规则的计数器由触发器归属实际使用租户；
- 129 张租户子表 / 关联表通过 `0002_integrity-triggers.sql` 的 `tenant_consistency` 触发器从父表自动回填并校验 `tenant_id`：`user_roles` 按用户租户并校验角色租户一致，`member_coupons` 按会员租户并校验券模板租户兼容，其余多父表关联同时校验引用租户一致性；子表 `tenant_id` 均建独立索引；`member_tag_bindings` 与 `member_checkin_milestone_awards` 同时校验标签 / 里程碑同租户引用；
- 会员等级 / 标签 / 签到规则 / 签到设置 / 签到里程碑与流程远程数据源（`member_levels`、`member_tags`、`checkin_rules`、`checkin_settings`、`checkin_milestones`、`workflow_data_sources`）属于租户级配置：带 `tenant_id`、严格租户 RLS、组合唯一约束；`members.level_id` 与 `checkin_milestones.coupon_id` 通过 `app_security.enforce_tenant_references()` 的 `tenant_reference_consistency` 触发器校验平台或同租户引用；平台默认行（`tenant_id IS NULL`）与每个租户默认副本由 seed / 租户创建流程初始化；
- 全局表（无 `tenant_id` 的 CMS、平台运维、平台共享配置等 168 张，含 7 张平台级 `channel_*` 子表）不启用 RLS；三个分区父表（`drive_activities`、`drive_share_access_logs`、`iot_telemetry`）的子分区初始迁移与运行时建分区均同步启用策略；`db-admin` / 备份 / SQL 监控走特权或只读角色。
- 平台级全局表的写接口必须具备平台专属门禁：`ai_provider_configs`、`ai_http_tools`、`channel_message_templates`、平台运维 / 基础设施 / 开放平台配置以及全局配置写接口统一声明 `platformOnly: 'multi-tenant'`；`notification_preferences` / `notification_recipient_settings` 是账户级个人偏好（不是平台共享配置），仅允许当前登录用户读写自己的 `recipientType + recipientId` 行；CMS 管理端按 `cms_site_users` / CMS 站点 ACL 做站点级授权，不强行归入租户隔离；
- 增量迁移新增的租户表由 `scripts/db-generate.ts` 自动补 `FORCE ROW LEVEL SECURITY` 并校验 `tenant_isolation` / `tenant_isolation_read` 策略；`migrate.ts` 在迁移后再次校验全部带 `tenant_id` 的表，缺失 `ENABLE`、`FORCE` 或 `tenant_isolation` 时阻断启动。

静态策略修改流程：改动 `schema/rls.ts` 或分类清单后运行 `pnpm --filter @zenith/server run db:generate` 生成/核对迁移快照；`db:generate` 会对本次新增租户表自动补齐 `FORCE ROW LEVEL SECURITY`。重建基线时先以 `--custom` 生成 `0000_security-bootstrap.sql`，再生成 `0001_baseline.sql` 并完成 `pg_trgm` / 分区键 / 唯一索引先于外键三项结构补齐，最后以 `--custom` 生成并填入 `0002_integrity-triggers.sql` 与 `0003_rls-enforcement.sql`。完成后重跑 `db:generate` 必须报告无 schema 漂移；custom migration 中手工加入的租户表由 `migrate.ts` 校验兜底。

## 开发要求

1. 新增带租户归属的表时使用 `tenantId: tenantIdColumn()`；schema 文件从 `./pg-core` 导入 `pgTable`（`payment/` 下从 `../pg-core`），自动装配 RLS 与策略。无 `tenant_id` 的平台级全局表必须在 `tenant-table-audit.json` 登记用途并经 `tenant-table-audit.test.ts` 校验。
2. 列表、详情、更新、删除必须通过租户条件过滤；新增租户表、平台全局表或调整继承分类时同步更新 `rls-table-classification.json` 与 `tenant-table-audit.json`，由 `src/db/rls-baseline.test.ts` 校验 schema 元数据、生成 SQL 与分类一致。
3. 创建数据时使用 `getCreateTenantId()` 或 `currentCreateTenantId()`；新增租户级业务配置表时同步 seed 与 `createTenant()` 的默认副本初始化（`provisionTenantDefaults()`）。
4. 平台级全局表管理接口在契约操作上声明 `access: { permission, platformOnly: 'multi-tenant' }`，`defineContractRoute` 据此装配 `platformAdminOnly()`；公开只读 / 升级接口、CMS 站点 ACL 与账户级通知偏好按各自边界处理（偏好只读写当前登录用户自己的 `recipientType + recipientId`）。平台专属页面路径同步登记 `lib/page-access.ts` 的 `platformPaths`。
5. 套餐控制菜单可见性时使用 feature key，不引入菜单 ID 白名单模型。
6. 业务运行时不得使用 `DATABASE_URL` 连接超级用户 / 表 owner；新增后台入口必须显式进入租户或 system scope。

## Redis 与实时广播隔离

Redis 不存在数据库层 RLS：租户隔离由 key 设计、全局 `REDIS_KEY_PREFIX` 命名空间和服务端资源归属校验共同保证。完整核查见
[Redis 缓存与实时广播的租户隔离核查](./redis-key-isolation.md)。

- 租户作用域状态 / 缓存使用 `redisTenantScope(tenantId)` 生成的 `t:{tenantId}` 段，或使用全局唯一资源 ID / 随机令牌并在读取时校验资源归属；
- 登录失败防护、幂等 actor、用户限流身份必须带有效租户（平台超管切换视角时取 `viewingTenantId`）；
- 租户业务 WebSocket 广播必须使用 `broadcastScoped(tenantId, message)`，平台事件使用 `broadcastPlatform`，只有全局无租户事件使用 `broadcast`；
- 缓存管理接口 `/api/cache` 为平台专属能力（`platformOnly: 'multi-tenant'`），租户角色不可获得；读取 / 修改 / 删除均限制在 `config.redis.keyPrefix` 内。

## 验证与门禁

- RLS 迁移生成脚本与整条迁移链状态单测：`src/db/migration-rls.test.ts`（自动补 `FORCE RLS`、策略缺失拒绝、迁移链状态累计）。
- 整条迁移链 RLS 状态、Drizzle schema 元数据与策略一致性：`src/db/rls-baseline.test.ts`（按 journal 顺序累计全部迁移的 `ENABLE` / `FORCE` / 策略，与 schema 元数据逐表比对，不维护固定表数、策略数或基线表清单）。
- 迁移顺序、安全基座、触发器与基线结构门禁：`src/db/migration-baseline.test.ts`（校验四条基线迁移顺序、整条迁移链的租户一致性触发器与索引、租户引用一致性触发器、唯一索引先于外键、分区父表与 trigram 扩展）。
- 全量表归属审计与平台全局登记：`src/db/tenant-table-audit.test.ts`（以 schema 表集合校验分类与平台全局表理由清单）。
- 真实 PostgreSQL RLS 运行态：设置 `RLS_TEST_DATABASE_URL`（`zenith_app` 连接已迁移库）后运行
  `src/db/rls-isolation.integration.test.ts`，校验全部 `tenant_id` 表 `ENABLE + FORCE RLS`、分区子表策略与运行时隔离。
- 文件下载 / 预览 / 导出链接租户隔离：同一 `RLS_TEST_DATABASE_URL` 下运行
  `src/services/files/file-link-tenant-isolation.integration.test.ts`，覆盖脱离登录态、跨租户、受控文件审计链路、业务附件与导出任务下载链接；公共文件按 `public` 可见性保持 UUID 能力链接语义。
- 平台级全局表写门禁：`packages/shared/src/contract-rls-gates.test.ts` 校验 AI 服务商 / HTTP 工具、全局配置写接口、平台运维 / 基础设施 / 开放平台配置均声明 `platformOnly: 'multi-tenant'`，公开升级接口与账户级通知偏好不受平台门禁限制。
- 服务层静态租户隔离扫描：`src/services/tenant-isolation.test.ts`（新增子表访问点须叠加租户条件或登记在基线并说明理由）。
- 日志可观测性：`lib/logger.ts` 通过 `db/scope.ts` 自动为每条结构化日志附加 `tenantScope`、`tenantId`（租户作用域）与 `actorUserId`（存在时）。
- 多租户真实 UI E2E：`pnpm --filter @zenith/web run e2e:multi-tenant`（使用运行中的开发服务器，
  覆盖套餐 CRUD / 分配功能、租户创建初始化管理员 / 概览 / 删除、租户视角切换、租户管理员权限与套餐功能门控）。
- API / Worker 拆分验证：`pnpm run verify:split`（使用隔离数据库与独立端口验证双 Worker 抢占任务）。
- License 三模式与席位限制：`src/lib/licensing/index.test.ts`、`src/services/platform/licensing.service.test.ts` 与
  `src/lib/tenant-quota.test.ts`。`required / warn / off` 与租户 / 套餐席位取最小值的并发校验均需保持通过。
