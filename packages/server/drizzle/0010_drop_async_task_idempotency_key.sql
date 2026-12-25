DROP INDEX "async_tasks_idem_tenant_uq";--> statement-breakpoint
DROP INDEX "async_tasks_idem_platform_uq";--> statement-breakpoint
ALTER TABLE "async_tasks" DROP COLUMN "idempotency_key";