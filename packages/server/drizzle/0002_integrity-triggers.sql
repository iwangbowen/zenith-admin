-- 手写完整性 DDL：Drizzle schema 无法表达的结构（扩展条件启用、分区初始子分区、
-- 缓存失效 NOTIFY 触发器、不可变历史触发器、工作流生命周期账本触发器）。
-- pg_trgm 扩展在 0001_baseline.sql 顶部创建。
-- ─── pgvector：Mastra PgVector 向量存储依赖（条件启用）──────────────────────────
-- 知识库向量由 Mastra PgVector 存放在 mastra schema（索引 kb_{kbId}），ai_kb_chunks 只存分块文本，
-- 业务表上没有任何 vector 列。扩展可用时在此预建，让全新库开箱即用；不可用时静默跳过——
-- Mastra 首次建索引时会再次 CREATE EXTENSION IF NOT EXISTS，届时才因缺扩展报错，其余功能不受影响。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    CREATE EXTENSION IF NOT EXISTS vector;
  END IF;
END $$;--> statement-breakpoint

-- ─── iot_telemetry：按 reported_at 的 RANGE 日分区表的初始分区 ──────────────────────
-- 最新值在设备影子（iot_device_state），长窗口图表与仪表盘读小时聚合表（iot_telemetry_hourly），明细只保留 30 天。
-- Drizzle 快照描述列 / 索引 / 外键，基准 SQL 直接声明 PARTITION BY；父表定义自动继承到每个分区。
-- 初始分区：UTC 日 [昨天, 今天 + 7]，命名 iot_telemetry_pYYYYMMDD（与 iot-partitions.service 口径一致）。
-- 之后由系统任务「IoT 遥测分区维护」滚动预建，写入命中缺失分区时按需补建，保留策略按分区整表 DROP。
DO $$
DECLARE
  d date;
BEGIN
  FOR d IN
    SELECT generate_series((now() AT TIME ZONE 'UTC')::date - 1, (now() AT TIME ZONE 'UTC')::date + 7, interval '1 day')::date
  LOOP
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I PARTITION OF "iot_telemetry" FOR VALUES FROM (%L) TO (%L)',
      'iot_telemetry_p' || to_char(d, 'YYYYMMDD'),
      to_char(d, 'YYYY-MM-DD') || ' 00:00:00+00',
      to_char(d + 1, 'YYYY-MM-DD') || ' 00:00:00+00'
    );
  END LOOP;
END $$;--> statement-breakpoint

-- ─── 企业网盘日志：drive_activities / drive_share_access_logs 的初始 RANGE 月分区 ──────
-- 两表均为追加型高频日志，保留策略按分区整表 DROP。分区键必须进主键，因此不设代理主键，
-- `id` 只是无约束的 identity 序号列，列表按 (created_at, id) 倒序。
-- 分区命名 drive_activities_pYYYYMM / drive_share_access_logs_pYYYYMM（UTC 月边界），
-- 由系统任务「网盘日志分区维护」滚动预建，写入命中缺失分区时按需补建（services/drive/drive-partitions.service.ts）。
-- 初始分区：UTC 月 [上月, 下下月]，之后由系统任务滚动预建
DO $$
DECLARE
  m date;
BEGIN
  FOR m IN
    SELECT generate_series(
      date_trunc('month', now() AT TIME ZONE 'UTC')::date - interval '1 month',
      date_trunc('month', now() AT TIME ZONE 'UTC')::date + interval '2 month',
      interval '1 month'
    )::date
  LOOP
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I PARTITION OF "drive_activities" FOR VALUES FROM (%L) TO (%L)',
      'drive_activities_p' || to_char(m, 'YYYYMM'),
      to_char(m, 'YYYY-MM-DD') || ' 00:00:00+00',
      to_char(m + interval '1 month', 'YYYY-MM-DD') || ' 00:00:00+00'
    );
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I PARTITION OF "drive_share_access_logs" FOR VALUES FROM (%L) TO (%L)',
      'drive_share_access_logs_p' || to_char(m, 'YYYYMM'),
      to_char(m, 'YYYY-MM-DD') || ' 00:00:00+00',
      to_char(m + interval '1 month', 'YYYY-MM-DD') || ' 00:00:00+00'
    );
  END LOOP;
END $$;--> statement-breakpoint

-- ─── 跨实例缓存失效广播：cache_invalidate 频道 ────────────────────────────────────
-- 通用触发器函数：以表名为 topic，可选以 NEW/OLD 的某列为 key（触发器参数 TG_ARGV[0] 指定列名）。
-- NOTIFY 在事务提交后才投递，进程内副本不会读到未提交的失效；同一事务内相同 payload 由 PG 去重。
-- 服务端 lib/invalidation-bus.ts 监听该频道，各缓存按 topic 订阅（onInvalidate）；订阅的每张表都必须在此挂触发器
-- （lib/invalidation-triggers.test.ts 守卫）。
CREATE OR REPLACE FUNCTION notify_cache_invalidate() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  rec jsonb;
  key_value text;
BEGIN
  rec := to_jsonb(COALESCE(NEW, OLD));
  IF TG_NARGS > 0 THEN
    key_value := rec ->> TG_ARGV[0];
  END IF;
  PERFORM pg_notify('cache_invalidate', json_build_object('topic', TG_TABLE_NAME, 'key', key_value)::text);
  RETURN NULL;
END $$;--> statement-breakpoint
-- 运行时设置：按模块广播（key = module），平台行改动会影响所有继承它的租户，订阅方按模块整段清空副本
CREATE TRIGGER system_settings_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "system_settings"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('module');--> statement-breakpoint
-- 数据脱敏策略：策略变更后所有实例的进程内策略缓存立即失效
CREATE TRIGGER data_mask_policies_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "data_mask_policies"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate();--> statement-breakpoint
-- 鉴权主体校验缓存（middleware/auth.ts）：users / tenants 权威行的进程内副本
CREATE TRIGGER users_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "users"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('id');--> statement-breakpoint
CREATE TRIGGER tenants_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "tenants"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('id');--> statement-breakpoint
-- 会员鉴权主体校验缓存（middleware/member-auth.ts）；会员侧租户活性复用 tenants 触发器
CREATE TRIGGER members_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "members"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('id');--> statement-breakpoint
-- API Token 主体副本（middleware/auth.ts 的 apiTokenRows）：按 token_hash 键、无 id 反向索引，订阅方收到即整段清空
CREATE TRIGGER user_api_tokens_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "user_api_tokens"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('id');--> statement-breakpoint
-- 套餐功能集副本（lib/tenant-package.ts）：租户改绑套餐由 tenants 触发器覆盖，套餐本体与套餐-功能关联在此广播
CREATE TRIGGER tenant_packages_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "tenant_packages"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('id');--> statement-breakpoint
CREATE TRIGGER tenant_package_features_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "tenant_package_features"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('package_id');--> statement-breakpoint

