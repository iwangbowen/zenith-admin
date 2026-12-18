ALTER TABLE "cms_deployments" ADD COLUMN "content_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "cms_deployments" ADD COLUMN "config_generation_id" integer;