ALTER TABLE "wiki_tags" DROP CONSTRAINT "wiki_tags_name_unique";--> statement-breakpoint
ALTER TABLE "wiki_docs" ADD COLUMN "ai_kb_id" integer;--> statement-breakpoint
ALTER TABLE "wiki_tags" ADD COLUMN "tenant_id" integer;--> statement-breakpoint
ALTER TABLE "wiki_templates" ADD COLUMN "tenant_id" integer;--> statement-breakpoint
ALTER TABLE "wiki_tags" ADD CONSTRAINT "wiki_tags_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wiki_templates" ADD CONSTRAINT "wiki_templates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wiki_doc_views_doc_user_created_idx" ON "wiki_doc_views" USING btree ("doc_id","user_id","created_at");--> statement-breakpoint
CREATE INDEX "wiki_tags_tenant_idx" ON "wiki_tags" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "wiki_templates_tenant_idx" ON "wiki_templates" USING btree ("tenant_id");--> statement-breakpoint
ALTER TABLE "wiki_tags" ADD CONSTRAINT "wiki_tags_tenant_name_unique" UNIQUE("tenant_id","name");