DROP INDEX "report_fill_records_workflow_idx";--> statement-breakpoint
ALTER TABLE "report_fill_records" ADD COLUMN "approved_data_version" integer;--> statement-breakpoint
ALTER TABLE "report_fill_templates" ADD COLUMN "data_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "report_fill_templates" ADD COLUMN "published_data_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "report_fill_records_workflow_uq" ON "report_fill_records" USING btree ("workflow_instance_id");