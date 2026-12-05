import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import Stripe from "stripe";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

test("Stripe mode is explicit and sandbox checkout remains allow-listed", async () => {
  const [config, payments] = await Promise.all([read("../src/services/stripe-config.ts"), read("../src/services/payments.ts")]);
  assert.match(payments, /STRIPE_LIVE_PAYMENTS_ENABLED/);
  assert.match(config, /"rk_test_"/);
  assert.match(config, /"rk_live_"/);
  assert.match(config, /2026-11-18\.endive/);
  assert.match(config, /STRIPE_TEST_CHECKOUT_ENABLED/);
  assert.match(config, /STRIPE_TEST_ALLOWED_EMAILS/);
  assert.match(config, /STRIPE_LIVE_API_KEY/);
  assert.match(config, /STRIPE_LIVE_WEBHOOK_SECRET/);
  assert.match(config, /stripeLivemode/);
});

test("commercial preflight is read-only and checks launch invariants", async () => {
  const preflight = await read("../scripts/launch-preflight.mjs");
  assert.match(preflight, /STRIPE_LIVE_API_KEY/);
  assert.match(preflight, /STRIPE_LIVE_WEBHOOK_SECRET/);
  assert.match(preflight, /processed_at is null/);
  assert.match(preflight, /license_review_required=true/);
  assert.match(preflight, /paid_without_grants/);
  assert.doesNotMatch(preflight, /insert into|update |delete from/i);
});

test("the server owns the approved cart, prices and idempotency boundary", async () => {
  const [policy, route] = await Promise.all([read("../src/services/checkout-policy.ts"), read("../app/api/checkout/session/route.ts")]);
  for (const sku of ["ONDAS-BASE", "SUDOKU-200", "MUSIC-L01-PT", "MUSIC-L02-PT"]) assert.match(policy, new RegExp(sku));
  assert.match(policy, /Duplicate products are not allowed/);
  assert.match(route, /select s\.id,s\.code,s\.price_minor,s\.currency/);
  assert.match(route, /Already licensed/);
  assert.match(route, /idempotencyKey/);
  assert.match(route, /Idempotency key was already used for a different cart/);
  assert.match(route, /Checkout creation is already in progress/);
  assert.match(route, /adaptive_pricing: \{ enabled: true \}/);
  assert.match(route, /origin_context: "web"/);
  assert.match(route, /integration_identifier/);
  assert.match(route, /tax_behavior: "inclusive"/);
});

test("Stripe webhook signatures are checked over the exact raw payload", () => {
  const stripe = new Stripe("sk_test_123456789");
  const secret = "whsec_phase_d_test_secret";
  const payload = JSON.stringify({ id: "evt_test", object: "event", livemode: false });
  const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret });
  assert.equal(stripe.webhooks.constructEvent(payload, signature, secret).id, "evt_test");
  assert.throws(() => stripe.webhooks.constructEvent(`${payload} `, signature, secret));
});

test("webhooks preserve Phase D reconciliation and delegate Phase E grants to the gated service", async () => {
  const route = await read("../app/api/stripe/webhook/route.ts");
  assert.match(route, /constructEventAsync\(rawBody, signature/);
  assert.match(route, /\$1::payment_status/);
  assert.match(route, /\$3::payment_status/);
  assert.match(route, /event\.livemode/);
  assert.match(route, /event\.livemode !== stripeLivemode\(\)/);
  assert.match(route, /checkout\.livemode !== order\.rows\[0\]\.livemode/);
  assert.match(route, /intent\.livemode !== order\.rows\[0\]\.livemode/);
  assert.match(route, /on conflict\(provider,livemode,provider_payment_id\)/);
  assert.match(route, /on conflict\(provider,livemode,provider_event_id\)/);
  assert.match(route, /partially_refunded/);
  assert.match(route, /refunds\.status in \('succeeded','failed','cancelled'\)/);
  assert.match(route, /balanceTransactions\.retrieve/);
  assert.match(route, /provider_invoice_id=coalesce\(excluded\.provider_invoice_id,payments\.provider_invoice_id\)/);
  assert.match(route, /processPaymentIntent\(client, intent, intent\.status/);
  assert.match(route, /select total_minor,currency,livemode from orders where id=\$1 for update/);
  assert.match(route, /when \$1::text='succeeded' then null when \$1::text='failed'/);
  for (const event of ["charge.dispute.created", "charge.dispute.updated", "charge.dispute.closed"]) assert.match(route, new RegExp(event.replaceAll(".", "\\.")));
  assert.match(route, /insert into disputes/);
  assert.match(route, /disputes\.status in \('won','lost','warning_closed'\)/);
  assert.doesNotMatch(route, /insert into licenses/i);
  assert.doesNotMatch(route, /from licenses/i);
  assert.match(route, /grantOrderLicenses/);
});

test("the additive migration preserves financial reconciliation fields", async () => {
  const [migration, disputes, invoices] = await Promise.all([read("../drizzle/0001_harsh_ben_parker.sql"), read("../drizzle/0002_curious_random.sql"), read("../drizzle/0003_majestic_korvac.sql")]);
  assert.match(migration, /CREATE TABLE "refunds"/);
  assert.match(migration, /presentment_amount_minor/);
  assert.match(migration, /provider_balance_transaction_id/);
  assert.match(migration, /event_created_at/);
  assert.doesNotMatch(migration, /DROP TABLE|DROP COLUMN|TRUNCATE/i);
  assert.match(disputes, /CREATE TABLE "disputes"/);
  assert.match(disputes, /disputes_provider_dispute_uidx/);
  assert.doesNotMatch(disputes, /DROP TABLE|DROP COLUMN|TRUNCATE/i);
  assert.match(invoices, /provider_invoice_id/);
  assert.doesNotMatch(invoices, /DROP TABLE|DROP COLUMN|TRUNCATE/i);
});

test("the local Stripe listener includes dispute lifecycle events", async () => {
  const listener = await read("../scripts/stripe-listen.mjs");
  for (const event of ["charge.dispute.created", "charge.dispute.updated", "charge.dispute.closed"]) assert.match(listener, new RegExp(event.replaceAll(".", "\\.")));
});

test("there is no public refund endpoint or automatic refund action", async () => {
  const docs = await read("../docs/phase-d-stripe.md");
  assert.match(docs, /não existe endpoint nem botão público de reembolso/);
});
