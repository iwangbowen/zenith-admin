CREATE TYPE "public"."saml_name_id_format" AS ENUM('emailAddress', 'persistent', 'transient');--> statement-breakpoint
CREATE TABLE "saml_service_providers" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "saml_service_providers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"tenant_id" integer,
	"name" varchar(100) NOT NULL,
	"code" varchar(64) NOT NULL,
	"entity_id" varchar(512) NOT NULL,
	"acs_urls" text[] DEFAULT '{}' NOT NULL,
	"slo_url" varchar(512),
	"name_id_format" "saml_name_id_format" DEFAULT 'emailAddress' NOT NULL,
	"attribute_mapping" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "status" DEFAULT 'enabled' NOT NULL,
	"remark" varchar(500),
	"created_by" integer,
	"updated_by" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "saml_service_providers_code_unique" UNIQUE("code"),
	CONSTRAINT "saml_service_providers_entity_id_unique" UNIQUE("entity_id")
);
--> statement-breakpoint
ALTER TABLE "saml_service_providers" ADD CONSTRAINT "saml_service_providers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saml_service_providers" ADD CONSTRAINT "saml_service_providers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saml_service_providers" ADD CONSTRAINT "saml_service_providers_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "saml_service_providers_tenant_idx" ON "saml_service_providers" USING btree ("tenant_id");