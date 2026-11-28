DROP INDEX "analytics_sessions_sid_uq";--> statement-breakpoint
ALTER TABLE "analytics_sessions" ADD COLUMN "first_event_id" integer;--> statement-breakpoint
ALTER TABLE "analytics_sessions" ADD COLUMN "last_event_id" integer;--> statement-breakpoint
ALTER TABLE "analytics_user_segments" ADD COLUMN "rule_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "analytics_user_segments" ADD COLUMN "snapshot_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "analytics_user_segments" ADD COLUMN "snapshot_rule_version" integer;--> statement-breakpoint
ALTER TABLE "replay_sessions" ADD COLUMN "final_seq" integer;--> statement-breakpoint
ALTER TABLE "user_events" ADD COLUMN "received_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
CREATE INDEX "user_events_tenant_distinct_created_idx" ON "user_events" USING btree ("tenant_id","distinct_id","created_at","id");--> statement-breakpoint
CREATE INDEX "user_events_tenant_app_received_idx" ON "user_events" USING btree ("tenant_id","app_id","received_at");--> statement-breakpoint
ALTER TABLE "analytics_sessions" ADD CONSTRAINT "analytics_sessions_tenant_sid_unique" UNIQUE NULLS NOT DISTINCT("tenant_id","session_id");