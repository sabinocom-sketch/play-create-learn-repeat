ALTER TABLE "license_grants" ADD COLUMN "sequence" integer NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "license_grants_sequence_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1);--> statement-breakpoint
CREATE UNIQUE INDEX "license_grants_sequence_uidx" ON "license_grants" USING btree ("sequence");--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM license_grants g
    JOIN orders o ON o.id=g.order_id JOIN order_items i ON i.id=g.order_item_id JOIN payments p ON p.id=g.payment_id
    LEFT JOIN licenses l ON l.id=g.license_id
    WHERE g.user_id<>o.user_id OR i.order_id<>g.order_id OR i.sku_id<>g.sku_id OR p.order_id<>g.order_id
       OR (g.license_id IS NOT NULL AND (l.user_id<>g.user_id OR l.sku_id<>g.sku_id))
       OR (g.provider_event_id NOT LIKE 'manual:%' AND NOT EXISTS (
         SELECT 1 FROM payment_events e WHERE e.provider='stripe' AND e.provider_event_id=g.provider_event_id
       ))
  ) THEN
    RAISE EXCEPTION 'existing licence grant provenance is inconsistent; migration stopped without modifying it';
  END IF;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_license_grant_provenance"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  order_user text;
  item_order uuid;
  item_sku uuid;
  payment_order uuid;
  licence_user text;
  licence_sku uuid;
BEGIN
  SELECT user_id INTO order_user FROM orders WHERE id=NEW.order_id;
  SELECT order_id,sku_id INTO item_order,item_sku FROM order_items WHERE id=NEW.order_item_id;
  SELECT order_id INTO payment_order FROM payments WHERE id=NEW.payment_id;
  IF order_user IS DISTINCT FROM NEW.user_id THEN RAISE EXCEPTION 'licence grant user does not own the order'; END IF;
  IF item_order IS DISTINCT FROM NEW.order_id OR item_sku IS DISTINCT FROM NEW.sku_id THEN RAISE EXCEPTION 'licence grant item does not match its order and SKU'; END IF;
  IF payment_order IS DISTINCT FROM NEW.order_id THEN RAISE EXCEPTION 'licence grant payment does not belong to its order'; END IF;
  IF NEW.license_id IS NOT NULL THEN
    SELECT user_id,sku_id INTO licence_user,licence_sku FROM licenses WHERE id=NEW.license_id;
    IF licence_user IS DISTINCT FROM NEW.user_id OR licence_sku IS DISTINCT FROM NEW.sku_id THEN RAISE EXCEPTION 'licence grant current licence does not match its user and SKU'; END IF;
  END IF;
  IF NEW.provider_event_id NOT LIKE 'manual:%' AND NOT EXISTS (
    SELECT 1 FROM payment_events WHERE provider='stripe' AND provider_event_id=NEW.provider_event_id
  ) THEN RAISE EXCEPTION 'licence grant Stripe event does not exist'; END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "license_grants_provenance" BEFORE INSERT OR UPDATE ON "license_grants"
FOR EACH ROW EXECUTE FUNCTION "validate_license_grant_provenance"();--> statement-breakpoint
CREATE FUNCTION "validate_license_grant_event_provenance"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.provider_event_id IS NOT NULL AND NEW.provider_event_id NOT LIKE 'manual:%'
     AND NOT EXISTS (SELECT 1 FROM payment_events WHERE provider='stripe' AND provider_event_id=NEW.provider_event_id)
  THEN RAISE EXCEPTION 'licence grant transition Stripe event does not exist'; END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "license_grant_events_provenance" BEFORE INSERT ON "license_grant_events"
FOR EACH ROW EXECUTE FUNCTION "validate_license_grant_event_provenance"();
