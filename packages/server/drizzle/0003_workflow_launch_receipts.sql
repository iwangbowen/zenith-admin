CREATE TABLE "workflow_launch_receipts" (
	"key" varchar(64) PRIMARY KEY NOT NULL,
	"request_hash" varchar(64) NOT NULL,
	"instance_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workflow_launch_receipts" ADD CONSTRAINT "workflow_launch_receipts_instance_id_workflow_instances_id_fk" FOREIGN KEY ("instance_id") REFERENCES "public"."workflow_instances"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workflow_launch_receipts_instance_idx" ON "workflow_launch_receipts" USING btree ("instance_id");