CREATE TRIGGER user_roles_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "user_roles"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('user_id');--> statement-breakpoint
CREATE TRIGGER user_menus_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "user_menus"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('user_id');--> statement-breakpoint
CREATE TRIGGER user_group_members_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "user_group_members"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('user_id');--> statement-breakpoint
CREATE TRIGGER identity_access_grants_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "identity_access_grants"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('user_id');--> statement-breakpoint
-- 权限治理：授权项、用户直接授权、角色内容与用户组角色共同决定有效权限
CREATE TRIGGER identity_access_grant_items_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "identity_access_grant_items"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('grant_id');--> statement-breakpoint
CREATE TRIGGER identity_user_permissions_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "identity_user_permissions"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('user_id');--> statement-breakpoint
CREATE TRIGGER roles_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "roles"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate();--> statement-breakpoint
CREATE TRIGGER user_group_roles_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "user_group_roles"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate();--> statement-breakpoint
-- 菜单、角色菜单与用户组影响权限来源，变更后清空权限缓存
CREATE TRIGGER menus_permission_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "menus"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate();--> statement-breakpoint
CREATE TRIGGER role_menus_permission_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "role_menus"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate();--> statement-breakpoint
CREATE TRIGGER user_groups_permission_cache_invalidate
  AFTER INSERT OR UPDATE OR DELETE ON "user_groups"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate();--> statement-breakpoint

-- 维护状态和限流规则变更后通知各实例更新运行时缓存。
CREATE TRIGGER rate_limit_rules_cache_invalidate AFTER INSERT OR UPDATE OR DELETE ON "rate_limit_rules"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate();--> statement-breakpoint
CREATE TRIGGER maintenance_mode_cache_invalidate AFTER INSERT OR UPDATE OR DELETE ON "maintenance_mode" FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate();--> statement-breakpoint
CREATE TRIGGER maintenance_logs_cache_invalidate AFTER INSERT OR UPDATE OR DELETE ON "maintenance_logs" FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate();--> statement-breakpoint

-- 设置修订不可变；仅允许随已删除的设置主记录级联删除。
CREATE OR REPLACE FUNCTION protect_settings_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' OR EXISTS(SELECT 1 FROM system_settings WHERE id=OLD.settings_id) THEN
   RAISE EXCEPTION 'Settings revisions are immutable' USING ERRCODE='55000';
 END IF;
 RETURN OLD;
END $$;--> statement-breakpoint
CREATE TRIGGER system_settings_revisions_immutable BEFORE UPDATE OR DELETE ON system_settings_revisions
FOR EACH ROW EXECUTE FUNCTION protect_settings_revision();--> statement-breakpoint

-- ─── 角色版本不可变：已发布角色内容只能追加新版本 ─────────────────────────────────
-- 角色权限包按 version 快照发布；除审计列外任何字段变化都会让既有授权的来源失真。
CREATE OR REPLACE FUNCTION protect_identity_role_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['created_by', 'updated_by']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['created_by', 'updated_by']) THEN
    RAISE EXCEPTION 'Published role content is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER identity_role_versions_immutable BEFORE UPDATE ON identity_role_versions
  FOR EACH ROW EXECUTE FUNCTION protect_identity_role_version();--> statement-breakpoint

-- ─── CMS 不可变事实：修订、审批、版本、发布输入与只追加历史禁止改写 ─────────────────────
-- 修订 / 审批 / 复审 / 模型、资源、组件、页面预设、集合版本 / 发布激活：除审计列外任何字段变化即拒绝
CREATE OR REPLACE FUNCTION cms_immutable_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['created_by', 'updated_by']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['created_by', 'updated_by']) THEN
    RAISE EXCEPTION 'CMS revisions and approval facts are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER cms_content_revisions_immutable BEFORE UPDATE ON cms_content_revisions FOR EACH ROW EXECUTE FUNCTION cms_immutable_revision();--> statement-breakpoint
CREATE TRIGGER cms_content_approvals_immutable BEFORE UPDATE ON cms_content_revision_approvals FOR EACH ROW EXECUTE FUNCTION cms_immutable_revision();--> statement-breakpoint
CREATE TRIGGER cms_content_review_immutable BEFORE UPDATE ON cms_content_review_revisions FOR EACH ROW EXECUTE FUNCTION cms_immutable_revision();--> statement-breakpoint
CREATE TRIGGER cms_model_versions_immutable BEFORE UPDATE ON cms_model_versions FOR EACH ROW EXECUTE FUNCTION cms_immutable_revision();--> statement-breakpoint
CREATE TRIGGER cms_asset_versions_immutable BEFORE UPDATE ON cms_asset_versions FOR EACH ROW EXECUTE FUNCTION cms_immutable_revision();--> statement-breakpoint
CREATE TRIGGER cms_release_activations_immutable BEFORE UPDATE ON cms_release_activations FOR EACH ROW EXECUTE FUNCTION cms_immutable_revision();--> statement-breakpoint
CREATE TRIGGER cms_page_preset_versions_immutable BEFORE UPDATE ON cms_page_preset_versions FOR EACH ROW EXECUTE FUNCTION cms_immutable_revision();--> statement-breakpoint
CREATE TRIGGER cms_component_versions_immutable BEFORE UPDATE ON cms_component_versions FOR EACH ROW EXECUTE FUNCTION cms_immutable_revision();--> statement-breakpoint
CREATE TRIGGER cms_collection_versions_immutable BEFORE UPDATE ON cms_content_collection_versions FOR EACH ROW EXECUTE FUNCTION cms_immutable_revision();--> statement-breakpoint
-- 发布单：站点与来源不可变；输入只允许未构建的配置草稿吸收后续保存、内容发布在 draft / failed 重试时推进公开基线
CREATE OR REPLACE FUNCTION cms_release_configuration_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.site_id IS DISTINCT FROM OLD.site_id OR NEW.source IS DISTINCT FROM OLD.source THEN
    RAISE EXCEPTION 'CMS release identity and source are immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW.items IS DISTINCT FROM OLD.items
    OR NEW.configuration_items IS DISTINCT FROM OLD.configuration_items
    OR NEW.configuration_snapshot IS DISTINCT FROM OLD.configuration_snapshot
    OR NEW.base_generation_id IS DISTINCT FROM OLD.base_generation_id THEN
    -- Only an unbuilt configuration working draft can absorb subsequent saves.
    IF OLD.source = 'configuration' AND OLD.status = 'draft' AND NEW.status = 'draft'
      AND OLD.deployment_id IS NULL AND NEW.deployment_id IS NULL
      AND OLD.items = '[]'::jsonb AND NEW.items = '[]'::jsonb THEN
      RETURN NEW;
    END IF;
    -- Content revisions remain fixed; retrying a content-only build may advance its public baseline.
    IF OLD.source = 'content' AND OLD.status IN ('draft', 'failed') AND NEW.status = OLD.status
      AND NEW.deployment_id IS NOT DISTINCT FROM OLD.deployment_id
      AND OLD.configuration_items = '[]'::jsonb AND NEW.configuration_items = '[]'::jsonb
      AND NEW.items IS NOT DISTINCT FROM OLD.items
      AND NEW.configuration_snapshot IS NOT DISTINCT FROM OLD.configuration_snapshot THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'CMS release inputs are immutable after build; create another release' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER cms_release_inputs_immutable BEFORE UPDATE ON cms_releases FOR EACH ROW EXECUTE FUNCTION cms_release_configuration_immutable();--> statement-breakpoint
