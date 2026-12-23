CREATE TYPE "public"."oidc_signing_key_status" AS ENUM('active', 'verifying', 'retired');--> statement-breakpoint
CREATE TABLE "oidc_signing_keys" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "oidc_signing_keys_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kid" varchar(64) NOT NULL,
	"alg" varchar(16) DEFAULT 'RS256' NOT NULL,
	"public_jwk" jsonb NOT NULL,
	"certificate_pem" text NOT NULL,
	"private_key_encrypted" text NOT NULL,
	"status" "oidc_signing_key_status" DEFAULT 'verifying' NOT NULL,
	"published_until" timestamp with time zone,
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oidc_signing_keys_kid_unique" UNIQUE("kid")
);
--> statement-breakpoint
ALTER TABLE "oauth2_authorization_codes" ADD COLUMN "nonce" varchar(256);--> statement-breakpoint
ALTER TABLE "oauth2_authorization_codes" ADD COLUMN "auth_time" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth2_authorization_codes" ADD COLUMN "session_id" varchar(64);--> statement-breakpoint
ALTER TABLE "oauth2_authorization_codes" ADD COLUMN "amr" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth2_clients" ADD COLUMN "post_logout_redirect_uris" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth2_clients" ADD COLUMN "backchannel_logout_uri" varchar(512);--> statement-breakpoint
ALTER TABLE "oauth2_clients" ADD COLUMN "require_consent" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth2_token_families" ADD COLUMN "session_id" varchar(64);--> statement-breakpoint
ALTER TABLE "oidc_signing_keys" ADD CONSTRAINT "oidc_signing_keys_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oidc_signing_keys" ADD CONSTRAINT "oidc_signing_keys_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "oidc_signing_keys_status_idx" ON "oidc_signing_keys" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "oidc_signing_keys_single_active_unique" ON "oidc_signing_keys" USING btree ("status") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "oauth2_authorization_codes_expires_idx" ON "oauth2_authorization_codes" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "oauth2_token_families_user_session_idx" ON "oauth2_token_families" USING btree ("user_id","session_id");