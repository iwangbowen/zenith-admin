# 全量数据表租户归属核查

本清单由 `packages/server/src/db/tenant-table-audit.json` 固化，并由 `src/db/tenant-table-audit.test.ts` 做机械化门禁：
所有基线表必须且只能落入以下三类之一，新增表未分类、列/外键漂移或分类漏配会直接失败。

| 分类 | 数量 | 含义 | 隔离现状 |
| --- | ---: | --- | --- |
| `tenantDirect`（带 `tenant_id`） | 255 | 业务根表 / 聚合根 / 有独立写路径的表 | 全部启用 `ENABLE + FORCE RLS` 且具备 `tenant_isolation` 策略 |
| `tenantChildTables`（无 `tenant_id`，经父表可追溯） | 136 | 纯子表 / 关联表 / 明细表，可通过非审计外键逐级追溯到带 `tenant_id` 的父表 | 仅 `dict_items` 已补父表 `EXISTS` RLS；其余 135 张目前依赖应用层过滤，属于待补强的数据库兜底缺口 |
| `platformGlobalTables`（平台级全局表） | 167 | 不属于某一租户的平台配置、目录、运维、监控、审计、任务输出了或明确按平台级设计的模块数据 | 不启用租户 RLS；其中“平台共享配置”必须限制为平台管理员写 |

基线表总数：**558 张**（`0000_baseline.sql`）。

## 一、带 `tenant_id` 的表（255）

全部在 `0003_rls-policies.sql` 中启用 `ENABLE + FORCE ROW LEVEL SECURITY`，并具备 `tenant_isolation` 策略；
其中 26 张平台默认继承表额外具备 `tenant_isolation_read` 只读策略。完整列表见 `rls-table-classification.json`。

## 二、无 `tenant_id` 但可追溯到租户父表的子表（136）

按父表根分组（完整路径与外键边见 `tenant-table-audit.json`）：

| 根表 | 子表数量 | 子表 |
| --- | ---: | --- |
| `users` | 19 | `ai_agents`、`ai_arena_votes`、`ai_kb_chunks`、`ai_kb_documents`、`ai_knowledge_bases`、`ai_prompt_template_versions`、`ai_prompt_templates`、`ai_user_settings`、`chat_custom_emojis`、`chat_quick_replies`、`identity_user_permissions`、`password_reset_tokens`、`user_ai_configs`、`user_api_tokens`、`user_feedbacks`、`user_menus`、`user_mfa_factors`、`user_oauth_accounts`、`user_trusted_devices` |
| `members` | 10 | `member_checkins`、`member_login_logs`、`member_notifications`、`member_point_accounts`、`member_point_batches`、`member_point_transactions`、`member_tag_bindings`、`member_vip_renewals`、`member_wallet_transactions`、`member_wallets` |
| `drive_nodes` | 9 | `drive_collect_submissions`、`drive_file_versions`、`drive_node_profiles`、`drive_node_renditions`、`drive_node_stars`、`drive_node_subscriptions`、`drive_node_tags`、`drive_node_texts`、`drive_recent_access` |
| `wiki_docs` | 8 | `wiki_comments`、`wiki_doc_favorites`、`wiki_doc_read_receipts`、`wiki_doc_subscriptions`、`wiki_doc_tags`、`wiki_doc_versions`、`wiki_doc_views`、`wiki_review_records` |
| `channels` | 7 | `channel_auto_replies`、`channel_conversations`、`channel_menus`、`channel_message_targets`、`channel_messages`、`channel_quick_replies`、`channel_subscriptions` |
| `chat_conversations` | 7 | `chat_conversation_members`、`chat_group_invites`、`chat_group_join_requests`、`chat_message_favorites`、`chat_message_reactions`、`chat_messages`、`chat_scheduled_messages` |
| `iot_devices` | 7 | `iot_commands`、`iot_device_events`、`iot_device_logs`、`iot_device_state`、`iot_ota_task_devices`、`iot_telemetry`、`iot_telemetry_hourly` |
| `report_dashboards` | 6 | `report_dashboard_comments`、`report_dashboard_embed_tokens`、`report_dashboard_favorites`、`report_dashboard_shares`、`report_dashboard_versions`、`report_share_access_logs` |
| `directory_sync_sources` | 4 | `directory_sync_conflicts`、`directory_sync_run_items`、`directory_sync_runs`、`directory_sync_user_links` |
| `oauth2_clients` | 4 | `oauth2_authorization_codes`、`oauth2_token_families`、`oauth2_tokens`、`oauth2_user_grants` |
| `departments` | 3 | `directory_sync_dept_links`、`role_dept_scopes`、`user_dept_scopes` |
| `roles` | 3 | `identity_role_versions`、`role_menus`、`user_roles` |
| `iot_products` | 3 | `iot_product_events`、`iot_product_properties`、`iot_product_services` |
| `ai_conversations` | 2 | `ai_messages`、`ai_shared_conversations` |
| `announcements` | 2 | `announcement_reads`、`announcement_recipients` |
| `event_outbox` | 2 | `event_consumer_attempts`、`event_consumer_deliveries` |
| `tenant_identity_providers` | 2 | `identity_provider_sync_logs`、`user_identity_accounts` |
| `marketing_campaigns` | 2 | `marketing_participations`、`marketing_prizes` |
| `coupons` | 2 | `member_checkin_milestone_awards`、`member_coupons` |
| `numbering_rules` | 2 | `numbering_counters`、`numbering_versions` |
| `short_links` | 2 | `short_link_clicks`、`short_link_daily_stats` |
| `user_groups` | 2 | `user_group_members`、`user_group_roles` |
| `workflow_instances` | 2 | `workflow_launch_receipts`、`workflow_task_urges` |
| 其余单表父根 | 23 | `analytics_campaign_deliveries`、`app_artifacts`、`app_webhook_attempts`、`async_task_items`、`dict_items`、`drive_share_access_logs`、`drive_space_members`、`entity_watch_events`、`error_group_identities`、`identity_access_grant_items`、`identity_access_request_items`、`iot_alarms`、`iot_automation_runs`、`iot_device_group_members`、`iot_forward_logs`、`iot_schedule_runs`、`payment_dispute_replies`、`payment_journal_lines`、`replay_segments`、`rule_list_items`、`system_settings_revisions`、`upload_chunks`、`user_positions`、`wiki_space_members`、`workflow_job_effects`、`workflow_tasks` |

