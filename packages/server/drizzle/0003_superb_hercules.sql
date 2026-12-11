DELETE FROM "oauth2_tokens" WHERE "client_id" NOT IN (SELECT "client_id" FROM "oauth2_clients");--> statement-breakpoint
DELETE FROM "oauth2_token_families" WHERE "client_id" NOT IN (SELECT "client_id" FROM "oauth2_clients");--> statement-breakpoint
DELETE FROM "oauth2_user_grants" WHERE "client_id" NOT IN (SELECT "client_id" FROM "oauth2_clients");--> statement-breakpoint
UPDATE "oauth2_tokens" SET "expires_at" = "created_at" + (CASE WHEN "token_type" = 'refresh' THEN interval '30 days' ELSE interval '2 hours' END) WHERE "expires_at" IS NULL;--> statement-breakpoint
UPDATE "rate_plans" SET "is_default" = false WHERE "is_default" = true AND "id" NOT IN (SELECT min("id") FROM "rate_plans" WHERE "is_default" = true);--> statement-breakpoint
ALTER TABLE "oauth2_tokens" ALTER COLUMN "expires_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "short_links" ADD COLUMN "creator_client_id" varchar(64);--> statement-breakpoint
ALTER TABLE "oauth2_token_families" ADD CONSTRAINT "oauth2_token_families_client_id_oauth2_clients_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth2_clients"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth2_tokens" ADD CONSTRAINT "oauth2_tokens_client_id_oauth2_clients_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth2_clients"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth2_user_grants" ADD CONSTRAINT "oauth2_user_grants_client_id_oauth2_clients_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth2_clients"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "rate_plans_single_default_unique" ON "rate_plans" USING btree ("is_default") WHERE is_default = true;--> statement-breakpoint
CREATE INDEX "idx_short_links_creator" ON "short_links" USING btree ("creator_client_id");--> statement-breakpoint
ALTER TABLE "oauth2_clients" ADD CONSTRAINT "oauth2_clients_secret_pair_check" CHECK (("client_secret_hash" IS NULL) = ("client_secret_encrypted" IS NULL)
    AND ("previous_client_secret_hash" IS NULL) = ("previous_client_secret_encrypted" IS NULL)
    AND ("previous_client_secret_hash" IS NULL) = ("previous_secret_expires_at" IS NULL)
    AND (NOT "is_public" OR ("client_secret_hash" IS NULL AND "client_secret_encrypted" IS NULL)));