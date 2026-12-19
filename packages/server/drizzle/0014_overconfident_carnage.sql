CREATE TABLE "managed_file_access_logs" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "managed_file_access_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"file_id" uuid NOT NULL,
	"file_tenant_id" integer,
	"file_visibility" "file_visibility" NOT NULL,
	"actor_user_id" integer,
	"actor_tenant_id" integer,
	"action" varchar(32) NOT NULL,
	"result" varchar(16) DEFAULT 'success' NOT NULL,
	"ip" varchar(64),
	"user_agent" varchar(512),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "managed_files" ADD COLUMN "source_module" varchar(64);--> statement-breakpoint
ALTER TABLE "managed_files" ADD COLUMN "source_ref" varchar(128);--> statement-breakpoint
CREATE INDEX "managed_file_access_logs_file_idx" ON "managed_file_access_logs" USING btree ("file_id","created_at");--> statement-breakpoint
CREATE INDEX "managed_file_access_logs_tenant_idx" ON "managed_file_access_logs" USING btree ("file_tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "managed_files_audit_scope_idx" ON "managed_files" USING btree ("tenant_id","visibility","created_at");