-- 反馈处理历史：只追加，禁止 UPDATE / DELETE / TRUNCATE
CREATE OR REPLACE FUNCTION cms_feedback_history_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'CMS feedback history is immutable' USING ERRCODE = '55000';
END;
$$;--> statement-breakpoint
CREATE TRIGGER cms_feedback_history_no_update_delete BEFORE UPDATE OR DELETE ON cms_feedback_history FOR EACH ROW EXECUTE FUNCTION cms_feedback_history_immutable();--> statement-breakpoint
CREATE TRIGGER cms_feedback_history_no_truncate BEFORE TRUNCATE ON cms_feedback_history FOR EACH STATEMENT EXECUTE FUNCTION cms_feedback_history_immutable();--> statement-breakpoint
-- 编辑任务历史：只追加，禁止 UPDATE / DELETE / TRUNCATE
CREATE OR REPLACE FUNCTION cms_editorial_history_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'CMS editorial task history is append-only';
END;
$$;--> statement-breakpoint
CREATE TRIGGER cms_editorial_history_no_update_delete BEFORE UPDATE OR DELETE ON cms_editorial_task_history FOR EACH ROW EXECUTE FUNCTION cms_editorial_history_immutable();--> statement-breakpoint
CREATE TRIGGER cms_editorial_history_no_truncate BEFORE TRUNCATE ON cms_editorial_task_history FOR EACH STATEMENT EXECUTE FUNCTION cms_editorial_history_immutable();--> statement-breakpoint

-- ─── pg_stat_statements：需要 PostgreSQL 启动时配置 shared_preload_libraries；不可用时保留降级能力 ─────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_stat_statements') THEN
    BEGIN
      CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'pg_stat_statements extension unavailable: %', SQLERRM;
    END;
  END IF;
END $$;
--> statement-breakpoint

-- 工作流生命周期账本触发器
CREATE OR REPLACE FUNCTION public.workflow_record_instance_lifecycle()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE ts timestamptz := clock_timestamp(); starting boolean; terminal boolean;
BEGIN
  starting := (TG_OP = 'INSERT' AND NEW.status <> 'draft') OR (TG_OP = 'UPDATE' AND OLD.status IN ('draft','returned') AND NEW.status = 'running');
  terminal := NEW.status IN ('approved','rejected','withdrawn','cancelled');
  IF starting THEN
    NEW.cycle := CASE WHEN TG_OP = 'INSERT' THEN 1 ELSE OLD.cycle + 1 END;
    NEW.submitted_at := coalesce(NEW.submitted_at, ts);
    NEW.completed_at := NULL; NEW.outcome_reason := NULL;
  END IF;
  IF terminal AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status) THEN
    NEW.completed_at := ts;
    NEW.outcome_reason := coalesce(NEW.outcome_reason, CASE NEW.status WHEN 'approved' THEN 'business_approved' WHEN 'rejected' THEN 'business_rejected' ELSE NEW.status::text END);
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'returned' AND NEW.status = 'running' THEN
    NEW.completed_at := NULL; NEW.outcome_reason := NULL;
  END IF;
  RETURN NEW;
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.workflow_append_instance_lifecycle()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE changed boolean; ts timestamptz := clock_timestamp(); previous workflow_instance_status;
BEGIN
  changed := TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM NEW.status;
  IF NOT changed THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' THEN previous := OLD.status; END IF;
  INSERT INTO workflow_instance_transitions(instance_id,cycle,from_status,to_status,occurred_at,actor_id,tenant_id) VALUES(NEW.id,NEW.cycle,previous,NEW.status,ts,NEW.updated_by,NEW.tenant_id);
  IF NEW.cycle > 0 THEN
    INSERT INTO workflow_instance_cycles(instance_id,cycle,submitted_at,tenant_id) VALUES(NEW.id,NEW.cycle,NEW.submitted_at,NEW.tenant_id) ON CONFLICT DO NOTHING;
    IF NEW.status IN ('approved','rejected','withdrawn','cancelled','returned') THEN
      UPDATE workflow_instance_cycles SET completed_at=ts,outcome=NEW.status::text,outcome_reason=NEW.outcome_reason WHERE instance_id=NEW.id AND cycle=NEW.cycle AND completed_at IS NULL;
    END IF;
  END IF;
  RETURN NULL;
