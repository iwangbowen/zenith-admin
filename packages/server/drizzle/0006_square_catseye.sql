ALTER TABLE "command_effects" ADD COLUMN "trace_parent" varchar(128);--> statement-breakpoint
ALTER TABLE "command_effects" ADD COLUMN "trace_state" varchar(1024);--> statement-breakpoint
ALTER TABLE "app_webhook_deliveries" ADD COLUMN "trace_parent" varchar(128);--> statement-breakpoint
ALTER TABLE "app_webhook_deliveries" ADD COLUMN "trace_state" varchar(1024);