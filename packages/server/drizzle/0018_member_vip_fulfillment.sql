ALTER TABLE "payment_orders" ADD COLUMN "member_vip_terms" jsonb;--> statement-breakpoint
ALTER TABLE "member_vip_renewals" ADD COLUMN "paid_at" timestamp with time zone NOT NULL;--> statement-breakpoint
ALTER TABLE "member_vip_renewals" ADD COLUMN "period" varchar(16) NOT NULL;--> statement-breakpoint
ALTER TABLE "member_vip_renewals" ADD COLUMN "custom_days" integer;--> statement-breakpoint
ALTER TABLE "member_vip_renewals" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member_wallet_transactions" ADD COLUMN "subsidy_amount" integer;