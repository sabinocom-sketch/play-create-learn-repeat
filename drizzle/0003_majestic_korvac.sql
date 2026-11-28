ALTER TABLE "payments" ADD COLUMN "provider_invoice_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_provider_invoice_id_unique" UNIQUE("provider_invoice_id");