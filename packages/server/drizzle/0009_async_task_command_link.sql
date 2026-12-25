ALTER TABLE "async_tasks" ADD COLUMN "command_id" uuid;--> statement-breakpoint
ALTER TABLE "async_tasks" ADD COLUMN "dedupe_key" varchar(128);--> statement-breakpoint
ALTER TABLE "async_tasks" ADD CONSTRAINT "async_tasks_command_id_commands_id_fk" FOREIGN KEY ("command_id") REFERENCES "public"."commands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "async_tasks_command_idx" ON "async_tasks" USING btree ("command_id");--> statement-breakpoint
CREATE UNIQUE INDEX "async_tasks_dedupe_tenant_uq" ON "async_tasks" USING btree ("tenant_id",coalesce("created_by", 0),"task_type","dedupe_key") WHERE "async_tasks"."dedupe_key" is not null and "async_tasks"."tenant_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "async_tasks_dedupe_platform_uq" ON "async_tasks" USING btree (coalesce("created_by", 0),"task_type","dedupe_key") WHERE "async_tasks"."dedupe_key" is not null and "async_tasks"."tenant_id" is null;