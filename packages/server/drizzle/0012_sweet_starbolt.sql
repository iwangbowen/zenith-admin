CREATE TABLE "payment_intents" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payment_intents_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"payment_no" uuid DEFAULT gen_random_uuid() NOT NULL,
	"app_id" integer NOT NULL,
	"environment" "payment_channel_environment" NOT NULL,
	"kind" varchar(16) NOT NULL,
	"biz_type" varchar(64) NOT NULL,
	"biz_id" varchar(128) NOT NULL,
	"receivable_key" varchar(256) NOT NULL,
	"amount" integer NOT NULL,
	"currency" varchar(8) NOT NULL,
	"cancelled_at" timestamp with time zone,
	"tenant_id" integer,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_intents_payment_no_uq" UNIQUE("payment_no"),
	CONSTRAINT "payment_intents_positive_amount" CHECK ("payment_intents"."amount" > 0)
);
--> statement-breakpoint
DROP INDEX "payment_orders_active_biz_uq";--> statement-breakpoint
ALTER TABLE "payment_orders" ADD COLUMN "intent_id" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_orders" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_orders" ADD COLUMN "pay_params" jsonb;--> statement-breakpoint
ALTER TABLE "payment_orders" ADD COLUMN "exceptional_payment" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_orders" ADD COLUMN "superseded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_app_id_payment_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."payment_apps"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_intents_business_uq" ON "payment_intents" USING btree (coalesce("tenant_id", 0),"app_id","environment","kind","biz_type","receivable_key","currency");--> statement-breakpoint
ALTER TABLE "payment_orders" ADD CONSTRAINT "payment_orders_intent_id_payment_intents_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."payment_intents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_orders_intent_idx" ON "payment_orders" USING btree ("intent_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_orders_active_attempt_uq" ON "payment_orders" USING btree ("intent_id") WHERE "payment_orders"."status" in ('pending', 'paying', 'unknown');--> statement-breakpoint
CREATE UNIQUE INDEX "payment_orders_fulfilled_intent_uq" ON "payment_orders" USING btree ("intent_id") WHERE "payment_orders"."paid_at" is not null and "payment_orders"."exceptional_payment" = false;