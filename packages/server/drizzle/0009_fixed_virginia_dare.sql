CREATE TABLE "ws_delivery_outbox" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ws_delivery_outbox_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"user_id" integer NOT NULL,
	"kind" varchar(16) DEFAULT 'business' NOT NULL,
	"event" varchar(64) NOT NULL,
	"payload" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ws_delivery_outbox_user_id_idx" ON "ws_delivery_outbox" USING btree ("user_id","id");--> statement-breakpoint
CREATE INDEX "ws_delivery_outbox_expires_idx" ON "ws_delivery_outbox" USING btree ("expires_at");