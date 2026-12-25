-- RLS 策略：所有带 tenant_id 的业务表启用并强制行级安全。
-- 默认策略：tenant 只能访问自身行；tenantless 仅访问平台行（tenant_id IS NULL）；
-- platform / system scope 显式豁免；未设置 scope 时 fail-closed。
-- 继承平台默认值 / 共享资产表：tenant 可额外 SELECT 平台行，写入仍只能落在自身租户。
-- 哨兵值与全局元数据表按各自语义单独定义策略，同样在未设置 scope 时 fail-closed。

ALTER TABLE "public"."departments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."departments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."departments"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."positions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."positions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."positions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."roles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."roles" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."roles"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."roles"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."user_groups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."user_groups" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."user_groups"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."users" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."users" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."users"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."users"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_self_update ON "public"."users"
  FOR UPDATE TO zenith_app
  USING (app_security.scope() = 'tenant' AND "tenant_id" IS NULL AND "id" = app_security.actor_user_id())
  WITH CHECK (app_security.scope() = 'tenant' AND "tenant_id" IS NULL AND "id" = app_security.actor_user_id());
--> statement-breakpoint
ALTER TABLE "public"."business_files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."business_files" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."business_files"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."managed_files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."managed_files" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."managed_files"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."upload_session_bindings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."upload_session_bindings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."upload_session_bindings"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."upload_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."upload_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."upload_sessions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."async_task_subjects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."async_task_subjects" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."async_task_subjects"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."async_tasks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."async_tasks" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."async_tasks"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."export_job_downloads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."export_job_downloads" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."export_job_downloads"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."export_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."export_jobs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."export_jobs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."export_presets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."export_presets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."export_presets"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."system_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."system_settings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."system_settings"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."system_settings"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."impersonation_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."impersonation_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."impersonation_sessions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."login_risk_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."login_risk_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."login_risk_events"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."user_signatures" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."user_signatures" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."user_signatures"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."tenant_identity_providers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."tenant_identity_providers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."tenant_identity_providers"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."identity_access_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."identity_access_grants" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."identity_access_grants"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."identity_access_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."identity_access_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."identity_access_requests"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."identity_access_review_campaigns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."identity_access_review_campaigns" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."identity_access_review_campaigns"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."identity_access_review_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."identity_access_review_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."identity_access_review_items"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."identity_permission_policies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."identity_permission_policies" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."identity_permission_policies"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."identity_permission_policies"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."directory_sync_sources" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."directory_sync_sources" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."directory_sync_sources"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."dicts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."dicts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."dicts"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."dicts"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."dict_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."dict_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."dict_items"
  FOR ALL TO zenith_app, zenith_readonly
  USING (
    app_security.is_exempt()
    OR EXISTS (
      SELECT 1 FROM "public"."dicts" d
      WHERE d.id = "dict_items"."dict_id"
        AND d."tenant_id" = app_security.tenant_id()
    )
    OR (
      app_security.is_tenantless()
      AND EXISTS (
        SELECT 1 FROM "public"."dicts" d
        WHERE d.id = "dict_items"."dict_id" AND d."tenant_id" IS NULL
      )
    )
  )
  WITH CHECK (
    app_security.is_exempt()
    OR EXISTS (
      SELECT 1 FROM "public"."dicts" d
      WHERE d.id = "dict_items"."dict_id"
        AND d."tenant_id" = app_security.tenant_id()
    )
    OR (
      app_security.is_tenantless()
      AND EXISTS (
        SELECT 1 FROM "public"."dicts" d
        WHERE d.id = "dict_items"."dict_id" AND d."tenant_id" IS NULL
      )
    )
  );
CREATE POLICY tenant_isolation_read ON "public"."dict_items"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (
    app_security.is_exempt()
    OR (
      EXISTS (
        SELECT 1 FROM "public"."dicts" d
        WHERE d.id = "dict_items"."dict_id"
          AND d."tenant_id" = app_security.tenant_id()
      )
    )
    OR (
      app_security.scope() = 'tenant'
      AND EXISTS (
        SELECT 1 FROM "public"."dicts" d
        WHERE d.id = "dict_items"."dict_id" AND d."tenant_id" IS NULL
      )
    )
    OR (
      app_security.is_tenantless()
      AND EXISTS (
        SELECT 1 FROM "public"."dicts" d
        WHERE d.id = "dict_items"."dict_id" AND d."tenant_id" IS NULL
      )
    )
  );
