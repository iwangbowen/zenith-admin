ALTER TABLE "users" DROP CONSTRAINT "users_tenant_email_unique";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_tenant_username_unique";--> statement-breakpoint
ALTER TABLE "tenant_identity_providers" DROP CONSTRAINT "tenant_identity_providers_tenant_code_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "users_tenant_email_lower_unique" ON "users" USING btree ("tenant_id",lower("email")) WHERE "users"."email" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "users_platform_email_lower_unique" ON "users" USING btree (lower("email")) WHERE "users"."tenant_id" is null and "users"."email" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "users_platform_phone_unique" ON "users" USING btree ("phone") WHERE "users"."tenant_id" is null and "users"."phone" is not null;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_tenant_username_unique" UNIQUE NULLS NOT DISTINCT("tenant_id","username");--> statement-breakpoint
ALTER TABLE "tenant_identity_providers" ADD CONSTRAINT "tenant_identity_providers_tenant_code_unique" UNIQUE NULLS NOT DISTINCT("tenant_id","code");