**核查发现**：这 136 张表没有直接 `tenant_id`，依赖父表 FK 推导租户。其中目前只有 `dict_items` 在数据库层具备父表 `EXISTS` RLS；
其余 135 张必须继续收口（建议优先给高频/高敏表补父表 `EXISTS` RLS，或加直接 `tenant_id` 并以触发器/FK 保证与父表一致），否则
一旦服务层遗漏租户条件，RLS 无法兜底。

## 三、平台级全局表（167）

按类别分组（每张表的理由见 `tenant-table-audit.json`）：

- **CMS 平台级模块（99 张）**：所有 `cms_*`。项目明确将 CMS 定位为平台级全局内容管理模块，不参与租户隔离（见 `docs/cms/site-groups-and-distribution.md`）。
- **租户目录（3 张）**：`tenants`、`tenant_packages`、`tenant_package_features`。
- **平台全局配置（8 张）**：`api_scopes`、`data_mask_policies`、`menus`、`rate_limit_rules`、`rate_plans`、`regions`、`retention_policies`、`tags`。
- **平台运维/基础设施（26 张）**：`app_releases`、`client_apps`、部署/SSH/SSL/DB 备份、定时任务、OAuth/OIDC/Open API 等。
- **平台基础设施与观测（20 张）**：`system_*`、`licenses`、`license_events`、`maintenance_*`、`ip_access_logs`、`file_storage_configs`、`iot_online_snapshots`、`workflow_engine_health_snapshots`、`export_daily_usage`、`managed_file_access_logs`、`ws_*` 等。
- **平台共享配置（11 张）**：`ai_provider_configs`、`ai_http_tools`、`workflow_data_sources`、`channel_message_templates`、`checkin_milestones`、`checkin_rules`、`checkin_settings`、`member_levels`、`member_tags`、`notification_preferences`、`notification_recipient_settings`。

**风险提示**：`platformSharedConfig` 中如果存在租户管理员可调用的写接口（例如 AI 服务商/HTTP 工具、远程数据源、会员等级/标签/签到配置等），
必须补平台专属写门禁或改为租户级配置；否则虽然表没有 `tenant_id`，租户仍可能修改全局配置影响其他租户。

## 四、验证入口

- 归属枚举与父表路径校验：`src/db/tenant-table-audit.test.ts`
- RLS 迁移基线一致性：`src/db/rls-baseline.test.ts`
- 真实 PostgreSQL RLS 运行态：设置 `RLS_TEST_DATABASE_URL` 后运行 `src/db/rls-isolation.integration.test.ts`
- 服务层租户过滤静态扫描：`src/services/tenant-isolation.test.ts`
