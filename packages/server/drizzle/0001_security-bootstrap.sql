-- 安全基座：RLS 上下文函数、运行时角色授权与基础设施 schema。
-- 角色登录账号由部署 bootstrap 创建（zenith_owner / zenith_app / zenith_admin），
-- 这里只做权限收口与最小必要授权；zenith_readonly 为 NOLOGIN 权限角色可自动维护。

CREATE SCHEMA IF NOT EXISTS app_security;

CREATE OR REPLACE FUNCTION app_security.tenant_id() RETURNS integer
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.tenant_id', true), '')::integer
$$;

-- 已认证账号 ID：仅用于租户视角下平台账号读取/更新自身平台行（如个人资料、偏好、密码）。
CREATE OR REPLACE FUNCTION app_security.actor_user_id() RETURNS integer
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT NULLIF(current_setting('app.actor_user_id', true), '')::integer
$$;

CREATE OR REPLACE FUNCTION app_security.scope() RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT COALESCE(NULLIF(current_setting('app.tenant_scope', true), ''), 'none')
$$;

CREATE OR REPLACE FUNCTION app_security.is_exempt() RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT app_security.scope() IN ('platform', 'system')
$$;

CREATE OR REPLACE FUNCTION app_security.is_tenantless() RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT app_security.scope() = 'tenantless'
$$;

REVOKE ALL ON SCHEMA app_security FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_security FROM PUBLIC;

-- 只读执行角色：用户手写 SQL（数据库管理控制台 / 导出 / 报表数据集）的最小权限。
-- 无 CREATEROLE 权限的部署会跳过创建（不阻断迁移），服务端降级为白名单 + READ ONLY 事务。
DO $$
DECLARE
  r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zenith_readonly') THEN
    BEGIN
      EXECUTE 'CREATE ROLE zenith_readonly NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS';
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE WARNING 'zenith_readonly 角色未创建：当前用户缺少 CREATEROLE，数据库控制台将退化为仅白名单+只读事务防护';
      RETURN;
    END;
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO zenith_readonly', current_database());

  FOR r IN
    SELECT nspname FROM pg_namespace
    WHERE nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
      AND nspname NOT LIKE 'pg_temp_%' AND nspname NOT LIKE 'pg_toast_temp_%'
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO zenith_readonly', r.nspname);
    EXECUTE format('GRANT SELECT ON ALL TABLES IN SCHEMA %I TO zenith_readonly', r.nspname);
    EXECUTE format('GRANT SELECT ON ALL SEQUENCES IN SCHEMA %I TO zenith_readonly', r.nspname);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT ON TABLES TO zenith_readonly', r.nspname);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT ON SEQUENCES TO zenith_readonly', r.nspname);
  END LOOP;

  EXECUTE 'ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO zenith_readonly';
  EXECUTE 'ALTER DEFAULT PRIVILEGES GRANT SELECT ON SEQUENCES TO zenith_readonly';

  BEGIN
    EXECUTE format('GRANT zenith_readonly TO %I', current_user);
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    EXECUTE 'REVOKE pg_read_server_files, pg_write_server_files, pg_execute_server_program FROM zenith_readonly';
  EXCEPTION WHEN undefined_object THEN
    NULL;
  END;
END $$;
--> statement-breakpoint

-- 业务运行时角色必须存在且无 RLS 绕过能力；缺失时让迁移快速失败，避免上线后才发现隔离失效。
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zenith_app') THEN
    RAISE EXCEPTION '缺少数据库角色 zenith_app，请先执行部署角色 bootstrap';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zenith_app' AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'zenith_app 不得拥有 SUPERUSER 或 BYPASSRLS 属性';
  END IF;
END $$;
--> statement-breakpoint

-- 基础设施 schema：不启用 RLS，由运行时角色按需访问（pg-boss / Mastra 首次初始化需要建对象）。
CREATE SCHEMA IF NOT EXISTS pgboss;
CREATE SCHEMA IF NOT EXISTS mastra;
--> statement-breakpoint

DO $$
DECLARE
  r record;
BEGIN
  -- 业务公共 schema 与安全 schema
  EXECUTE format('GRANT CONNECT, CREATE ON DATABASE %I TO zenith_app', current_database());
  REVOKE CREATE ON SCHEMA public FROM PUBLIC;
  -- 动态分区维护（IoT / 网盘日志）与 CMS 生成 schema 需要应用在受控路径执行 DDL；
  -- 业务表均归 zenith_owner 所有，应用不能 ALTER/DROP 既有业务表。
  GRANT USAGE, CREATE ON SCHEMA public TO zenith_app;
  GRANT USAGE ON SCHEMA app_security TO zenith_app;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_security TO zenith_app;
  BEGIN
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_security TO zenith_readonly;
  EXCEPTION WHEN undefined_object THEN
    RAISE WARNING 'zenith_readonly 不存在，跳过 app_security 函数执行授权';
  END;

  -- 基础设施 schema 不给 PUBLIC，只给运行时角色
  GRANT USAGE, CREATE ON SCHEMA pgboss TO zenith_app;
  GRANT USAGE, CREATE ON SCHEMA mastra TO zenith_app;

  -- 现有表 / 序列最小 DML 授权
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO zenith_app;
  GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO zenith_app;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO zenith_app;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO zenith_app;

  -- 数据库只读角色可供数据库管理台在事务内 SET LOCAL ROLE 切换
  BEGIN
    EXECUTE 'GRANT zenith_readonly TO zenith_app';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- SQL 监控 / 数据库管理台查看全局 pg_stat_activity 等统计
  BEGIN
    EXECUTE 'GRANT pg_read_all_stats TO zenith_app';
  EXCEPTION WHEN undefined_object OR insufficient_privilege THEN
    RAISE WARNING '无法授予 pg_read_all_stats，SQL 监控可能只能看到 zenith_app 自身会话';
  END;
END $$;
--> statement-breakpoint

-- 迁移角色也需要能切换只读角色（本地开发/启动迁移仍由 owner 执行时）。
DO $$
BEGIN
  IF current_user <> 'zenith_app' THEN
    BEGIN
      EXECUTE format('GRANT zenith_readonly TO %I', current_user);
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END IF;
END $$;
