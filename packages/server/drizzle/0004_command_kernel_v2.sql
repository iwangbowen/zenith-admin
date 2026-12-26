-- Command Kernel v2：不兼容历史命令数据，直接重建命令账本三表与枚举。
ALTER TABLE "public"."async_tasks" DROP COLUMN "command_id";--> statement-breakpoint
DROP TABLE "public"."command_payloads";--> statement-breakpoint
DROP TABLE "public"."command_effects";--> statement-breakpoint
DROP TABLE "public"."commands";--> statement-breakpoint
DROP TYPE "public"."command_effect_status";--> statement-breakpoint
DROP TYPE "public"."command_execution_mode";--> statement-breakpoint
DROP TYPE "public"."command_status";--> statement-breakpoint
CREATE TYPE "public"."command_scope_mode" AS ENUM('tenant', 'platform', 'tenantless', 'system');--> statement-breakpoint
CREATE TYPE "public"."command_execution_mode" AS ENUM('sync', 'durable');--> statement-breakpoint
CREATE TYPE "public"."command_status" AS ENUM('pending', 'succeeded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."command_effect_status" AS ENUM('pending', 'leased', 'succeeded', 'dead');--> statement-breakpoint
CREATE TABLE "commands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" integer,
	"scope_mode" "command_scope_mode" NOT NULL,
	"scope_key" varchar(200) NOT NULL,
	"operation_key" varchar(220) NOT NULL,
	"command_type" varchar(160) NOT NULL,
	"idempotency_key_hash" varchar(64),
	"request_hash" varchar(64) NOT NULL,
	"request_hash_version" integer DEFAULT 1 NOT NULL,
	"execution_mode" "command_execution_mode" NOT NULL,
	"status" "command_status" DEFAULT 'pending' NOT NULL,
	"result_status" integer,
	"result_message" varchar(256),
	"resource_ref" jsonb,
	"last_error" text,
	"correlation_id" varchar(64),
	"expires_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commands_idempotency_key_hash_length" CHECK ("commands"."idempotency_key_hash" is null or length("commands"."idempotency_key_hash") = 64),
	CONSTRAINT "commands_request_hash_length" CHECK (length("commands"."request_hash") = 64),
	CONSTRAINT "commands_scope_mode_tenant_check" CHECK (("commands"."scope_mode" = 'tenant' and "commands"."tenant_id" is not null) or ("commands"."scope_mode" <> 'tenant' and "commands"."tenant_id" is null))
);
--> statement-breakpoint
ALTER TABLE "commands" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "command_results" (
	"command_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" integer,
	"result_encrypted" bytea,
	"result_bytes" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_results_result_bytes_check" CHECK ("command_results"."result_bytes" between 0 and 131072)
);
--> statement-breakpoint
ALTER TABLE "command_results" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "command_effects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"command_id" uuid NOT NULL,
	"tenant_id" integer,
	"effect_key" varchar(128) NOT NULL,
	"effect_type" varchar(160) NOT NULL,
	"payload_encrypted" bytea,
	"retry_policy" varchar(16) DEFAULT 'none' NOT NULL,
	"status" "command_effect_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 1 NOT NULL,
	"next_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_owner" varchar(128),
	"lease_expires_at" timestamp with time zone,
	"last_error" text,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_effects_command_key_uq" UNIQUE("command_id","effect_key"),
	CONSTRAINT "command_effects_attempts_check" CHECK ("command_effects"."attempts" >= 0 and "command_effects"."max_attempts" >= 1),
	CONSTRAINT "command_effects_retry_policy_check" CHECK ("command_effects"."retry_policy" in ('none', 'idempotent')),
	CONSTRAINT "command_effects_retry_policy_attempts_check" CHECK ("command_effects"."retry_policy" = 'idempotent' or "command_effects"."max_attempts" = 1)
);
--> statement-breakpoint
ALTER TABLE "command_effects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."payment_cashier_sessions" ADD COLUMN "command_id" uuid;--> statement-breakpoint
ALTER TABLE "command_effects" ADD CONSTRAINT "command_effects_command_id_commands_id_fk" FOREIGN KEY ("command_id") REFERENCES "public"."commands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_effects" ADD CONSTRAINT "command_effects_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_results" ADD CONSTRAINT "command_results_command_id_commands_id_fk" FOREIGN KEY ("command_id") REFERENCES "public"."commands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_results" ADD CONSTRAINT "command_results_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "commands_idempotency_uq" ON "commands" USING btree ("scope_key","command_type","idempotency_key_hash") WHERE "commands"."idempotency_key_hash" is not null;--> statement-breakpoint
CREATE INDEX "commands_expires_idx" ON "commands" USING btree ("expires_at","id") WHERE "commands"."status" in ('succeeded', 'failed');--> statement-breakpoint
CREATE INDEX "commands_scope_created_idx" ON "commands" USING btree ("scope_key","created_at");--> statement-breakpoint
CREATE INDEX "commands_tenant_id_idx" ON "commands" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "command_results_tenant_id_idx" ON "command_results" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "command_effects_pending_idx" ON "command_effects" USING btree ("next_run_at","id") WHERE "command_effects"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "command_effects_leased_idx" ON "command_effects" USING btree ("lease_expires_at") WHERE "command_effects"."status" = 'leased';--> statement-breakpoint
CREATE INDEX "command_effects_command_idx" ON "command_effects" USING btree ("command_id");--> statement-breakpoint
CREATE INDEX "command_effects_tenant_id_idx" ON "command_effects" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_cashier_sessions_command_id_unique" ON "payment_cashier_sessions" USING btree ("command_id") WHERE "payment_cashier_sessions"."command_id" is not null;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "command_effects" AS PERMISSIVE FOR ALL TO "zenith_app", "zenith_readonly" USING (app_security.is_exempt() OR "command_effects"."tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "command_effects"."tenant_id" IS NULL)) WITH CHECK (app_security.is_exempt() OR "command_effects"."tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "command_effects"."tenant_id" IS NULL));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "command_results" AS PERMISSIVE FOR ALL TO "zenith_app", "zenith_readonly" USING (app_security.is_exempt() OR "command_results"."tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "command_results"."tenant_id" IS NULL)) WITH CHECK (app_security.is_exempt() OR "command_results"."tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "command_results"."tenant_id" IS NULL));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "commands" AS PERMISSIVE FOR ALL TO "zenith_app", "zenith_readonly" USING (app_security.is_exempt() OR "commands"."tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "commands"."tenant_id" IS NULL)) WITH CHECK (app_security.is_exempt() OR "commands"."tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "commands"."tenant_id" IS NULL));--> statement-breakpoint
ALTER TABLE "public"."command_effects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."command_results" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."commands" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
