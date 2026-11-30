ALTER TYPE "public"."payment_ledger_account_code" ADD VALUE 'bank_in_transit' BEFORE 'suspense';--> statement-breakpoint
ALTER TYPE "public"."payment_settlement_status" ADD VALUE 'paid_out' BEFORE 'settled';--> statement-breakpoint
ALTER TYPE "public"."payment_settlement_status" ADD VALUE 'partially_received' BEFORE 'settled';--> statement-breakpoint
CREATE TABLE "payment_settlement_payouts" (
	"batch_id" integer PRIMARY KEY NOT NULL,
	"entry_id" integer NOT NULL,
	"tenant_id" integer,
	"operator_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_settlement_payouts_entry_uq" UNIQUE("entry_id")
);
--> statement-breakpoint
ALTER TABLE "payment_settlement_batches" ALTER COLUMN "payout_reference" SET DATA TYPE varchar(256);--> statement-breakpoint
ALTER TABLE "payment_settlement_batches" ADD COLUMN "received_amount" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_settlement_batches" ADD COLUMN "paid_out_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_settlement_payouts" ADD CONSTRAINT "payment_settlement_payouts_batch_id_payment_settlement_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."payment_settlement_batches"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_settlement_payouts" ADD CONSTRAINT "payment_settlement_payouts_entry_id_payment_statement_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."payment_statement_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_settlement_payouts" ADD CONSTRAINT "payment_settlement_payouts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_settlement_payouts" ADD CONSTRAINT "payment_settlement_payouts_operator_id_users_id_fk" FOREIGN KEY ("operator_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_settlement_batches" ADD CONSTRAINT "payment_settlement_batches_received_amount" CHECK ("payment_settlement_batches"."received_amount" between 0 and "payment_settlement_batches"."net_amount");