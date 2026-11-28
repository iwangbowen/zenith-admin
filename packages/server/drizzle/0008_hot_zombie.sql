CREATE TYPE "public"."analytics_saved_report_visibility" AS ENUM('private', 'team');--> statement-breakpoint
ALTER TABLE "analytics_saved_reports" ADD COLUMN "description" varchar(500);--> statement-breakpoint
ALTER TABLE "analytics_saved_reports" ADD COLUMN "visibility" "analytics_saved_report_visibility" DEFAULT 'team' NOT NULL;