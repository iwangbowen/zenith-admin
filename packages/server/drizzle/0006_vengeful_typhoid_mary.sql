CREATE TYPE "public"."analytics_ingest_receipt_status" AS ENUM('duplicate', 'rejected');--> statement-breakpoint
CREATE TABLE "analytics_ingest_daily" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "analytics_ingest_daily_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"tenant_id" integer DEFAULT 0 NOT NULL,
	"stat_date" date NOT NULL,
	"site_id" integer,
	"app_id" varchar(64) DEFAULT 'admin' NOT NULL,
	"environment" varchar(32) DEFAULT 'production' NOT NULL,
	"source" "analytics_event_source" DEFAULT 'web_admin' NOT NULL,
	"is_test" boolean DEFAULT false NOT NULL,
	"received" bigint DEFAULT 0 NOT NULL,
	"inserted" bigint DEFAULT 0 NOT NULL,
	"duplicate" bigint DEFAULT 0 NOT NULL,
	"rejected" bigint DEFAULT 0 NOT NULL,
	"latency_count" bigint DEFAULT 0 NOT NULL,
	"latency_sum_ms" bigint DEFAULT 0 NOT NULL,
	"latency_max_ms" integer DEFAULT 0 NOT NULL,
	"last_received_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analytics_ingest_daily_uq" UNIQUE NULLS NOT DISTINCT("tenant_id","stat_date","site_id","app_id","environment","source","is_test")
);
--> statement-breakpoint
CREATE TABLE "analytics_ingest_receipts" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "analytics_ingest_receipts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"tenant_id" integer DEFAULT 0 NOT NULL,
	"event_id" uuid NOT NULL,
	"status" "analytics_ingest_receipt_status" NOT NULL,
	"reason" varchar(128),
	"event_name" varchar(128),
	"site_id" integer,
	"app_id" varchar(64) DEFAULT 'admin' NOT NULL,
	"environment" varchar(32) DEFAULT 'production' NOT NULL,
	"source" "analytics_event_source" DEFAULT 'web_admin' NOT NULL,
	"sdk_version" varchar(32),
	"is_test" boolean DEFAULT false NOT NULL,
	"client_timestamp" timestamp with time zone,
	"latency_ms" integer,
	"attempts" integer DEFAULT 1 NOT NULL,
	"first_received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analytics_ingest_receipts_event_uq" UNIQUE("tenant_id","event_id")
);
--> statement-breakpoint
CREATE TABLE "analytics_ingest_rejection_daily" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "analytics_ingest_rejection_daily_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"tenant_id" integer DEFAULT 0 NOT NULL,
	"stat_date" date NOT NULL,
	"site_id" integer,
	"app_id" varchar(64) DEFAULT 'admin' NOT NULL,
	"environment" varchar(32) DEFAULT 'production' NOT NULL,
	"source" "analytics_event_source" DEFAULT 'web_admin' NOT NULL,
	"is_test" boolean DEFAULT false NOT NULL,
	"reason" varchar(128) NOT NULL,
	"count" bigint DEFAULT 0 NOT NULL,
	"last_received_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analytics_ingest_rejection_daily_uq" UNIQUE NULLS NOT DISTINCT("tenant_id","stat_date","site_id","app_id","environment","source","is_test","reason")
);
--> statement-breakpoint
ALTER TABLE "analytics_sessions" ADD COLUMN "is_test" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "user_events" ADD COLUMN "is_test" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "analytics_ingest_daily" ADD CONSTRAINT "analytics_ingest_daily_site_id_analytics_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."analytics_sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_ingest_receipts" ADD CONSTRAINT "analytics_ingest_receipts_site_id_analytics_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."analytics_sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_ingest_rejection_daily" ADD CONSTRAINT "analytics_ingest_rejection_daily_site_id_analytics_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."analytics_sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "analytics_ingest_daily_date_idx" ON "analytics_ingest_daily" USING btree ("stat_date");--> statement-breakpoint
CREATE INDEX "analytics_ingest_daily_tenant_date_idx" ON "analytics_ingest_daily" USING btree ("tenant_id","stat_date");--> statement-breakpoint
CREATE INDEX "analytics_ingest_receipts_last_received_idx" ON "analytics_ingest_receipts" USING btree ("last_received_at");--> statement-breakpoint
CREATE INDEX "analytics_ingest_receipts_status_idx" ON "analytics_ingest_receipts" USING btree ("status","last_received_at");--> statement-breakpoint
CREATE INDEX "analytics_ingest_receipts_tenant_idx" ON "analytics_ingest_receipts" USING btree ("tenant_id","last_received_at");--> statement-breakpoint
CREATE INDEX "analytics_ingest_rejection_daily_date_idx" ON "analytics_ingest_rejection_daily" USING btree ("stat_date");--> statement-breakpoint
CREATE INDEX "user_events_tenant_test_created_idx" ON "user_events" USING btree ("tenant_id","is_test","created_at");