--> statement-breakpoint
ALTER TABLE "public"."api_access_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."api_access_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."api_access_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."login_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."login_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."login_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."operation_log_subjects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."operation_log_subjects" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."operation_log_subjects"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."operation_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."operation_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."operation_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."domain_event_subjects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."domain_event_subjects" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."domain_event_subjects"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."domain_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."domain_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."domain_events"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."entity_relation_edges" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."entity_relation_edges" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."entity_relation_edges"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."analytics_daily_rollup" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_daily_rollup" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_daily_rollup"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" = 0))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" = 0));
--> statement-breakpoint
ALTER TABLE "public"."analytics_event_meta" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_event_meta" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_event_meta"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.scope() IN ('tenant', 'tenantless', 'platform', 'system'))
  WITH CHECK (app_security.scope() IN ('tenant', 'tenantless', 'platform', 'system'));
--> statement-breakpoint
ALTER TABLE "public"."analytics_event_overrides" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_event_overrides" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_event_overrides"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."analytics_event_quality_daily" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_event_quality_daily" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_event_quality_daily"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" = 0))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" = 0));
--> statement-breakpoint
ALTER TABLE "public"."analytics_experiments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_experiments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_experiments"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."analytics_identity_map" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_identity_map" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_identity_map"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."analytics_ingest_daily" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_ingest_daily" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_ingest_daily"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" = 0))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" = 0));
--> statement-breakpoint
ALTER TABLE "public"."analytics_ingest_receipts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_ingest_receipts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_ingest_receipts"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" = 0))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" = 0));
--> statement-breakpoint
ALTER TABLE "public"."analytics_ingest_rejection_daily" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_ingest_rejection_daily" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_ingest_rejection_daily"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" = 0))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" = 0));
--> statement-breakpoint
ALTER TABLE "public"."analytics_saved_reports" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_saved_reports" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_saved_reports"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."analytics_segment_campaigns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_segment_campaigns" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_segment_campaigns"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."analytics_segment_members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_segment_members" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_segment_members"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."analytics_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_sessions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."analytics_sites" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_sites" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_sites"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."analytics_user_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_user_profiles" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_user_profiles"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."analytics_user_segments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."analytics_user_segments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."analytics_user_segments"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."error_alert_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."error_alert_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."error_alert_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."error_alert_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."error_alert_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."error_alert_rules"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."error_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."error_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."error_events"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."error_groups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."error_groups" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."error_groups"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."replay_access_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."replay_access_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."replay_access_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."replay_click_points" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."replay_click_points" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."replay_click_points"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."replay_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."replay_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."replay_sessions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."source_maps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."source_maps" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."source_maps"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."user_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."user_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."user_events"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."user_events"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" = app_security.tenant_id() OR ("tenant_id" IS NULL AND properties->>'trustedCms' = 'true'))) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."announcements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."announcements" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."announcements"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_approval_slots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_approval_slots" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_approval_slots"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_attachment_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_attachment_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_attachment_links"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_attachment_uploads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_attachment_uploads" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_attachment_uploads"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_automations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_automations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_automations"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_categories" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_categories"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_comments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_comments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_comments"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_compensation_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_compensation_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_compensation_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_compensations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_compensations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_compensations"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_connector_invocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_connector_invocations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_connector_invocations"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_connectors" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_connectors" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_connectors"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."workflow_connectors"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_decision_executions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_decision_executions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_decision_executions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_definition_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_definition_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_definition_versions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_definitions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_definitions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_definitions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."workflow_definitions"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_delegations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_delegations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_delegations"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_event_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_event_subscriptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_event_subscriptions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."workflow_event_subscriptions"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_forms" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_forms" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_forms"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."workflow_forms"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_instance_cycles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_instance_cycles" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_instance_cycles"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_instance_migrations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_instance_migrations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_instance_migrations"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_instance_transitions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_instance_transitions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_instance_transitions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_instances" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_instances" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_instances"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_job_executions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_job_executions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_job_executions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_jobs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_jobs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_node_activations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_node_activations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_node_activations"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_quick_phrases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_quick_phrases" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_quick_phrases"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_saved_views" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_saved_views" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_saved_views"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_schedules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_schedules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_schedules"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_sign_groups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_sign_groups" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_sign_groups"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_simulation_cases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_simulation_cases" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_simulation_cases"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_task_consults" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_task_consults" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_task_consults"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_task_transfers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_task_transfers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_task_transfers"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_templates"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."workflow_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."workflow_tokens" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."workflow_tokens"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."broadcast_campaigns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."broadcast_campaigns" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."broadcast_campaigns"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."email_send_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."email_send_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."email_send_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."email_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."email_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."email_templates"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."in_app_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."in_app_messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."in_app_messages"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."in_app_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."in_app_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."in_app_templates"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."notification_dispatches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."notification_dispatches" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."notification_dispatches"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."notification_event_overrides" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."notification_event_overrides" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."notification_event_overrides"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."notification_event_overrides"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."notification_outbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."notification_outbox" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."notification_outbox"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."notification_outbox_subjects" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."notification_outbox_subjects" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."notification_outbox_subjects"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."push_send_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."push_send_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."push_send_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."sms_configs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."sms_configs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."sms_configs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."sms_configs"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."sms_send_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."sms_send_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."sms_send_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."sms_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."sms_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."sms_templates"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."sms_templates"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."rule_asset_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."rule_asset_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."rule_asset_versions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."rule_decision_flows" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."rule_decision_flows" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."rule_decision_flows"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."rule_decision_flows"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."rule_decision_table_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."rule_decision_table_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."rule_decision_table_versions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."rule_decision_table_versions"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."rule_decision_tables" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."rule_decision_tables" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."rule_decision_tables"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."rule_decision_tables"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."rule_executions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."rule_executions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."rule_executions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."rule_lists" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."rule_lists" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."rule_lists"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."rule_lists"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."rule_scorecards" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."rule_scorecards" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."rule_scorecards"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."rule_scorecards"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."rule_test_cases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."rule_test_cases" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."rule_test_cases"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."biz_leaves" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."biz_leaves" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."biz_leaves"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."biz_pay_demos" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."biz_pay_demos" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."biz_pay_demos"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."chat_conversations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."chat_conversations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."chat_conversations"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."chat_webhooks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."chat_webhooks" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."chat_webhooks"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."channels" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."channels" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."channels"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."channels"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_apps" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_apps" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_apps"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_attempt_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_attempt_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_attempt_requests"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_cashier_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_cashier_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_cashier_sessions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_channel_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_channel_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_channel_accounts"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_channel_configs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_channel_configs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_channel_configs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_channel_credential_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_channel_credential_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_channel_credential_versions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_contracts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_contracts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_contracts"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_deduct_plans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_deduct_plans" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_deduct_plans"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_disputes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_disputes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_disputes"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_exception_actions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_exception_actions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_exception_actions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_exceptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_exceptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_exceptions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_fee_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_fee_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_fee_rules"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_fund_reservations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_fund_reservations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_fund_reservations"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_intents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_intents" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_intents"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_journals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_journals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_journals"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_ledger_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_ledger_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_ledger_accounts"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_link_redemptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_link_redemptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_link_redemptions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_links"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_method_configs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_method_configs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_method_configs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_notify_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_notify_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_notify_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_orders"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_preauths" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_preauths" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_preauths"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_refunds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_refunds" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_refunds"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_risk_hits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_risk_hits" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_risk_hits"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_risk_reviews" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_risk_reviews" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_risk_reviews"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_risk_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_risk_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_risk_rules"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."payment_risk_rules"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_settlement_batches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_settlement_batches" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_settlement_batches"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_settlement_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_settlement_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_settlement_items"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_sharing_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_sharing_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_sharing_orders"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_sharing_receivers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_sharing_receivers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_sharing_receivers"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_sharing_reversals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_sharing_reversals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_sharing_reversals"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_transfers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_transfers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_transfers"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_bank_matches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_bank_matches" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_bank_matches"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_recon_adjustments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_recon_adjustments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_recon_adjustments"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_recon_case_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_recon_case_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_recon_case_events"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_recon_cases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_recon_cases" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_recon_cases"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_recon_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_recon_runs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_recon_runs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_settlement_payouts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_settlement_payouts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_settlement_payouts"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_statement_entries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_statement_entries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_statement_entries"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_statement_files" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_statement_files" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_statement_files"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_statement_periods" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_statement_periods" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_statement_periods"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."payment_statements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."payment_statements" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."payment_statements"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."ai_conversations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."ai_conversations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."ai_conversations"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."app_webhook_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."app_webhook_deliveries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."app_webhook_deliveries"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."app_webhook_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."app_webhook_subscriptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."app_webhook_subscriptions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."oauth2_clients" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."oauth2_clients" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."oauth2_clients"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."saml_service_providers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."saml_service_providers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."saml_service_providers"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."terminal_recordings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."terminal_recordings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."terminal_recordings"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."terminal_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."terminal_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."terminal_sessions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."coupons" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."coupons" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."coupons"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."coupons"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."members" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."members" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."members"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."monitor_alert_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."monitor_alert_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."monitor_alert_events"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."monitor_alert_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."monitor_alert_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."monitor_alert_rules"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_accounts"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_auto_replies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_auto_replies" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_auto_replies"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_broadcasts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_broadcasts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_broadcasts"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_conditional_menus" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_conditional_menus" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_conditional_menus"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_drafts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_drafts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_drafts"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_fans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_fans" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_fans"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_kf_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_kf_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_kf_accounts"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_kf_routing_configs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_kf_routing_configs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_kf_routing_configs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_kf_session_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_kf_session_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_kf_session_events"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_kf_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_kf_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_kf_sessions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_materials" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_materials" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_materials"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_menus" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_menus" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_menus"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_message_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_message_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_message_templates"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_messages"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_qrcodes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_qrcodes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_qrcodes"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_tags" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_tags" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_tags"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_template_send_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_template_send_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_template_send_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."mp_unmatched_keywords" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."mp_unmatched_keywords" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."mp_unmatched_keywords"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_alert_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_alert_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_alert_rules"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_dashboard_categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_dashboard_categories" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_dashboard_categories"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_dashboard_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_dashboard_subscriptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_dashboard_subscriptions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_dashboards" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_dashboards" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_dashboards"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_dataset_execution_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_dataset_execution_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_dataset_execution_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_datasets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_datasets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_datasets"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_datasources" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_datasources" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_datasources"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_delivery_attempts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_delivery_attempts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_delivery_attempts"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_delivery_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_delivery_runs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_delivery_runs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_folders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_folders" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_folders"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_print_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_print_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_print_templates"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."report_print_templates"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_asset_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_asset_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_asset_templates"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_asset_usage_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_asset_usage_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_asset_usage_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_chatbi_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_chatbi_messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_chatbi_messages"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_chatbi_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_chatbi_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_chatbi_sessions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_deprecation_notices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_deprecation_notices" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_deprecation_notices"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_dq_anomalies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_dq_anomalies" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_dq_anomalies"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_dq_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_dq_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_dq_rules"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_dq_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_dq_runs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_dq_runs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_dq_scores" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_dq_scores" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_dq_scores"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_environment_promotions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_environment_promotions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_environment_promotions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_environments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_environments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_environments"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_fill_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_fill_records" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_fill_records"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_fill_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_fill_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_fill_templates"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_materialization_snapshots" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_materialization_snapshots" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_materialization_snapshots"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_metrics" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_metrics" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_metrics"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_publish_approvals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_publish_approvals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_publish_approvals"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_query_cost_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_query_cost_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_query_cost_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_query_quotas" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_query_quotas" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_query_quotas"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_resource_acls" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_resource_acls" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_resource_acls"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_resource_transfers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_resource_transfers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_resource_transfers"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_sla_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_sla_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_sla_rules"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."report_sla_violations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_sla_violations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."report_sla_violations"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."wiki_docs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."wiki_docs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."wiki_docs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."wiki_search_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."wiki_search_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."wiki_search_logs"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."wiki_spaces" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."wiki_spaces" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."wiki_spaces"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."wiki_tags" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."wiki_tags" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."wiki_tags"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."wiki_tags"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."wiki_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."wiki_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."wiki_templates"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."wiki_templates"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."short_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."short_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."short_links"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."marketing_campaigns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."marketing_campaigns" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."marketing_campaigns"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."iot_alarm_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."iot_alarm_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."iot_alarm_rules"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."iot_automations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."iot_automations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."iot_automations"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."iot_device_groups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."iot_device_groups" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."iot_device_groups"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."iot_device_whitelist" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."iot_device_whitelist" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."iot_device_whitelist"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."iot_devices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."iot_devices" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."iot_devices"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."iot_firmwares" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."iot_firmwares" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."iot_firmwares"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."iot_forward_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."iot_forward_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."iot_forward_rules"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."iot_maintenance_windows" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."iot_maintenance_windows" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."iot_maintenance_windows"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."iot_ota_tasks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."iot_ota_tasks" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."iot_ota_tasks"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."iot_products" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."iot_products" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."iot_products"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."iot_schedules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."iot_schedules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."iot_schedules"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."drive_access_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."drive_access_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."drive_access_requests"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."drive_activities" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."drive_activities" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."drive_activities"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."drive_legal_holds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."drive_legal_holds" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."drive_legal_holds"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."drive_node_comments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."drive_node_comments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."drive_node_comments"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."drive_node_permissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."drive_node_permissions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."drive_node_permissions"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."drive_nodes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."drive_nodes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."drive_nodes"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."drive_open_app_grants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."drive_open_app_grants" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."drive_open_app_grants"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."drive_quota_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."drive_quota_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."drive_quota_requests"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."drive_share_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."drive_share_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."drive_share_links"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."drive_spaces" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."drive_spaces" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."drive_spaces"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."drive_tags" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."drive_tags" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."drive_tags"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."entity_watches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."entity_watches" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."entity_watches"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."numbering_allocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."numbering_allocations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."numbering_allocations"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."numbering_bindings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."numbering_bindings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."numbering_bindings"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."numbering_bindings"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."numbering_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."numbering_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."numbering_rules"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
CREATE POLICY tenant_isolation_read ON "public"."numbering_rules"
  FOR SELECT TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR (app_security.scope() = 'tenant' AND ("tenant_id" IS NULL OR "tenant_id" = app_security.tenant_id())) OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."event_outbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."event_outbox" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "public"."event_outbox"
  FOR ALL TO zenith_app, zenith_readonly
  USING (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL))
  WITH CHECK (app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL));
