ALTER TABLE "orders" DROP CONSTRAINT "orders_provider_checkout_id_unique";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_provider_invoice_id_unique";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_provider_charge_id_unique";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_provider_balance_transaction_id_unique";--> statement-breakpoint
DROP INDEX "payment_events_provider_event_uidx";--> statement-breakpoint
DROP INDEX "payments_provider_payment_uidx";--> statement-breakpoint
CREATE UNIQUE INDEX "orders_checkout_mode_uidx" ON "orders" USING btree ("provider","livemode","provider_checkout_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_provider_invoice_uidx" ON "payments" USING btree ("provider","livemode","provider_invoice_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_provider_charge_uidx" ON "payments" USING btree ("provider","livemode","provider_charge_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_provider_balance_transaction_uidx" ON "payments" USING btree ("provider","livemode","provider_balance_transaction_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_events_provider_event_uidx" ON "payment_events" USING btree ("provider","livemode","provider_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_provider_payment_uidx" ON "payments" USING btree ("provider","livemode","provider_payment_id");