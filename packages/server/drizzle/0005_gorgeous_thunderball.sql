ALTER TYPE "public"."mp_broadcast_status" ADD VALUE 'sending' BEFORE 'sent';--> statement-breakpoint
ALTER TYPE "public"."mp_template_send_status" ADD VALUE 'pending' BEFORE 'success';--> statement-breakpoint
ALTER TABLE "mp_accounts" DROP CONSTRAINT "mp_accounts_app_id_unique";--> statement-breakpoint
DROP INDEX "mp_qrcodes_account_scene_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "mp_accounts_tenant_appid_uq" ON "mp_accounts" USING btree (coalesce("tenant_id", 0),"app_id");--> statement-breakpoint
CREATE UNIQUE INDEX "mp_accounts_tenant_default_uq" ON "mp_accounts" USING btree (coalesce("tenant_id", 0)) WHERE "mp_accounts"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "mp_auto_replies_singleton_uq" ON "mp_auto_replies" USING btree ("account_id","reply_type") WHERE "mp_auto_replies"."reply_type" in ('subscribe', 'default');--> statement-breakpoint
CREATE UNIQUE INDEX "mp_qrcodes_account_scene_uq" ON "mp_qrcodes" USING btree ("account_id","scene_str");