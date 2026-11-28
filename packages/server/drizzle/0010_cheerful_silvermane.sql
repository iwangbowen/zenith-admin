CREATE TYPE "public"."analytics_segment_source_type" AS ENUM('rule', 'funnel', 'retention');--> statement-breakpoint
ALTER TABLE "analytics_campaign_deliveries" ADD COLUMN "sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "analytics_segment_campaigns" ADD COLUMN "conversion_event" varchar(128);--> statement-breakpoint
ALTER TABLE "analytics_segment_campaigns" ADD COLUMN "attribution_window_hours" integer DEFAULT 168 NOT NULL;--> statement-breakpoint
ALTER TABLE "analytics_user_segments" ADD COLUMN "source_type" "analytics_segment_source_type" DEFAULT 'rule' NOT NULL;--> statement-breakpoint
ALTER TABLE "analytics_user_segments" ADD COLUMN "source_config" jsonb;--> statement-breakpoint
ALTER TABLE "analytics_user_segments" ADD COLUMN "frozen_at" timestamp with time zone;