CREATE TABLE "license_grant_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grant_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"event_type" text NOT NULL,
	"provider_event_id" text,
	"reason" text,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "license_grant_events_event_key_unique" UNIQUE("event_key")
);
--> statement-breakpoint
CREATE TABLE "license_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"sku_id" uuid NOT NULL,
	"license_id" uuid,
	"order_id" uuid NOT NULL,
	"order_item_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"provider_event_id" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "license_grant_eligible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "license_review_required" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "license_grant_events" ADD CONSTRAINT "license_grant_events_grant_id_license_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."license_grants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_grants" ADD CONSTRAINT "license_grants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_grants" ADD CONSTRAINT "license_grants_sku_id_skus_id_fk" FOREIGN KEY ("sku_id") REFERENCES "public"."skus"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_grants" ADD CONSTRAINT "license_grants_license_id_licenses_id_fk" FOREIGN KEY ("license_id") REFERENCES "public"."licenses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_grants" ADD CONSTRAINT "license_grants_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_grants" ADD CONSTRAINT "license_grants_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "license_grants" ADD CONSTRAINT "license_grants_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "license_grant_events_grant_id_idx" ON "license_grant_events" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX "license_grant_events_provider_event_idx" ON "license_grant_events" USING btree ("provider_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "license_grants_order_item_uidx" ON "license_grants" USING btree ("order_item_id");--> statement-breakpoint
CREATE INDEX "license_grants_user_sku_idx" ON "license_grants" USING btree ("user_id","sku_id");--> statement-breakpoint
CREATE INDEX "license_grants_payment_id_idx" ON "license_grants" USING btree ("payment_id");
--> statement-breakpoint
CREATE FUNCTION "protect_license_grant_events"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'license grant events are immutable';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "license_grant_events_immutable"
BEFORE UPDATE OR DELETE ON "license_grant_events"
FOR EACH ROW EXECUTE FUNCTION "protect_license_grant_events"();
--> statement-breakpoint
CREATE FUNCTION "protect_license_grants"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'license grants are immutable';
  END IF;
  IF OLD."license_id" IS NULL AND NEW."license_id" IS NOT NULL
     AND OLD."id" = NEW."id"
     AND OLD."user_id" = NEW."user_id"
     AND OLD."sku_id" = NEW."sku_id"
     AND OLD."order_id" = NEW."order_id"
     AND OLD."order_item_id" = NEW."order_item_id"
     AND OLD."payment_id" = NEW."payment_id"
     AND OLD."provider_event_id" = NEW."provider_event_id"
     AND OLD."granted_at" = NEW."granted_at" THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'license grants are immutable after their licence link is established';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "license_grants_immutable"
BEFORE UPDATE OR DELETE ON "license_grants"
FOR EACH ROW EXECUTE FUNCTION "protect_license_grants"();
