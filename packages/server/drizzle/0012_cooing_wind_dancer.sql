ALTER TABLE "cms_deployment_retention_policies" ALTER COLUMN "retain_days" SET DEFAULT 3;--> statement-breakpoint
ALTER TABLE "cms_deployment_retention_policies" ALTER COLUMN "failed_retain_days" SET DEFAULT 1;--> statement-breakpoint
ALTER TABLE "cms_deployment_retention_policies" ADD COLUMN "max_generations" integer DEFAULT 20 NOT NULL;--> statement-breakpoint
UPDATE "cms_deployment_retention_policies" SET "retain_days" = 3 WHERE "retain_days" = 30;--> statement-breakpoint
UPDATE "cms_deployment_retention_policies" SET "failed_retain_days" = 1 WHERE "failed_retain_days" = 7;