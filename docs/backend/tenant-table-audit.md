# 全量数据表租户归属核查

本清单由 `packages/server/src/db/tenant-table-audit.json` 固化，并由 `src/db/tenant-table-audit.test.ts` 做机械化门禁：
所有基线表必须且只能落入以下三类之一，新增表未分类、列/外键漂移或分类漏配会直接失败。

| 分类 | 数量 | 含义 | 隔离规则 |
| --- | ---: | --- | --- |
| `tenantDirect`（直接带 `tenant_id`） | 391 | 业务根表 / 聚合根 / 租户业务子表 / 租户级配置表 / 有独立写路径的表 | 全部启用 `ENABLE + FORCE RLS` 且具备 `tenant_isolation` 策略；33 张继承读取表额外具备 `tenant_isolation_read` |
| `tenantChildTables`（无 `tenant_id`，经父表可追溯） | 0 | 当前不存在无 `tenant_id` 的租户子表 | 保持为空；新增无 `tenant_id` 子表必须显式补租户列或登记为平台全局表 |
| `platformGlobalTables`（平台级全局表） | 168 | 不属于某一租户的平台配置、目录、运维、监控、审计或明确按平台级设计的模块数据；含 7 张平台级 `channels` 子表 | 不启用租户 RLS；平台共享配置与平台运维接口必须限制为平台管理员写 |

当前 schema 表总数：**559 张**（`0001_baseline.sql` 基线 558 张 + `0004_perpetual_sentinels.sql` 命令账本 3 张 - `0005_lethal_loki.sql` 删除 1 张旧工作流回执表 - `0007_payment_idempotency_cleanup.sql` 删除 1 张旧支付请求幂等表）。

## 一、直接带 `tenant_id` 的表（391）

全部由 Drizzle 原生 RLS DSL 声明：`0001_baseline.sql`（drizzle-kit 从 schema 元数据生成）为 390 张表启用 `ENABLE ROW LEVEL SECURITY` 并创建静态策略（`tenant_isolation` 及 33 张表的 `tenant_isolation_read`，另含 `users` 的 `tenant_self_update` 与 `numbering_counters` 的 `tenant_platform_global_counter`，共 425 条策略），`0003_rls-enforcement.sql` 补齐基线表的 `FORCE ROW LEVEL SECURITY` 与分区子表策略；`0004_perpetual_sentinels.sql` 新增 `commands`、`command_payloads`、`command_effects` 三张严格租户命令表并自动补齐策略与 `FORCE RLS`；`0005_lethal_loki.sql` 删除已由 Command Kernel 替代的 `workflow_launch_receipts`，`0007_payment_idempotency_cleanup.sql` 删除 `payment_attempt_requests`（当前共 391 张租户表 / 426 条策略）；后续增量迁移中的新租户表由 `db:generate` 自动追加 `FORCE ROW LEVEL SECURITY`，并由 `migrate.ts` 和动态迁移链门禁校验。
完整严格 / 继承分类见 `rls-table-classification.json`（strict 358 / inherited 33 / noTenant 168），由 `schema/rls.ts` / `schema/pg-core.ts` 与 `rls-baseline.test.ts` 校验一致性。

### 1. 平台继承只读表（33 张）

33 张平台共享 / 默认值继承表具备 `FOR SELECT` 的 `tenant_isolation_read` 策略，允许租户读取 `tenant_id IS NULL` 的平台行，`FOR ALL` 的写入策略仍只允许自身租户：

`channels`、`coupons`、`dict_items`、`dicts`、`identity_permission_policies`、`identity_role_versions`、`notification_event_overrides`、`numbering_bindings`、`numbering_rules`、`numbering_versions`、`payment_risk_rules`、`report_print_templates`、`role_menus`、`roles`、`rule_decision_flows`、`rule_decision_table_versions`、`rule_decision_tables`、`rule_list_items`、`rule_lists`、`rule_scorecards`、`sms_configs`、`sms_templates`、`system_settings`、`system_settings_revisions`、`user_events`、`user_roles`、`users`、`wiki_tags`、`wiki_templates`、`workflow_connectors`、`workflow_definitions`、`workflow_event_subscriptions`、`workflow_forms`。

