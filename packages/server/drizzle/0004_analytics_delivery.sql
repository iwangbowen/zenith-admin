CREATE TYPE "public"."analytics_campaign_delivery_status" AS ENUM('pending', 'queued', 'sent', 'failed', 'skipped');--> statement-breakpoint
CREATE TABLE "analytics_campaign_deliveries" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "analytics_campaign_deliveries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"campaign_id" integer NOT NULL,
	"distinct_id" varchar(64) NOT NULL,
	"identity_type" "analytics_identity_type" NOT NULL,
	"user_id" integer,
	"member_id" integer,
	"outbox_id" integer,
	"status" "analytics_campaign_delivery_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"reason" varchar(256),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "analytics_experiments" ADD COLUMN "activated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "analytics_experiments" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "analytics_segment_campaigns" ADD COLUMN "rule_version" integer;--> statement-breakpoint
ALTER TABLE "analytics_segment_campaigns" ADD COLUMN "snapshot_version" integer;--> statement-breakpoint
ALTER TABLE "analytics_segment_campaigns" ADD COLUMN "active_task_id" integer;--> statement-breakpoint
ALTER TABLE "error_alert_logs" ADD COLUMN "outbox_id" integer;--> statement-breakpoint
ALTER TABLE "error_alert_logs" ADD COLUMN "dispatch_status" varchar(16) DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "error_alert_logs" ADD COLUMN "dispatch_error" varchar(500);--> statement-breakpoint
ALTER TABLE "analytics_campaign_deliveries" ADD CONSTRAINT "analytics_campaign_deliveries_campaign_id_analytics_segment_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."analytics_segment_campaigns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "analytics_campaign_deliveries_recipient_uq" ON "analytics_campaign_deliveries" USING btree ("campaign_id","distinct_id");--> statement-breakpoint
CREATE INDEX "analytics_campaign_deliveries_status_idx" ON "analytics_campaign_deliveries" USING btree ("campaign_id","status","id");