import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { currentEntitlementFromGrantStates, shouldGrantForFinancialState, transitionForDispute } from "../src/services/license-grant-policy.mjs";
import { remainingProductValue, shouldRevokeForRemainingValue, validateAllocationPlan } from "../src/services/partial-refund-policy.mjs";

test("a later valid purchase survives refund of an older grant", () => {
  assert.equal(currentEntitlementFromGrantStates(["granted", "refunded"]), "active");
  assert.equal(currentEntitlementFromGrantStates(["reactivated", "refunded"]), "active");
});

test("current entitlement reflects suspension and terminal invalidation", () => {
  assert.equal(currentEntitlementFromGrantStates(["suspended"]), "suspended");
  assert.equal(currentEntitlementFromGrantStates(["refunded"]), "refunded");
  assert.equal(currentEntitlementFromGrantStates(["revoked"]), "revoked");
  assert.equal(currentEntitlementFromGrantStates([]), "none");
});

test("dispute lifecycle has conservative transitions", () => {
  assert.equal(transitionForDispute("needs_response"), "suspended");
  assert.equal(transitionForDispute("under_review"), "suspended");
  assert.equal(transitionForDispute("won"), "reactivated");
  assert.equal(transitionForDispute("lost"), "revoked");
});

test("grant eligibility requires every persistent and financial gate", () => {
  const valid = { paymentStatus: "succeeded", refundedMinor: 0, amountMinor: 500, eligible: true, paused: false };
  assert.equal(shouldGrantForFinancialState(valid), true);
  for (const override of [
    { paused: true }, { eligible: false }, { paymentStatus: "pending" },
    { paymentStatus: "failed" }, { refundedMinor: 500 },
  ]) assert.equal(shouldGrantForFinancialState({ ...valid, ...override }), false);
});