END $function$;
--> statement-breakpoint
CREATE TRIGGER workflow_instance_lifecycle_before BEFORE INSERT OR UPDATE OF status ON workflow_instances FOR EACH ROW EXECUTE FUNCTION workflow_record_instance_lifecycle();
--> statement-breakpoint
CREATE TRIGGER workflow_instance_lifecycle_after AFTER INSERT OR UPDATE OF status ON workflow_instances FOR EACH ROW EXECUTE FUNCTION workflow_append_instance_lifecycle();--> statement-breakpoint
CREATE TRIGGER "workflow_definitions_cache_invalidation"
  AFTER INSERT OR UPDATE OR DELETE ON "workflow_definitions"
  FOR EACH ROW EXECUTE FUNCTION notify_cache_invalidate('id');

--> statement-breakpoint
-- Tenant consistency for child tables: derive tenant_id from the owning parent row and reject cross-tenant references.
CREATE OR REPLACE FUNCTION app_security.lookup_tenant_id(parent_table text, parent_key text, key_value text, key_type text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  tenant_result integer;
  affected integer := 0;
BEGIN
  IF parent_table !~ '^[a-z_][a-z0-9_]*$' OR parent_key !~ '^[a-z_][a-z0-9_]*$' THEN
    RAISE EXCEPTION 'invalid tenant parent identifier';
  END IF;
  IF key_type = 'int' THEN
    EXECUTE format('SELECT tenant_id FROM public.%I WHERE %I = $1', parent_table, parent_key) INTO tenant_result USING key_value::integer;
    GET DIAGNOSTICS affected = ROW_COUNT;
  ELSIF key_type = 'uuid' THEN
    EXECUTE format('SELECT tenant_id FROM public.%I WHERE %I = $1', parent_table, parent_key) INTO tenant_result USING key_value::uuid;
    GET DIAGNOSTICS affected = ROW_COUNT;
  ELSIF key_type = 'text' THEN
    EXECUTE format('SELECT tenant_id FROM public.%I WHERE %I::text = $1', parent_table, parent_key) INTO tenant_result USING key_value;
    GET DIAGNOSTICS affected = ROW_COUNT;
  ELSE
    RAISE EXCEPTION 'unknown tenant parent key type % for %', key_type, parent_table;
  END IF;
  IF affected = 0 THEN
    RAISE EXCEPTION 'tenant parent % not found for key %', parent_table, key_value USING ERRCODE = '23503';
  END IF;
  RETURN tenant_result;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_security.lookup_tenant_id(text, text, text, text) FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_security.enforce_child_tenant()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  parent_table text := TG_ARGV[0];
  parent_key text := TG_ARGV[1];
  child_key text := TG_ARGV[2];
  parent_type text := TG_ARGV[3];
  key_text text;
  derived integer;
  ref_tenant integer;
  i integer := 4;
  ref_table text;
  ref_key text;
  ref_child_key text;
  ref_mode text;
  ref_type text;
BEGIN
  key_text := to_jsonb(NEW) ->> child_key;
  IF key_text IS NULL THEN
    -- Nullable parent references are platform/global rows, or tenant rows created without a parent in tenant scope.
    IF app_security.scope() = 'tenant' THEN
      derived := app_security.tenant_id();
    ELSE
      derived := NEW.tenant_id;
    END IF;
  ELSE
    derived := app_security.lookup_tenant_id(parent_table, parent_key, key_text, parent_type);
  END IF;
  IF NEW.tenant_id IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM derived THEN
    RAISE EXCEPTION 'tenant consistency violation on %.%: expected tenant %, got %', TG_TABLE_NAME, child_key, derived, NEW.tenant_id USING ERRCODE = '23514';
  END IF;
  WHILE i + 4 < TG_NARGS LOOP
    ref_table := TG_ARGV[i];
    ref_key := TG_ARGV[i + 1];
    ref_child_key := TG_ARGV[i + 2];
    ref_mode := TG_ARGV[i + 3];
    ref_type := TG_ARGV[i + 4];
    key_text := to_jsonb(NEW) ->> ref_child_key;
    IF key_text IS NOT NULL THEN
      ref_tenant := app_security.lookup_tenant_id(ref_table, ref_key, key_text, ref_type);
      IF ref_mode = 'exact' THEN
        IF ref_tenant IS DISTINCT FROM derived THEN
          RAISE EXCEPTION 'tenant consistency violation on %.% (reference %): expected tenant %, got %', TG_TABLE_NAME, ref_child_key, ref_table, derived, ref_tenant USING ERRCODE = '23514';
        END IF;
      ELSIF ref_mode = 'inherited' THEN
        IF ref_tenant IS NOT NULL AND ref_tenant IS DISTINCT FROM derived THEN
          RAISE EXCEPTION 'tenant consistency violation on %.% (reference %): expected platform or tenant %, got %', TG_TABLE_NAME, ref_child_key, ref_table, derived, ref_tenant USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'unknown tenant consistency mode %', ref_mode;
      END IF;
    END IF;
    i := i + 5;
  END LOOP;
  NEW.tenant_id := derived;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_security.enforce_child_tenant() FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_security.enforce_tenant_references()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  i integer := 0;
  ref_table text;
  ref_key text;
  ref_child_key text;
  ref_mode text;
  ref_type text;
  key_text text;
  ref_tenant integer;
BEGIN
  WHILE i + 4 < TG_NARGS LOOP
    ref_table := TG_ARGV[i];
    ref_key := TG_ARGV[i + 1];
    ref_child_key := TG_ARGV[i + 2];
    ref_mode := TG_ARGV[i + 3];
    ref_type := TG_ARGV[i + 4];
    key_text := to_jsonb(NEW) ->> ref_child_key;
    IF key_text IS NOT NULL THEN
      ref_tenant := app_security.lookup_tenant_id(ref_table, ref_key, key_text, ref_type);
      IF ref_mode = 'exact' THEN
        IF ref_tenant IS DISTINCT FROM NEW.tenant_id THEN
          RAISE EXCEPTION 'tenant consistency violation on %.% (reference %): expected tenant %, got %', TG_TABLE_NAME, ref_child_key, ref_table, NEW.tenant_id, ref_tenant USING ERRCODE = '23514';
        END IF;
      ELSIF ref_mode = 'inherited' THEN
        IF ref_tenant IS NOT NULL AND ref_tenant IS DISTINCT FROM NEW.tenant_id THEN
          RAISE EXCEPTION 'tenant consistency violation on %.% (reference %): expected platform or tenant %, got %', TG_TABLE_NAME, ref_child_key, ref_table, NEW.tenant_id, ref_tenant USING ERRCODE = '23514';
        END IF;
      ELSE
        RAISE EXCEPTION 'unknown tenant consistency mode %', ref_mode;
      END IF;
    END IF;
    i := i + 5;
  END LOOP;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_security.enforce_tenant_references() FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_security.resolve_numbering_counter_tenant()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  rule_tenant integer;
  rule_scope text;
  derived integer;
BEGIN
  SELECT r.tenant_id, COALESCE(v.config ->> 'scope', '')
    INTO rule_tenant, rule_scope
  FROM public.numbering_rules r
  LEFT JOIN public.numbering_versions v ON v.rule_id = r.id AND v.version = r.current_version
  WHERE r.id = NEW.rule_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant parent numbering_rules not found for numbering_counters.rule_id' USING ERRCODE = '23503';
  END IF;
  IF rule_tenant IS NOT NULL THEN
    derived := rule_tenant;
  ELSIF rule_scope = 'global' THEN
    derived := NULL;
  ELSIF app_security.scope() = 'tenant' THEN
    derived := app_security.tenant_id();
  ELSIF app_security.scope() = 'tenantless' THEN
    derived := NULL;
  ELSE
    derived := NEW.tenant_id;
  END IF;
  IF NEW.tenant_id IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM derived THEN
    RAISE EXCEPTION 'tenant consistency violation on numbering_counters.rule_id: expected tenant %, got %', derived, NEW.tenant_id USING ERRCODE = '23514';
  END IF;
  NEW.tenant_id := derived;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_security.resolve_numbering_counter_tenant() FROM PUBLIC;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_security.enforce_oauth2_tenant()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  rec jsonb := to_jsonb(NEW);
  client_tenant integer;
  user_tenant integer;
  family_tenant integer;
  derived integer;
  user_key text := rec ->> 'user_id';
  family_key text;
BEGIN
  client_tenant := app_security.lookup_tenant_id('oauth2_clients', 'client_id', rec ->> 'client_id', 'text');
  IF user_key IS NOT NULL THEN
    user_tenant := app_security.lookup_tenant_id('users', 'id', user_key, 'int');
    derived := user_tenant;
    IF client_tenant IS NOT NULL AND client_tenant IS DISTINCT FROM derived THEN
      RAISE EXCEPTION 'tenant consistency violation on %.client_id: client tenant %, user tenant %', TG_TABLE_NAME, client_tenant, derived USING ERRCODE = '23514';
    END IF;
  ELSE
    derived := client_tenant;
  END IF;
  IF rec ? 'family_id' THEN
    family_key := rec ->> 'family_id';
    IF family_key IS NOT NULL THEN
      family_tenant := app_security.lookup_tenant_id('oauth2_token_families', 'id', family_key, 'text');
      IF family_tenant IS DISTINCT FROM derived THEN
        RAISE EXCEPTION 'tenant consistency violation on %.family_id: expected tenant %, got %', TG_TABLE_NAME, derived, family_tenant USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  IF NEW.tenant_id IS NOT NULL AND NEW.tenant_id IS DISTINCT FROM derived THEN
    RAISE EXCEPTION 'tenant consistency violation on %.tenant_id: expected tenant %, got %', TG_TABLE_NAME, derived, NEW.tenant_id USING ERRCODE = '23514';
  END IF;
  NEW.tenant_id := derived;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_security.enforce_oauth2_tenant() FROM PUBLIC;
--> statement-breakpoint

-- Tenant filters on child tables must stay index-backed under forced RLS.
CREATE INDEX "ai_agents_tenant_idx" ON "public"."ai_agents" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "ai_arena_votes_tenant_idx" ON "public"."ai_arena_votes" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "ai_kb_chunks_tenant_idx" ON "public"."ai_kb_chunks" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "ai_kb_documents_tenant_idx" ON "public"."ai_kb_documents" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "ai_knowledge_bases_tenant_idx" ON "public"."ai_knowledge_bases" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "ai_messages_tenant_idx" ON "public"."ai_messages" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "ai_prompt_template_versions_tenant_idx" ON "public"."ai_prompt_template_versions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "ai_prompt_templates_tenant_idx" ON "public"."ai_prompt_templates" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "ai_shared_conversations_tenant_idx" ON "public"."ai_shared_conversations" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "ai_user_settings_tenant_idx" ON "public"."ai_user_settings" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "analytics_campaign_deliveries_tenant_idx" ON "public"."analytics_campaign_deliveries" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "announcement_reads_tenant_idx" ON "public"."announcement_reads" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "announcement_recipients_tenant_idx" ON "public"."announcement_recipients" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "app_artifacts_tenant_idx" ON "public"."app_artifacts" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "app_webhook_attempts_tenant_idx" ON "public"."app_webhook_attempts" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "async_task_items_tenant_idx" ON "public"."async_task_items" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "chat_conversation_members_tenant_idx" ON "public"."chat_conversation_members" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "chat_custom_emojis_tenant_idx" ON "public"."chat_custom_emojis" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "chat_group_invites_tenant_idx" ON "public"."chat_group_invites" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "chat_group_join_requests_tenant_idx" ON "public"."chat_group_join_requests" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "chat_message_favorites_tenant_idx" ON "public"."chat_message_favorites" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "chat_message_reactions_tenant_idx" ON "public"."chat_message_reactions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "chat_messages_tenant_idx" ON "public"."chat_messages" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "chat_quick_replies_tenant_idx" ON "public"."chat_quick_replies" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "chat_scheduled_messages_tenant_idx" ON "public"."chat_scheduled_messages" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "dict_items_tenant_idx" ON "public"."dict_items" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "directory_sync_conflicts_tenant_idx" ON "public"."directory_sync_conflicts" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "directory_sync_dept_links_tenant_idx" ON "public"."directory_sync_dept_links" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "directory_sync_run_items_tenant_idx" ON "public"."directory_sync_run_items" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "directory_sync_runs_tenant_idx" ON "public"."directory_sync_runs" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "directory_sync_user_links_tenant_idx" ON "public"."directory_sync_user_links" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "drive_collect_submissions_tenant_idx" ON "public"."drive_collect_submissions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "drive_file_versions_tenant_idx" ON "public"."drive_file_versions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "drive_node_profiles_tenant_idx" ON "public"."drive_node_profiles" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "drive_node_renditions_tenant_idx" ON "public"."drive_node_renditions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "drive_node_stars_tenant_idx" ON "public"."drive_node_stars" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "drive_node_subscriptions_tenant_idx" ON "public"."drive_node_subscriptions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "drive_node_tags_tenant_idx" ON "public"."drive_node_tags" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "drive_node_texts_tenant_idx" ON "public"."drive_node_texts" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "drive_recent_access_tenant_idx" ON "public"."drive_recent_access" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "drive_share_access_logs_tenant_idx" ON "public"."drive_share_access_logs" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "drive_space_members_tenant_idx" ON "public"."drive_space_members" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "entity_watch_events_tenant_idx" ON "public"."entity_watch_events" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "error_group_identities_tenant_idx" ON "public"."error_group_identities" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "event_consumer_attempts_tenant_idx" ON "public"."event_consumer_attempts" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "event_consumer_deliveries_tenant_idx" ON "public"."event_consumer_deliveries" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "identity_access_grant_items_tenant_idx" ON "public"."identity_access_grant_items" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "identity_access_request_items_tenant_idx" ON "public"."identity_access_request_items" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "identity_provider_sync_logs_tenant_idx" ON "public"."identity_provider_sync_logs" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "identity_role_versions_tenant_idx" ON "public"."identity_role_versions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "identity_user_permissions_tenant_idx" ON "public"."identity_user_permissions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_alarms_tenant_idx" ON "public"."iot_alarms" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_automation_runs_tenant_idx" ON "public"."iot_automation_runs" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_commands_tenant_idx" ON "public"."iot_commands" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_device_events_tenant_idx" ON "public"."iot_device_events" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_device_group_members_tenant_idx" ON "public"."iot_device_group_members" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_device_logs_tenant_idx" ON "public"."iot_device_logs" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_device_state_tenant_idx" ON "public"."iot_device_state" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_forward_logs_tenant_idx" ON "public"."iot_forward_logs" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_ota_task_devices_tenant_idx" ON "public"."iot_ota_task_devices" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_product_events_tenant_idx" ON "public"."iot_product_events" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_product_properties_tenant_idx" ON "public"."iot_product_properties" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_product_services_tenant_idx" ON "public"."iot_product_services" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_schedule_runs_tenant_idx" ON "public"."iot_schedule_runs" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_telemetry_tenant_idx" ON "public"."iot_telemetry" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "iot_telemetry_hourly_tenant_idx" ON "public"."iot_telemetry_hourly" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "marketing_participations_tenant_idx" ON "public"."marketing_participations" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "marketing_prizes_tenant_idx" ON "public"."marketing_prizes" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "member_checkin_milestone_awards_tenant_idx" ON "public"."member_checkin_milestone_awards" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "member_checkins_tenant_idx" ON "public"."member_checkins" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "member_coupons_tenant_idx" ON "public"."member_coupons" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "member_login_logs_tenant_idx" ON "public"."member_login_logs" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "member_notifications_tenant_idx" ON "public"."member_notifications" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "member_point_accounts_tenant_idx" ON "public"."member_point_accounts" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "member_point_batches_tenant_idx" ON "public"."member_point_batches" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "member_point_transactions_tenant_idx" ON "public"."member_point_transactions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "member_tag_bindings_tenant_idx" ON "public"."member_tag_bindings" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "member_vip_renewals_tenant_idx" ON "public"."member_vip_renewals" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "member_wallet_transactions_tenant_idx" ON "public"."member_wallet_transactions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "member_wallets_tenant_idx" ON "public"."member_wallets" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "numbering_counters_tenant_idx" ON "public"."numbering_counters" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "numbering_versions_tenant_idx" ON "public"."numbering_versions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "oauth2_authorization_codes_tenant_idx" ON "public"."oauth2_authorization_codes" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "oauth2_token_families_tenant_idx" ON "public"."oauth2_token_families" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "oauth2_tokens_tenant_idx" ON "public"."oauth2_tokens" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "oauth2_user_grants_tenant_idx" ON "public"."oauth2_user_grants" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "password_reset_tokens_tenant_idx" ON "public"."password_reset_tokens" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "payment_dispute_replies_tenant_idx" ON "public"."payment_dispute_replies" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "payment_journal_lines_tenant_idx" ON "public"."payment_journal_lines" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "replay_segments_tenant_idx" ON "public"."replay_segments" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "report_dashboard_comments_tenant_idx" ON "public"."report_dashboard_comments" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "report_dashboard_embed_tokens_tenant_idx" ON "public"."report_dashboard_embed_tokens" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "report_dashboard_favorites_tenant_idx" ON "public"."report_dashboard_favorites" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "report_dashboard_shares_tenant_idx" ON "public"."report_dashboard_shares" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "report_dashboard_versions_tenant_idx" ON "public"."report_dashboard_versions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "report_share_access_logs_tenant_idx" ON "public"."report_share_access_logs" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "role_dept_scopes_tenant_idx" ON "public"."role_dept_scopes" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "role_menus_tenant_idx" ON "public"."role_menus" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "rule_list_items_tenant_idx" ON "public"."rule_list_items" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "short_link_clicks_tenant_idx" ON "public"."short_link_clicks" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "short_link_daily_stats_tenant_idx" ON "public"."short_link_daily_stats" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "system_settings_revisions_tenant_idx" ON "public"."system_settings_revisions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "upload_chunks_tenant_idx" ON "public"."upload_chunks" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_ai_configs_tenant_idx" ON "public"."user_ai_configs" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_api_tokens_tenant_idx" ON "public"."user_api_tokens" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_dept_scopes_tenant_idx" ON "public"."user_dept_scopes" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_feedbacks_tenant_idx" ON "public"."user_feedbacks" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_group_members_tenant_idx" ON "public"."user_group_members" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_group_roles_tenant_idx" ON "public"."user_group_roles" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_identity_accounts_tenant_idx" ON "public"."user_identity_accounts" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_menus_tenant_idx" ON "public"."user_menus" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_mfa_factors_tenant_idx" ON "public"."user_mfa_factors" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_oauth_accounts_tenant_idx" ON "public"."user_oauth_accounts" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_positions_tenant_idx" ON "public"."user_positions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_roles_tenant_idx" ON "public"."user_roles" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "user_trusted_devices_tenant_idx" ON "public"."user_trusted_devices" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "wiki_comments_tenant_idx" ON "public"."wiki_comments" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "wiki_doc_favorites_tenant_idx" ON "public"."wiki_doc_favorites" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "wiki_doc_read_receipts_tenant_idx" ON "public"."wiki_doc_read_receipts" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "wiki_doc_subscriptions_tenant_idx" ON "public"."wiki_doc_subscriptions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "wiki_doc_tags_tenant_idx" ON "public"."wiki_doc_tags" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "wiki_doc_versions_tenant_idx" ON "public"."wiki_doc_versions" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "wiki_doc_views_tenant_idx" ON "public"."wiki_doc_views" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "wiki_review_records_tenant_idx" ON "public"."wiki_review_records" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "wiki_space_members_tenant_idx" ON "public"."wiki_space_members" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "workflow_job_effects_tenant_idx" ON "public"."workflow_job_effects" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "workflow_launch_receipts_tenant_idx" ON "public"."workflow_launch_receipts" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "workflow_task_urges_tenant_idx" ON "public"."workflow_task_urges" USING btree ("tenant_id");
--> statement-breakpoint
CREATE INDEX "workflow_tasks_tenant_idx" ON "public"."workflow_tasks" USING btree ("tenant_id");
--> statement-breakpoint

-- Child tenant triggers cover every former tenantChild table except platform-global channel_* children.
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."ai_agents" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."ai_arena_votes" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."ai_kb_chunks" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('ai_knowledge_bases', 'id', 'kb_id', 'int', 'ai_kb_documents', 'id', 'doc_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."ai_kb_documents" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('ai_knowledge_bases', 'id', 'kb_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."ai_knowledge_bases" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."ai_messages" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('ai_conversations', 'id', 'conversation_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."ai_prompt_template_versions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('ai_prompt_templates', 'id', 'template_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."ai_prompt_templates" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."ai_shared_conversations" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('ai_conversations', 'id', 'conversation_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."ai_user_settings" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."analytics_campaign_deliveries" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('analytics_segment_campaigns', 'id', 'campaign_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."announcement_reads" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('announcements', 'id', 'announcement_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."announcement_recipients" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('announcements', 'id', 'announcement_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."app_artifacts" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('managed_files', 'id', 'file_id', 'uuid', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."app_webhook_attempts" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('app_webhook_deliveries', 'id', 'delivery_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."async_task_items" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('async_tasks', 'id', 'task_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."chat_conversation_members" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('chat_conversations', 'id', 'conversation_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."chat_custom_emojis" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."chat_group_invites" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('chat_conversations', 'id', 'conversation_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."chat_group_join_requests" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('chat_conversations', 'id', 'conversation_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int', 'chat_group_invites', 'id', 'invite_id', 'exact', 'int', 'users', 'id', 'handled_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."chat_message_favorites" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('chat_messages', 'id', 'message_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."chat_message_reactions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('chat_messages', 'id', 'message_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."chat_messages" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('chat_conversations', 'id', 'conversation_id', 'int', 'users', 'id', 'sender_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."chat_quick_replies" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."chat_scheduled_messages" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('chat_conversations', 'id', 'conversation_id', 'int', 'users', 'id', 'sender_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."dict_items" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('dicts', 'id', 'dict_id', 'int', 'dict_items', 'id', 'parent_id', 'exact', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."directory_sync_conflicts" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('directory_sync_sources', 'id', 'source_id', 'int', 'directory_sync_runs', 'id', 'run_id', 'exact', 'int', 'users', 'id', 'resolved_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."directory_sync_dept_links" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('directory_sync_sources', 'id', 'source_id', 'int', 'departments', 'id', 'department_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."directory_sync_run_items" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('directory_sync_runs', 'id', 'run_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."directory_sync_runs" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('directory_sync_sources', 'id', 'source_id', 'int', 'users', 'id', 'triggered_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."directory_sync_user_links" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('directory_sync_sources', 'id', 'source_id', 'int', 'users', 'id', 'user_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."drive_collect_submissions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('drive_share_links', 'id', 'share_id', 'int', 'drive_nodes', 'id', 'node_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."drive_file_versions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('drive_nodes', 'id', 'node_id', 'int', 'managed_files', 'id', 'file_id', 'inherited', 'uuid', 'users', 'id', 'author_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."drive_node_profiles" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('drive_nodes', 'id', 'node_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."drive_node_renditions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('drive_nodes', 'id', 'node_id', 'int', 'managed_files', 'id', 'file_id', 'inherited', 'uuid');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."drive_node_stars" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('drive_nodes', 'id', 'node_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."drive_node_subscriptions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('drive_nodes', 'id', 'node_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."drive_node_tags" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('drive_nodes', 'id', 'node_id', 'int', 'drive_tags', 'id', 'tag_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."drive_node_texts" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('drive_nodes', 'id', 'node_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."drive_recent_access" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('drive_nodes', 'id', 'node_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."drive_share_access_logs" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('drive_share_links', 'id', 'share_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."drive_space_members" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('drive_spaces', 'id', 'space_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."entity_watch_events" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('domain_events', 'id', 'event_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."error_group_identities" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('error_groups', 'id', 'group_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."event_consumer_attempts" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('event_consumer_deliveries', 'id', 'delivery_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."event_consumer_deliveries" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('event_outbox', 'id', 'event_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."identity_access_grant_items" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('identity_access_grants', 'id', 'grant_id', 'int', 'users', 'id', 'revoked_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."identity_access_request_items" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('identity_access_requests', 'id', 'request_id', 'int', 'roles', 'id', 'role_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."identity_provider_sync_logs" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('tenant_identity_providers', 'id', 'provider_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."identity_role_versions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('roles', 'id', 'role_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."identity_user_permissions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_alarms" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_devices', 'id', 'device_id', 'int', 'iot_alarm_rules', 'id', 'rule_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_automation_runs" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_automations', 'id', 'automation_id', 'int', 'iot_devices', 'id', 'device_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_commands" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_devices', 'id', 'device_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_device_events" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_devices', 'id', 'device_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_device_group_members" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_device_groups', 'id', 'group_id', 'int', 'iot_devices', 'id', 'device_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_device_logs" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_devices', 'id', 'device_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_device_state" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_devices', 'id', 'device_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_forward_logs" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_forward_rules', 'id', 'rule_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_ota_task_devices" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_devices', 'id', 'device_id', 'int', 'iot_ota_tasks', 'id', 'task_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_product_events" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_products', 'id', 'product_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_product_properties" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_products', 'id', 'product_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_product_services" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_products', 'id', 'product_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_schedule_runs" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_schedules', 'id', 'schedule_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_telemetry" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_devices', 'id', 'device_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."iot_telemetry_hourly" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('iot_devices', 'id', 'device_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."marketing_participations" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('marketing_campaigns', 'id', 'campaign_id', 'int', 'marketing_prizes', 'id', 'prize_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."marketing_prizes" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('marketing_campaigns', 'id', 'campaign_id', 'int', 'coupons', 'id', 'coupon_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_checkin_milestone_awards" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int', 'checkin_milestones', 'id', 'milestone_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_checkins" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_coupons" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int', 'coupons', 'id', 'coupon_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_login_logs" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_notifications" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_point_accounts" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_point_batches" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int', 'member_point_transactions', 'id', 'grant_transaction_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_point_transactions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int', 'users', 'id', 'operator_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_tag_bindings" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int', 'member_tags', 'id', 'tag_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_vip_renewals" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_wallet_transactions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int', 'users', 'id', 'operator_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."member_wallets" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('members', 'id', 'member_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."numbering_counters" FOR EACH ROW EXECUTE FUNCTION app_security.resolve_numbering_counter_tenant();
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."numbering_versions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('numbering_rules', 'id', 'rule_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."oauth2_authorization_codes" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_oauth2_tenant();
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."oauth2_token_families" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_oauth2_tenant();
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."oauth2_tokens" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_oauth2_tenant();
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."oauth2_user_grants" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_oauth2_tenant();
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."password_reset_tokens" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."payment_dispute_replies" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('payment_disputes', 'id', 'dispute_id', 'int', 'users', 'id', 'operator_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."payment_journal_lines" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('payment_journals', 'id', 'journal_id', 'int', 'payment_ledger_accounts', 'id', 'account_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."replay_segments" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('replay_sessions', 'id', 'replay_id', 'text');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."report_dashboard_comments" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('report_dashboards', 'id', 'dashboard_id', 'int', 'report_dashboard_comments', 'id', 'parent_id', 'exact', 'int', 'users', 'id', 'user_id', 'inherited', 'int', 'users', 'id', 'resolved_by', 'inherited', 'int', 'users', 'id', 'deleted_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."report_dashboard_embed_tokens" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('report_dashboards', 'id', 'dashboard_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."report_dashboard_favorites" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('report_dashboards', 'id', 'dashboard_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."report_dashboard_shares" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('report_dashboards', 'id', 'dashboard_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."report_dashboard_versions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('report_dashboards', 'id', 'dashboard_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."report_share_access_logs" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('report_dashboard_shares', 'id', 'share_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."role_dept_scopes" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('roles', 'id', 'role_id', 'int', 'departments', 'id', 'dept_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."role_menus" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('roles', 'id', 'role_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."rule_list_items" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('rule_lists', 'id', 'list_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."short_link_clicks" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('short_links', 'id', 'link_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."short_link_daily_stats" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('short_links', 'id', 'link_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."system_settings_revisions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('system_settings', 'id', 'settings_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."upload_chunks" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('upload_sessions', 'id', 'upload_session_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_ai_configs" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_api_tokens" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int', 'users', 'id', 'created_by', 'inherited', 'int', 'users', 'id', 'updated_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_dept_scopes" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int', 'departments', 'id', 'dept_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_feedbacks" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int', 'users', 'id', 'handled_by', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_group_members" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('user_groups', 'id', 'group_id', 'int', 'users', 'id', 'user_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_group_roles" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('user_groups', 'id', 'group_id', 'int', 'roles', 'id', 'role_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_identity_accounts" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('tenant_identity_providers', 'id', 'provider_id', 'int', 'users', 'id', 'user_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_menus" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_mfa_factors" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_oauth_accounts" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_positions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int', 'positions', 'id', 'position_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_roles" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int', 'roles', 'id', 'role_id', 'exact', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."user_trusted_devices" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('users', 'id', 'user_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."wiki_comments" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('wiki_docs', 'id', 'doc_id', 'int', 'wiki_comments', 'id', 'parent_id', 'exact', 'int', 'users', 'id', 'author_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."wiki_doc_favorites" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('wiki_docs', 'id', 'doc_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."wiki_doc_read_receipts" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('wiki_docs', 'id', 'doc_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."wiki_doc_subscriptions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('wiki_docs', 'id', 'doc_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."wiki_doc_tags" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('wiki_docs', 'id', 'doc_id', 'int', 'wiki_tags', 'id', 'tag_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."wiki_doc_versions" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('wiki_docs', 'id', 'doc_id', 'int', 'users', 'id', 'author_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."wiki_doc_views" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('wiki_docs', 'id', 'doc_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."wiki_review_records" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('wiki_docs', 'id', 'doc_id', 'int', 'users', 'id', 'actor_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."wiki_space_members" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('wiki_spaces', 'id', 'space_id', 'int', 'users', 'id', 'user_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."workflow_job_effects" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('workflow_jobs', 'id', 'job_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."workflow_launch_receipts" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('workflow_instances', 'id', 'instance_id', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."workflow_task_urges" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('workflow_instances', 'id', 'instance_id', 'int', 'workflow_tasks', 'id', 'task_id', 'exact', 'int', 'users', 'id', 'urger_id', 'inherited', 'int', 'users', 'id', 'assignee_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."workflow_tasks" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('workflow_instances', 'id', 'instance_id', 'int', 'users', 'id', 'assignee_id', 'inherited', 'int', 'workflow_approval_slots', 'id', 'slot_id', 'exact', 'int', 'users', 'id', 'original_assignee_id', 'inherited', 'int', 'users', 'id', 'delegated_from_id', 'inherited', 'int', 'workflow_node_activations', 'id', 'activation_id', 'exact', 'text');

-- Root tenant config tables validate optional cross-table references without deriving tenant_id.
CREATE TRIGGER tenant_reference_consistency BEFORE INSERT OR UPDATE OF tenant_id, level_id ON "public"."members" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_tenant_references('member_levels', 'id', 'level_id', 'inherited', 'int');
--> statement-breakpoint
CREATE TRIGGER tenant_reference_consistency BEFORE INSERT OR UPDATE OF tenant_id, coupon_id ON "public"."checkin_milestones" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_tenant_references('coupons', 'id', 'coupon_id', 'inherited', 'int');
--> statement-breakpoint
