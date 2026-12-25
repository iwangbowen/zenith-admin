DROP POLICY "tenant_isolation" ON "payment_attempt_requests" CASCADE;--> statement-breakpoint
DROP TABLE "payment_attempt_requests" CASCADE;--> statement-breakpoint
DROP INDEX "payment_refunds_idempotency_scope_uq";--> statement-breakpoint
DROP INDEX "payment_sharing_reversals_idempotency_scope_uq";--> statement-breakpoint
DROP INDEX "payment_transfers_idempotency_scope_uq";--> statement-breakpoint
ALTER TABLE "payment_refunds" DROP COLUMN "idempotency_key";--> statement-breakpoint
ALTER TABLE "payment_refunds" DROP COLUMN "request_hash";--> statement-breakpoint
ALTER TABLE "payment_sharing_reversals" DROP COLUMN "idempotency_key";--> statement-breakpoint
ALTER TABLE "payment_sharing_reversals" DROP COLUMN "request_hash";--> statement-breakpoint
ALTER TABLE "payment_transfers" DROP COLUMN "idempotency_key";--> statement-breakpoint
ALTER TABLE "payment_transfers" DROP COLUMN "request_hash";