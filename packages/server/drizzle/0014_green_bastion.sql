ALTER TYPE "public"."payment_exception_status" ADD VALUE 'suspended' BEFORE 'resolved';--> statement-breakpoint
CREATE TABLE "payment_exception_actions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payment_exception_actions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"exception_id" integer NOT NULL,
	"action" varchar(24) NOT NULL,
	"remark" varchar(500) NOT NULL,
	"result" varchar(512) NOT NULL,
	"operator_id" integer,
	"tenant_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payment_channel_configs" ADD COLUMN "wechat_public_key_id" varchar(128);--> statement-breakpoint
ALTER TABLE "payment_channel_configs" ADD COLUMN "wechat_public_key" text;--> statement-breakpoint
ALTER TABLE "payment_channel_configs" ADD COLUMN "wechat_complaints_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD COLUMN "channel_config_id" integer;--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD COLUMN "channel_account_id" integer;--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD COLUMN "provider_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_exceptions" ADD COLUMN "assigned_to" integer;--> statement-breakpoint
ALTER TABLE "payment_exceptions" ADD COLUMN "due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_exception_actions" ADD CONSTRAINT "payment_exception_actions_exception_id_payment_exceptions_id_fk" FOREIGN KEY ("exception_id") REFERENCES "public"."payment_exceptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_exception_actions" ADD CONSTRAINT "payment_exception_actions_operator_id_users_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_exception_actions" ADD CONSTRAINT "payment_exception_actions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_exception_actions_parent_idx" ON "payment_exception_actions" USING btree ("exception_id","id");--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD CONSTRAINT "payment_disputes_channel_config_id_payment_channel_configs_id_fk" FOREIGN KEY ("channel_config_id") REFERENCES "public"."payment_channel_configs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD CONSTRAINT "payment_disputes_channel_account_id_payment_channel_accounts_id_fk" FOREIGN KEY ("channel_account_id") REFERENCES "public"."payment_channel_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_exceptions" ADD CONSTRAINT "payment_exceptions_assigned_to_users_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_disputes" ADD CONSTRAINT "payment_disputes_account_provider_id_uq" UNIQUE("channel_account_id","channel_dispute_no");