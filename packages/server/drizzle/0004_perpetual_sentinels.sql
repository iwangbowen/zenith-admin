CREATE TYPE "public"."command_effect_status" AS ENUM('pending', 'leased', 'succeeded', 'failed', 'dead');--> statement-breakpoint
CREATE TYPE "public"."command_execution_mode" AS ENUM('sync', 'durable');--> statement-breakpoint
CREATE TYPE "public"."command_status" AS ENUM('pending', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "command_effects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"command_id" uuid NOT NULL,
	"tenant_id" integer,
	"effect_key" varchar(128) NOT NULL,
	"effect_type" varchar(160) NOT NULL,
	"payload_encrypted" text,
	"status" "command_effect_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"next_run_at" timestamp with time zone DEFAULT now(),
	"lease_owner" varchar(128),
	"lease_expires_at" timestamp with time zone,
	"last_error" text,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_effects_command_key_uq" UNIQUE("command_id","effect_key"),
	CONSTRAINT "command_effects_attempts_check" CHECK ("command_effects"."attempts" >= 0 and "command_effects"."max_attempts" >= 1)
);
--> statement-breakpoint
ALTER TABLE "command_effects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "command_payloads" (
	"command_id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" integer,
	"input_encrypted" text,
	"input_bytes" integer DEFAULT 0 NOT NULL,
	"result_encrypted" text,
	"result_bytes" integer DEFAULT 0 NOT NULL,
	"error_encrypted" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "command_payloads_input_bytes_check" CHECK ("command_payloads"."input_bytes" between 0 and 131072),
	CONSTRAINT "command_payloads_result_bytes_check" CHECK ("command_payloads"."result_bytes" between 0 and 131072)
);
--> statement-breakpoint
ALTER TABLE "command_payloads" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "commands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" integer,
	"scope_key" varchar(200) NOT NULL,
	"command_type" varchar(160) NOT NULL,
	"idempotency_key_hash" varchar(64),
	"request_hash" varchar(64) NOT NULL,
	"request_hash_version" integer DEFAULT 1 NOT NULL,
	"execution_mode" "command_execution_mode" NOT NULL,
	"status" "command_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 1 NOT NULL,
	"lease_owner" varchar(128),
	"lease_expires_at" timestamp with time zone,
	"next_run_at" timestamp with time zone,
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
	CONSTRAINT "commands_attempts_check" CHECK ("commands"."attempts" >= 0 and "commands"."max_attempts" >= 1)
);
--> statement-breakpoint
ALTER TABLE "commands" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "command_effects" ADD CONSTRAINT "command_effects_command_id_commands_id_fk" FOREIGN KEY ("command_id") REFERENCES "public"."commands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_effects" ADD CONSTRAINT "command_effects_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_payloads" ADD CONSTRAINT "command_payloads_command_id_commands_id_fk" FOREIGN KEY ("command_id") REFERENCES "public"."commands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "command_payloads" ADD CONSTRAINT "command_payloads_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "command_effects_active_idx" ON "command_effects" USING btree ("status","next_run_at","lease_expires_at") WHERE "command_effects"."status" in ('pending', 'leased');--> statement-breakpoint
CREATE INDEX "command_effects_command_idx" ON "command_effects" USING btree ("command_id");--> statement-breakpoint
CREATE INDEX "command_effects_tenant_id_idx" ON "command_effects" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "command_payloads_tenant_id_idx" ON "command_payloads" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "commands_idempotency_uq" ON "commands" USING btree ("scope_key","command_type","idempotency_key_hash") WHERE "commands"."idempotency_key_hash" is not null;--> statement-breakpoint
CREATE INDEX "commands_active_idx" ON "commands" USING btree ("status","next_run_at","lease_expires_at") WHERE "commands"."status" in ('pending', 'running');--> statement-breakpoint
CREATE INDEX "commands_expires_idx" ON "commands" USING btree ("expires_at") WHERE "commands"."expires_at" is not null;--> statement-breakpoint
CREATE INDEX "commands_scope_created_idx" ON "commands" USING btree ("scope_key","created_at");--> statement-breakpoint
CREATE INDEX "commands_tenant_id_idx" ON "commands" USING btree ("tenant_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "command_effects" AS PERMISSIVE FOR ALL TO "zenith_app", "zenith_readonly" USING (app_security.is_exempt() OR "command_effects"."tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "command_effects"."tenant_id" IS NULL)) WITH CHECK (app_security.is_exempt() OR "command_effects"."tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "command_effects"."tenant_id" IS NULL));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "command_payloads" AS PERMISSIVE FOR ALL TO "zenith_app", "zenith_readonly" USING (app_security.is_exempt() OR "command_payloads"."tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "command_payloads"."tenant_id" IS NULL)) WITH CHECK (app_security.is_exempt() OR "command_payloads"."tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "command_payloads"."tenant_id" IS NULL));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "commands" AS PERMISSIVE FOR ALL TO "zenith_app", "zenith_readonly" USING (app_security.is_exempt() OR "commands"."tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "commands"."tenant_id" IS NULL)) WITH CHECK (app_security.is_exempt() OR "commands"."tenant_id" = app_security.tenant_id() OR (app_security.is_tenantless() AND "commands"."tenant_id" IS NULL));
--> statement-breakpoint
ALTER TABLE "public"."command_effects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."command_payloads" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public"."commands" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
