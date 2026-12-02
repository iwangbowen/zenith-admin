ALTER TYPE "public"."marketing_grant_status" ADD VALUE 'pending';--> statement-breakpoint
ALTER TYPE "public"."marketing_grant_status" ADD VALUE 'manual';--> statement-breakpoint
ALTER TABLE "marketing_participations" ADD COLUMN "prize_type" "marketing_prize_type";--> statement-breakpoint
ALTER TABLE "marketing_participations" ADD COLUMN "reward_points" integer;--> statement-breakpoint
ALTER TABLE "marketing_participations" ADD COLUMN "reward_coupon_id" integer;