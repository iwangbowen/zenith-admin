ALTER TABLE "system_scheduler_nodes" ADD COLUMN "registry_hash" varchar(64);--> statement-breakpoint
ALTER TABLE "system_scheduler_nodes" ADD COLUMN "registry_modules" jsonb;--> statement-breakpoint
ALTER TABLE "system_scheduler_nodes" ADD COLUMN "draining_at" timestamp with time zone;