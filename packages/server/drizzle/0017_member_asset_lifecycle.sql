CREATE TABLE "member_point_batches" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "member_point_batches_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"member_id" integer NOT NULL,
	"grant_transaction_id" integer NOT NULL,
	"remaining" integer NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_point_batches_grant_uq" UNIQUE("grant_transaction_id"),
	CONSTRAINT "member_point_batches_remaining_check" CHECK ("member_point_batches"."remaining" >= 0)
);
--> statement-breakpoint
ALTER TABLE "member_coupons" DROP CONSTRAINT "member_coupons_coupon_id_coupons_id_fk";
--> statement-breakpoint
ALTER TABLE "member_coupons" ALTER COLUMN "status" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "member_coupons" ALTER COLUMN "status" SET DEFAULT 'unused'::text;--> statement-breakpoint
DROP TYPE "public"."member_coupon_status";--> statement-breakpoint
CREATE TYPE "public"."member_coupon_status" AS ENUM('unused', 'used', 'expired', 'reserved', 'revoked');--> statement-breakpoint
ALTER TABLE "member_coupons" ALTER COLUMN "status" SET DEFAULT 'unused'::"public"."member_coupon_status";--> statement-breakpoint
ALTER TABLE "member_coupons" ALTER COLUMN "status" SET DATA TYPE "public"."member_coupon_status" USING "status"::"public"."member_coupon_status";--> statement-breakpoint
ALTER TABLE "member_coupons" ADD COLUMN "valid_from" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member_coupons" ADD COLUMN "terms" jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "member_coupons" ADD COLUMN "source_type" varchar(64);--> statement-breakpoint
ALTER TABLE "member_coupons" ADD COLUMN "source_id" varchar(128);--> statement-breakpoint
ALTER TABLE "member_coupons" ADD COLUMN "reserved_order_no" varchar(64);--> statement-breakpoint
ALTER TABLE "member_point_transactions" ADD COLUMN "allocations" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "deactivation_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member_point_batches" ADD CONSTRAINT "member_point_batches_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_point_batches" ADD CONSTRAINT "member_point_batches_grant_transaction_id_member_point_transactions_id_fk" FOREIGN KEY ("grant_transaction_id") REFERENCES "public"."member_point_transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_point_batches_fefo_idx" ON "member_point_batches" USING btree ("member_id","expires_at","id") WHERE "member_point_batches"."remaining" > 0;--> statement-breakpoint
CREATE INDEX "member_point_batches_expiry_idx" ON "member_point_batches" USING btree ("expires_at","member_id") WHERE "member_point_batches"."remaining" > 0 and "member_point_batches"."expires_at" is not null;--> statement-breakpoint
ALTER TABLE "member_coupons" ADD CONSTRAINT "member_coupons_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "member_coupons_source_uq" ON "member_coupons" USING btree ("member_id","source_type","source_id") WHERE "member_coupons"."source_type" is not null and "member_coupons"."source_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "member_coupons_reserved_order_uq" ON "member_coupons" USING btree ("reserved_order_no") WHERE "member_coupons"."reserved_order_no" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "member_point_tx_source_uq" ON "member_point_transactions" USING btree ("member_id","type","biz_type","biz_id") WHERE "member_point_transactions"."biz_type" is not null and "member_point_transactions"."biz_id" is not null;--> statement-breakpoint
CREATE INDEX "members_deactivation_pending_idx" ON "members" USING btree ("deactivation_requested_at") WHERE "members"."deactivation_requested_at" is not null and "members"."deleted_at" is null;--> statement-breakpoint
ALTER TABLE "member_coupons" ADD CONSTRAINT "member_coupons_reservation_check" CHECK (("member_coupons"."status" = 'reserved') = ("member_coupons"."reserved_order_no" is not null));