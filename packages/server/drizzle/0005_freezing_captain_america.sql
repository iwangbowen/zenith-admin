CREATE TYPE "public"."cron_missed_policy" AS ENUM('skip', 'once');--> statement-breakpoint
CREATE TYPE "public"."cron_schedule_precision" AS ENUM('minute', 'second');--> statement-breakpoint
ALTER TABLE "cron_jobs" ADD COLUMN "missed_policy" "cron_missed_policy" DEFAULT 'skip' NOT NULL;--> statement-breakpoint
ALTER TABLE "cron_jobs" ADD COLUMN "schedule_precision" "cron_schedule_precision" DEFAULT 'minute' NOT NULL;