import { spawnSync } from "node:child_process";
import pg from "pg";
import { requireIsolatedLocalDatabase } from "./db/test-safety.mjs";

requireIsolatedLocalDatabase();
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
try {
  const before = await businessCounts();
  runSeed();
  const first = await catalogState();
  runSeed();
  const second = await catalogState();
  const after = await businessCounts();
  assertJsonEqual(first, second, "Catalog seed is not idempotent.");
  assertJsonEqual(before, after, "Catalog update changed accounts, orders or licenses.");

  const expected = new Map([
    ["ONDAS-BASE", [500, true, false, "mul"]],
    ["SUDOKU-200", [200, true, true, "pt-PT"]],
    ["MUSIC-L01-PT", [100, true, true, "pt-PT"]],
    ["MUSIC-L02-PT", [100, true, true, "pt-PT"]],
    ["MUSIC-L01-EN", [100, false, false, "en"]],
  ]);
  if (first.length !== expected.size) throw new Error(`Expected ${expected.size} SKUs, found ${first.length}.`);
  for (const row of first) {
    const wanted = expected.get(row.code);
    if (!wanted) throw new Error(`Unexpected SKU: ${row.code}.`);
    assertJsonEqual([row.price_minor, row.active, row.publishable, row.locale], wanted, `Unexpected catalog state for ${row.code}.`);
  }
  if (first.some((row) => row.code === "MUSIC-L03-PT")) throw new Error("Lesson 3 must not be present.");
  console.log(JSON.stringify({ before, after, catalog: first, idempotent: true, preservedBusinessRows: true }, null, 2));
} finally {
  await pool.end();
}

function runSeed() {
  const result = spawnSync(process.execPath, ["scripts/db/seed.mjs"], { env: process.env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Catalog seed failed: ${result.stderr || result.stdout}`);
}

async function businessCounts() {
  const result = await pool.query(`select
    (select count(*)::int from "user") as users,
    (select count(*)::int from account) as accounts,
    (select count(*)::int from orders) as orders,
    (select count(*)::int from licenses) as licenses`);
  return result.rows[0];
}

async function catalogState() {
  const result = await pool.query(`select s.code,s.price_minor,s.active,e.publishable,e.locale
    from skus s join product_editions e on e.id=s.product_edition_id order by s.code`);
  return result.rows;
}

function assertJsonEqual(actual, expected, message) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${message}\nActual: ${JSON.stringify(actual)}\nExpected: ${JSON.stringify(expected)}`);
}
