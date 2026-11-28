ALTER TABLE "user_events" ADD COLUMN "site_id" integer;--> statement-breakpoint
ALTER TABLE "user_events" ADD CONSTRAINT "user_events_site_id_analytics_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."analytics_sites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_events_site_received_idx" ON "user_events" USING btree ("site_id","received_at");