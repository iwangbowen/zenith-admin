CREATE TYPE "public"."oidc_backchannel_logout_delivery_status" AS ENUM('pending', 'retrying', 'success', 'failed');--> statement-breakpoint
CREATE TABLE "oidc_backchannel_logout_deliveries" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "oidc_backchannel_logout_deliveries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"client_id" varchar(64) NOT NULL,
	"user_id" integer NOT NULL,
	"session_id" varchar(64) NOT NULL,
	"status" "oidc_backchannel_logout_delivery_status" DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"next_retry_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_until" timestamp with time zone,
	"last_error" varchar(500),
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oidc_backchannel_logout_deliveries_session_client_unique" UNIQUE("client_id","session_id")
);
--> statement-breakpoint
CREATE INDEX "oidc_backchannel_logout_deliveries_due_idx" ON "oidc_backchannel_logout_deliveries" USING btree ("status","next_retry_at");--> statement-breakpoint
CREATE INDEX "oidc_backchannel_logout_deliveries_client_idx" ON "oidc_backchannel_logout_deliveries" USING btree ("client_id");