CREATE TABLE "refund_item_allocations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"refund_id" uuid NOT NULL,
	"order_item_id" uuid NOT NULL,
	"amount_minor" integer NOT NULL,
	"decision_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refund_item_allocations_amount_positive" CHECK ("refund_item_allocations"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "refund_item_allocations" ADD CONSTRAINT "refund_item_allocations_refund_id_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refunds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refund_item_allocations" ADD CONSTRAINT "refund_item_allocations_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "refund_item_allocations_refund_item_uidx" ON "refund_item_allocations" USING btree ("refund_id","order_item_id");--> statement-breakpoint
CREATE INDEX "refund_item_allocations_refund_id_idx" ON "refund_item_allocations" USING btree ("refund_id");--> statement-breakpoint
CREATE INDEX "refund_item_allocations_order_item_id_idx" ON "refund_item_allocations" USING btree ("order_item_id");--> statement-breakpoint
CREATE FUNCTION "validate_refund_item_allocation"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  refund_payment uuid;
  refund_state refund_status;
  refund_currency char(3);
  payment_order uuid;
  item_order uuid;
  item_currency char(3);
  item_price integer;
BEGIN
  SELECT payment_id,status,currency INTO refund_payment,refund_state,refund_currency FROM refunds WHERE id=NEW.refund_id;
  SELECT order_id INTO payment_order FROM payments WHERE id=refund_payment;
  SELECT order_id,currency,unit_price_minor INTO item_order,item_currency,item_price FROM order_items WHERE id=NEW.order_item_id;
  IF refund_state IS DISTINCT FROM 'succeeded' THEN RAISE EXCEPTION 'refund allocation requires a succeeded refund'; END IF;
  IF payment_order IS DISTINCT FROM item_order THEN RAISE EXCEPTION 'refund allocation item does not belong to the refunded order'; END IF;
  IF refund_currency IS DISTINCT FROM item_currency THEN RAISE EXCEPTION 'refund allocation currency does not match the order item'; END IF;
  IF NEW.amount_minor > item_price THEN RAISE EXCEPTION 'refund allocation exceeds the order item price'; END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "refund_item_allocations_provenance" BEFORE INSERT ON "refund_item_allocations"
FOR EACH ROW EXECUTE FUNCTION "validate_refund_item_allocation"();--> statement-breakpoint
CREATE FUNCTION "refund_item_allocations_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'refund item allocations are immutable';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "refund_item_allocations_immutable" BEFORE UPDATE OR DELETE ON "refund_item_allocations"
FOR EACH ROW EXECUTE FUNCTION "refund_item_allocations_immutable"();
