CREATE TABLE "payment_attempt_requests" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payment_attempt_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"app_id" integer NOT NULL,
	"attempt_id" integer NOT NULL,
	"idempotency_key" varchar(128) NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"tenant_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "payment_orders_idempotency_scope_uq";--> statement-breakpoint
ALTER TABLE "payment_attempt_requests" ADD CONSTRAINT "payment_attempt_requests_app_id_payment_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."payment_apps"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempt_requests" ADD CONSTRAINT "payment_attempt_requests_attempt_id_payment_orders_id_fk" FOREIGN KEY ("attempt_id") REFERENCES "public"."payment_orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_attempt_requests" ADD CONSTRAINT "payment_attempt_requests_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_attempt_requests_scope_uq" ON "payment_attempt_requests" USING btree (coalesce("tenant_id", 0),"app_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "payment_attempt_requests_attempt_idx" ON "payment_attempt_requests" USING btree ("attempt_id");--> statement-breakpoint
ALTER TABLE "payment_orders" DROP COLUMN "idempotency_key";