平台超管的角色、菜单与权限绑定（`user_roles` / `role_menus` / `identity_role_versions`）在平台超管切换租户视角时按继承只读策略解析；`users` 允许 `tenant` 作用域在 `app.actor_user_id` 与行 `id` 一致时更新自身平台账号行；`user_events` 仅允许租户额外读取 `tenant_id IS NULL AND properties->>'trustedCms' = 'true'` 的可信 CMS 事实。

### 2. 租户子表的租户一致性

129 张租户子表 / 关联表带可空 `tenant_id`（外键到 `tenants.id`）、`<table>_tenant_idx` 索引，以及 `tenant_consistency` BEFORE INSERT/UPDATE 触发器。触发器函数位于 `app_security`（`SECURITY DEFINER` + 固定 `search_path` + 撤销 PUBLIC 执行权限），从父表回填租户并校验一致性：

- 普通子表 / 关联表：沿父表外键回填 `tenant_id`；显式传入不同租户直接拒绝；多父表关联表（如
  `user_roles`、`user_positions`、`role_dept_scopes`、`user_dept_scopes`、`user_group_members`、
  `user_group_roles`、`user_identity_accounts`、`dict_items.parent_id`、`wiki_comments.parent_id`、
  `report_dashboard_comments.parent_id` 等）同时校验对应引用租户一致。
- `user_roles` 按用户所属租户归属并严格校验角色租户一致，不只沿 `roles` 推导；平台共享角色对租户仅
  只读，跨租户用户-角色绑定在数据库层拒绝。
- `member_coupons` 按会员所属租户归属，并校验优惠券模板租户兼容：平台券（`coupons.tenant_id IS NULL`）
  或同租户券可用，其他租户券拒绝。
- `member_tag_bindings` 额外校验 `member_tags` 同租户引用；`member_checkin_milestone_awards` 额外校验
  `checkin_milestones` 同租户引用。
- `numbering_counters` 表示实际使用规则的租户：租户规则计数器跟随规则租户；平台默认规则在租户会话中
  取号时归属当前会话租户；平台级全局计数规则（如支付场景 `scope = 'global'`）使用平台共享计数行
  （`tenant_id IS NULL`），由额外的 `tenant_platform_global_counter` RLS 策略允许各租户安全更新同一
  全局序列，保持跨租户唯一号段。
- `oauth2_*` 授权码 / token / token family / user grant：存在 `user_id` 时归属用户租户，否则归属
  OAuth2 client 租户；同时校验 client 平台兼容与 token family 租户一致。
- 可空父引用（如 `ai_prompt_templates.user_id`、`app_artifacts.file_id`、`member_login_logs.member_id`）：
  父引用为空时，租户会话写入回填会话租户；平台 / system 作用域保留显式租户或平台空值。
- `created_by` / `updated_by` / `operator_id` 等操作人引用按「平台或同租户」校验，允许平台管理员在
  租户视角下操作。

子表 `tenant_id` 均有独立索引支撑强制 RLS 下的查询；触发器随表迁移自动生效，服务层无需逐条写路径
显式补字段，但显式写入错误租户会被数据库拒绝。

### 3. 租户级业务配置表（6 张）

以下 6 张表是租户级配置（strict tenantDirect），均带可空 `tenant_id` 外键、严格 RLS、
租户内组合唯一约束，并由 seed / 新建租户流程初始化平台默认行（`tenant_id IS NULL`）及各租户默认副本：

- `member_levels`：`(tenant_id, level)` 唯一；`members.level_id` 通过 `tenant_reference_consistency`
  触发器校验只能引用平台行或同租户行。
- `member_tags`：`(tenant_id, name)` 唯一。
- `checkin_rules`：`(tenant_id, day_number)` 唯一。
- `checkin_settings`：`tenant_id` 唯一（每租户一份单例设置）。
- `checkin_milestones`：`(tenant_id, cumulative_days)` 唯一；`coupon_id` 通过
  `tenant_reference_consistency` 触发器校验平台券或同租户券。
