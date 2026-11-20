import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { activeLicensesForUser, hasActiveSku } from "../src/services/license-policy.mjs";

const rows = [
  { id: "active-pt", userId: "user-a", status: "active", skuCode: "MUSIC-L01-PT" },
  { id: "suspended", userId: "user-a", status: "suspended", skuCode: "ONDAS-BASE" },
  { id: "revoked", userId: "user-a", status: "revoked", skuCode: "SUDOKU-200" },
  { id: "other-user", userId: "user-b", status: "active", skuCode: "ONDAS-BASE" },
  { id: "active-en", userId: "user-a", status: "active", skuCode: "MUSIC-L01-EN" },
];

test("the library includes only active licenses belonging to the authenticated user", () => {
  assert.deepEqual(activeLicensesForUser(rows, "user-a").map((row) => row.id), ["active-pt", "active-en"]);
  assert.deepEqual(activeLicensesForUser(rows, "missing"), []);
  assert.deepEqual(activeLicensesForUser(rows, ""), []);
});

test("license checks reject suspended, revoked, other-user and different-SKU access", () => {
  assert.equal(hasActiveSku(rows, "user-a", "MUSIC-L01-PT"), true);
  assert.equal(hasActiveSku(rows, "user-a", "ONDAS-BASE"), false);
  assert.equal(hasActiveSku(rows, "user-a", "SUDOKU-200"), false);
  assert.equal(hasActiveSku(rows, "user-b", "MUSIC-L01-PT"), false);
  assert.equal(hasActiveSku(rows, "user-a", "UNKNOWN"), false);
});

test("Portuguese and English lesson rights remain independent", () => {
  const ptOnly = rows.filter((row) => row.id !== "active-en");
  assert.equal(hasActiveSku(ptOnly, "user-a", "MUSIC-L01-PT"), true);
  assert.equal(hasActiveSku(ptOnly, "user-a", "MUSIC-L01-EN"), false);
});

test("server license service binds every query to user, active status and exact SKU", async () => {
  const source = await readFile(new URL("../src/services/licenses.ts", import.meta.url), "utf8");
  assert.match(source, /eq\(licenses\.userId, userId\)/);
  assert.match(source, /eq\(licenses\.status, "active"\)/);
  assert.match(source, /eq\(skus\.code, skuCode\)/);
  assert.match(source, /getSession/);
});

test("database constraints prevent duplicate user/SKU and order-item grants", async () => {
  const migration = await readFile(new URL("../drizzle/0000_commercial_foundation.sql", import.meta.url), "utf8");
  assert.match(migration, /licenses_user_sku_uidx/);
  assert.match(migration, /licenses_order_item_uidx/);
});

test("no paid PDF or common downloadable archive is present in public", async () => {
  const files = await walk(new URL("../public/", import.meta.url));
  assert.deepEqual(files.filter((file) => /\.(pdf|zip|epub)$/i.test(file)), []);
});

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const url = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, directory);
    return entry.isDirectory() ? walk(url) : [url.pathname];
  }));
  return nested.flat();
}