test("webhook fulfilment remains signed, transactional and independent of the success page", async () => {
  const webhook = await readFile(new URL("../app/api/stripe/webhook/route.ts", import.meta.url), "utf8");
  const success = await readFile(new URL("../app/checkout/success/page.tsx", import.meta.url), "utf8");
  assert.match(webhook, /constructEventAsync\(rawBody, signature/);
  assert.match(webhook, /await client\.query\("begin"\)/);
  assert.match(webhook, /grantOrderLicenses/);
  assert.match(webhook, /update payment_events set processed_at=now\(\)/);
  assert.match(webhook, /select processed_at from payment_events.*for update/s);
  assert.match(webhook, /code === "40P01" \|\| code === "40001"/);
  assert.doesNotMatch(webhook, /processed_at \|\| !.*processing_error/);
  assert.match(webhook, /await client\.query\("rollback"\)/);
  assert.doesNotMatch(success, /grantOrderLicenses|insert into licenses/i);
});

test("manual partial-refund decisions require a matching succeeded refund and remain internal", async () => {
  const service = await readFile(new URL("../src/services/partial-refund-admin.mjs", import.meta.url), "utf8");
  const transitions = await readFile(new URL("../src/services/license-grant-transitions.mjs", import.meta.url), "utf8");
  const command = await readFile(new URL("../scripts/apply-partial-refund.mjs", import.meta.url), "utf8");
  const migration = await readFile(new URL("../drizzle/0007_partial_refund_allocations.sql", import.meta.url), "utf8");
  assert.match(transitions, /refunds where id=\$1 and payment_id=\$2 and status='succeeded'/);
  assert.match(service, /durable decision ID and reason are required/i);
  assert.match(transitions, /on conflict\(event_key\) do nothing/);
  assert.match(service, /refund_item_allocations/);
  assert.match(service, /license_review_required=\$1/);
  assert.match(command, /provider_refund_id/);
  assert.match(command, /ALLOW_TEST_DATABASE/);
  assert.match(migration, /validate_refund_item_allocation/);
  assert.match(migration, /refund item allocations are immutable/);
});

test("multi-product partial refunds require an exact explicit distribution", () => {
  const allocations = [
    { orderItemId: "sudoku", amountMinor: 100 },
    { orderItemId: "ondas", amountMinor: 100 },
  ];
  assert.doesNotThrow(() => validateAllocationPlan(200, allocations));
  assert.throws(() => validateAllocationPlan(100, allocations), /exact refund amount/);
  assert.throws(() => validateAllocationPlan(200, [allocations[0], allocations[0]]), /only once/);
  assert.throws(() => validateAllocationPlan(200, [{ orderItemId: "sudoku", amountMinor: 0 }]), /positive integer/);
});

test("a product loses access when its retained value is below its full price", () => {
  const remaining = remainingProductValue(500, 100);
  assert.equal(remaining, 400);
  assert.equal(shouldRevokeForRemainingValue(500, remaining), true);
  assert.equal(shouldRevokeForRemainingValue(500, 500), false);
  assert.throws(() => remainingProductValue(200, 201), /cannot exceed/);
});

test("the additive integrity migration rejects crossed provenance without weakening immutability", async () => {
  const migration = await readFile(new URL("../drizzle/0006_entitlement_integrity.sql", import.meta.url), "utf8");
  assert.match(migration, /validate_license_grant_provenance/);
  assert.match(migration, /payment does not belong to its order/);
  assert.match(migration, /current licence does not match its user and SKU/);
  assert.doesNotMatch(migration, /DROP TABLE|DROP COLUMN|TRUNCATE/i);
  const original = await readFile(new URL("../drizzle/0004_ordinary_scorpion.sql", import.meta.url), "utf8");
  assert.match(original, /license_grants_immutable/);
});

test("historical orders are ineligible by default and unresolved partial refunds require review", async () => {
  const migration = await readFile(new URL("../drizzle/0004_ordinary_scorpion.sql", import.meta.url), "utf8");
  const service = await readFile(new URL("../src/services/license-grants.ts", import.meta.url), "utf8");
  const partialRefund = await readFile(new URL("../src/services/partial-refund-admin.mjs", import.meta.url), "utf8");
  assert.match(migration, /license_grant_eligible.*DEFAULT false NOT NULL/);
  assert.match(service, /license_review_required=true/);
  assert.match(partialRefund, /unit_price_minor/);
  assert.match(partialRefund, /remainingProductValue/);
});

test("closing the grant window blocks new grants but not refund and dispute reconciliation", async () => {
  const checkout = await readFile(new URL("../app/api/checkout/session/route.ts", import.meta.url), "utf8");
  const service = await readFile(new URL("../src/services/license-grants.ts", import.meta.url), "utf8");
  const grantBody = service.slice(service.indexOf("export async function grantOrderLicenses"), service.indexOf("export async function markPartialRefundReview"));
  const transitionBody = service.slice(service.indexOf("export async function transitionPaymentGrants"));
  assert.match(checkout, /testLicenseGrantEnabled\(\)/);
  assert.doesNotMatch(grantBody, /testLicenseGrantEnabled/);
  assert.match(grantBody, /licenseFulfillmentPaused/);
  assert.doesNotMatch(transitionBody, /testLicenseGrantEnabled/);
});

test("concurrency and idempotency are enforced at database and service levels", async () => {
  const migration = await readFile(new URL("../drizzle/0004_ordinary_scorpion.sql", import.meta.url), "utf8");
  const service = await readFile(new URL("../src/services/license-grants.ts", import.meta.url), "utf8");
  const transitions = await readFile(new URL("../src/services/license-grant-transitions.mjs", import.meta.url), "utf8");
  const combined = `${service}\n${transitions}`;
  assert.match(migration, /license_grants_order_item_uidx/);
  assert.match(migration, /license_grant_events_event_key_unique/);
  assert.match(migration, /license_grant_events_immutable/);
  assert.match(migration, /license_grants_immutable/);
  assert.match(combined, /pg_advisory_xact_lock/);
  assert.match(combined, /for update/);
  assert.match(combined, /on conflict\(event_key\) do nothing/);
  assert.match(service, /on conflict\(order_item_id\) do nothing/);
  assert.doesNotMatch(service, /on conflict\(order_item_id\) do update/);
  assert.match(combined, /activeEquivalent\(current\) && activeEquivalent\(transition\)/);
});

test("recovery keeps financial state authoritative and writes only divergences", async () => {
  const recovery = await readFile(new URL("../scripts/reconcile-entitlements.mjs", import.meta.url), "utf8");
  assert.match(recovery, /p\.status='refunded'/);
  assert.match(recovery, /sum\(r\.amount_minor\).*r\.status='succeeded'/s);
  assert.match(recovery, /from disputes d.*provider_created_at desc/s);
  assert.match(recovery, /if \(!apply \|\| !divergent\) continue/);
  assert.ok(recovery.indexOf("pg_advisory_xact_lock") < recovery.indexOf("loadEntitlements(client"));
  assert.match(recovery, /currentLocked\.status === refreshed\.expected_status/);
});

test("Ondas rechecks an active server-side licence during existing sessions", async () => {
  const ondas = await readFile(new URL("../products/ondas/src/main.tsx", import.meta.url), "utf8");
  const heartbeat = await readFile(new URL("../products/ondas/src/licenseHeartbeat.ts", import.meta.url), "utf8");
  const route = await readFile(new URL("../app/api/protected/ondas/[...asset]/route.ts", import.meta.url), "utf8");
  assert.match(ondas, /setInterval/);
  assert.match(ondas, /\/api\/protected\/ondas\/_session/);
  assert.match(ondas, /response\.status===401\|\|response\.status===403/);
  assert.match(heartbeat, /120_000/);
  assert.match(ondas, /showBlock/);
  assert.match(ondas, /removeBlock/);
  assert.match(ondas, /engine\.panic\(\)/);
  assert.match(ondas, /appRoot\.inert=true/);
  assert.match(ondas, /stopImmediatePropagation/);
  assert.match(ondas, /status===401\|\|response\.status===403\)\{showBlock\(\);window\.top/);
  assert.match(route, /hasLicense\(session\.user\.id,"ONDAS-BASE"\)/);
});
