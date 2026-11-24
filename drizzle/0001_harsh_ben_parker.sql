CREATE TYPE "public"."refund_status" AS ENUM('pending', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payment_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_refund_id" text NOT NULL,
	"status" "refund_status" DEFAULT 'pending' NOT NULL,
	"amount_minor" integer NOT NULL,
	"currency" char(3) NOT NULL,
	"reason" text,
	"failure_reason" text,
	"provider_created_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "refunds_amount_positive" CHECK ("refunds"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "checkout_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_events" ADD COLUMN "event_created_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "payment_events" ADD COLUMN "livemode" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "presentment_amount_minor" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "presentment_currency" char(3);--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "tax_amount_minor" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "customer_country" char(2);--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "provider_charge_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "provider_balance_transaction_id" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "fee_minor" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "net_minor" integer;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "settlement_currency" char(3);--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "exchange_rate" numeric(24, 12);--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "refunds_provider_refund_uidx" ON "refunds" USING btree ("provider","provider_refund_id");--> statement-breakpoint
CREATE INDEX "refunds_payment_id_idx" ON "refunds" USING btree ("payment_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_provider_charge_id_unique" UNIQUE("provider_charge_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_provider_balance_transaction_id_unique" UNIQUE("provider_balance_transaction_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_presentment_amount_non_negative" CHECK ("payments"."presentment_amount_minor" is null or "payments"."presentment_amount_minor" >= 0);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_tax_amount_non_negative" CHECK ("payments"."tax_amount_minor" is null or "payments"."tax_amount_minor" >= 0);--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_fee_non_negative" CHECK ("payments"."fee_minor" is null or "payments"."fee_minor" >= 0);