- `workflow_data_sources`：`(tenant_id, name)` 唯一；选项 / 记录缓存按租户作用域区分，读取前先做租户可见性校验。

## 二、无 `tenant_id` 的租户子表（0）

`tenantChildTables` 为空。7 张平台级 `channel_*` 子表归属 `platformGlobalTables`：
`channel_auto_replies`、`channel_conversations`、`channel_menus`、`channel_message_targets`、
`channel_messages`、`channel_quick_replies`、`channel_subscriptions`。

新增无 `tenant_id` 的子表必须显式补租户列、租户一致性触发器与索引，或登记为平台全局表并写明理由；
若开放租户级渠道，必须为上述表补齐租户列与 RLS 策略。

## 三、平台级全局表（168）

按类别分组（每张表的理由见 `tenant-table-audit.json`）：

- **CMS 平台级模块（99 张）**：所有 `cms_*`。CMS 定位为平台级全局内容管理模块，不参与租户隔离（见 `docs/cms/site-groups-and-distribution.md`）。CMS 管理端通过 `cms_site_users` 与 CMS 站点 / 内容 ACL 做站点级授权，不等同于租户管理员权限，因此不强行全部标记 `platformOnly`。
- **租户目录（3 张）**：`tenants`、`tenant_packages`、`tenant_package_features`。
- **平台全局配置（8 张）**：`api_scopes`、`data_mask_policies`、`menus`、`rate_limit_rules`、`rate_plans`、`regions`、`retention_policies`、`tags`。写接口均声明 `platformOnly: 'multi-tenant'`（保留必要的租户只读选项接口）。
- **平台运维/基础设施（26 张）**：`app_releases`、`client_apps`、部署/SSH/SSL/DB 备份、定时任务、OAuth/OIDC/Open API 等。管理接口均声明 `platformOnly: 'multi-tenant'`，公开升级接口保持公开。
- **平台基础设施与观测（20 张）**：`system_*`、`licenses`、`license_events`、`maintenance_*`、`ip_access_logs`、`file_storage_configs`、`iot_online_snapshots`、`workflow_engine_health_snapshots`、`export_daily_usage`、`managed_file_access_logs`、`ws_*` 等。管理接口统一声明 `platformOnly: 'multi-tenant'`；操作日志 / 追踪等租户敏感数据表均带 `tenant_id` 并走租户 RLS。
- **平台共享配置（3 张）**：`ai_provider_configs`、`ai_http_tools`、`channel_message_templates`。全部管理接口声明 `platformOnly: 'multi-tenant'`（`ai_http_tools` 仅保留已认证只读的 `/available` 元数据接口）。
- **账户级个人偏好（2 张）**：`notification_preferences`、`notification_recipient_settings`。按 `recipientType + recipientId` 归属当前登录用户 / 会员本人，只允许本人接口读写，不接受外部 `recipientId` 参数；不是平台共享配置，不启用租户 RLS。
- **平台级渠道子表（7 张）**：`channel_auto_replies`、`channel_conversations`、`channel_menus`、`channel_message_targets`、`channel_messages`、`channel_quick_replies`、`channel_subscriptions`。

## 四、验证入口

- 归属枚举、平台全局登记与分类完整性：`src/db/tenant-table-audit.test.ts`
- 整条迁移链 RLS 状态、RLS 分类、租户触发器与索引门禁：`src/db/rls-baseline.test.ts`、`src/db/migration-baseline.test.ts`
- 平台级全局表接口写门禁：`packages/shared/src/contract-rls-gates.test.ts`
- 真实 PostgreSQL RLS / 触发器隔离运行态：设置 `RLS_TEST_DATABASE_URL` 后运行 `src/db/rls-isolation.integration.test.ts`
- 服务层租户过滤静态扫描：`src/services/tenant-isolation.test.ts`
