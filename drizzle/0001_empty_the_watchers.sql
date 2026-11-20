CREATE TABLE "ondas_launch_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code_hash" char(64) NOT NULL,
	"user_id" text NOT NULL,
	"sku_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ondas_launch_grants" ADD CONSTRAINT "ondas_launch_grants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ondas_launch_grants" ADD CONSTRAINT "ondas_launch_grants_sku_id_skus_id_fk" FOREIGN KEY ("sku_id") REFERENCES "public"."skus"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ondas_launch_grants_code_hash_uidx" ON "ondas_launch_grants" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "ondas_launch_grants_expires_at_idx" ON "ondas_launch_grants" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "ondas_launch_grants_user_created_idx" ON "ondas_launch_grants" USING btree ("user_id","created_at");