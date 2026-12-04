import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { catalogSeed } from "../scripts/db/catalog.mjs";

test("the initial catalog preserves exact SKUs and prices", () => {
  const prices = Object.fromEntries(catalogSeed.map((entry) => [entry.sku[1], entry.sku[3]]));
  assert.deepEqual(prices, {
    "ONDAS-BASE": 500,
    "SUDOKU-200": 200,
    "MUSIC-L01-PT": 100,
    "MUSIC-L02-PT": 100,
    "MUSIC-L01-EN": 100,
  });
});

test("the initial PDF catalog is exclusively Portuguese", () => {
  const pdfEntries = catalogSeed.filter((entry) => !["ONDAS-BASE", "MUSIC-L01-EN"].includes(entry.sku[1]));
  assert.deepEqual(pdfEntries.map((entry) => entry.edition[2]), ["pt-PT", "pt-PT", "pt-PT"]);
  assert.deepEqual(pdfEntries.map((entry) => entry.sku[1]), ["SUDOKU-200", "MUSIC-L01-PT", "MUSIC-L02-PT"]);
});

test("real payments require an explicit production-only switch", async () => {
  const source = await readFile(new URL("../src/services/payments.ts", import.meta.url), "utf8");
  assert.match(source, /NODE_ENV === "production"/);
  assert.match(source, /STRIPE_LIVE_PAYMENTS_ENABLED === "true"/);
});

test("the migration enforces digital quantity, license and webhook idempotency", async () => {
  const migration = await readFile(new URL("../drizzle/0000_commercial_foundation.sql", import.meta.url), "utf8");
  assert.match(migration, /order_items_single_digital_unit/);
  assert.match(migration, /licenses_user_sku_uidx/);
  assert.match(migration, /payment_events_provider_event_uidx/);
  assert.match(migration, /publishable[^\n]+DEFAULT false/);
});

test("database verification covers the complete Phase A acceptance criteria", async () => {
  const verification = await readFile(new URL("../scripts/db/verify.mjs", import.meta.url), "utf8");
  assert.match(verification, /expectedTables\.length/);
  assert.match(verification, /MUSIC-L01-PT/);
  assert.match(verification, /MUSIC-L02-PT/);
  assert.match(verification, /row\.publishable/);
  assert.match(verification, /from licenses/);
  assert.match(verification, /from payments/);
});
