ALTER TABLE "login_logs" ADD COLUMN "auth_protocol" varchar(16);--> statement-breakpoint
ALTER TABLE "login_logs" ADD COLUMN "identity_provider_id" integer;--> statement-breakpoint
ALTER TABLE "login_logs" ADD COLUMN "identity_provider_name" varchar(100);--> statement-breakpoint
ALTER TABLE "login_logs" ADD COLUMN "external_subject" varchar(256);--> statement-breakpoint
ALTER TABLE "login_logs" ADD COLUMN "idp_session_index" varchar(256);--> statement-breakpoint
CREATE INDEX "login_logs_tenant_auth_protocol_idx" ON "login_logs" USING btree ("tenant_id","auth_protocol");