--> statement-breakpoint
-- 分区表（drive_activities）的初始子分区同样启用 RLS，避免绕过父表直接访问子分区。
DO $$
DECLARE
  p record;
  strict_expr text := 'app_security.is_exempt() OR "tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "tenant_id" IS NULL)';
BEGIN
  FOR p IN
    SELECT c.relname
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
    WHERE i.inhparent = 'public.drive_activities'::regclass
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', p.relname);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', p.relname);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', p.relname);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON public.%I FOR ALL TO zenith_app, zenith_readonly USING (%s) WITH CHECK (%s)',
      p.relname, strict_expr, strict_expr
    );
  END LOOP;
END $$;
--> statement-breakpoint

-- SQL 监控扩展视图与重置函数的运行时授权（扩展在 0002 条件创建）
DO $$
BEGIN
  IF to_regclass('public.pg_stat_statements') IS NOT NULL THEN
    GRANT SELECT ON public.pg_stat_statements TO zenith_app;
    BEGIN
      GRANT SELECT ON public.pg_stat_statements TO zenith_readonly;
    EXCEPTION WHEN undefined_object THEN
      NULL;
    END;
  END IF;
  IF to_regprocedure('public.pg_stat_statements_reset(oid,oid,bigint)') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.pg_stat_statements_reset(oid, oid, bigint) TO zenith_app;
  END IF;
END $$;
