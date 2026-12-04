import { createPool } from "./connection.mjs";

const expected = new Map([
  ["ONDAS-BASE", { priceMinor: 500, publishable: false }],
  ["SUDOKU-200", { priceMinor: 200, publishable: true }],
  ["MUSIC-L01-PT", { priceMinor: 100, publishable: true }],
  ["MUSIC-L02-PT", { priceMinor: 100, publishable: true }],
  ["MUSIC-L01-EN", { priceMinor: 100, publishable: false, active: false }],
]);
const expectedTables = [
  "account", "activity_progress", "audit_events", "disputes", "license_events", "license_grant_events", "license_grants", "licenses",
  "order_items", "orders", "payment_events", "payments", "product_editions",
  "products", "refund_item_allocations", "refunds", "session", "skus", "user", "verification",
];
const pool = createPool();
try {
  const tables = await pool.query(
    "select tablename from pg_tables where schemaname='public' and tablename=any($1::text[]) order by tablename",
    [expectedTables],
  );
  if (tables.rowCount !== expectedTables.length) {
    const found = new Set(tables.rows.map((row) => row.tablename));
    const missing = expectedTables.filter((table) => !found.has(table));
    throw new Error(`Database verification failed: missing tables: ${missing.join(", ")}.`);
  }

  const result = await pool.query(
    `select s.code,s.price_minor,s.currency,s.active,e.locale,e.publishable
       from skus s
       join product_editions e on e.id=s.product_edition_id
      where s.code=any($1::text[])
      order by s.code`,
    [[...expected.keys()]],
  );
  if (result.rowCount !== expected.size) throw new Error("Catalog verification failed: missing SKU.");
  for (const row of result.rows) {
    const wanted = expected.get(row.code);
    const expectedActive = wanted.active ?? true;
    if (row.price_minor !== wanted.priceMinor || row.currency !== "EUR" || row.active !== expectedActive || row.publishable !== wanted.publishable) {
      throw new Error(`Catalog verification failed for ${row.code}.`);
    }
  }
  const locales = new Map(result.rows.map((row) => [row.code, row.locale]));
  if (locales.get("SUDOKU-200") !== "pt-PT" || locales.get("MUSIC-L01-PT") !== "pt-PT" || locales.get("MUSIC-L02-PT") !== "pt-PT" || locales.get("MUSIC-L01-EN") !== "en") {
    throw new Error("Catalog verification failed: the initial PDF catalog must be Portuguese.");
  }

  const constraints = await pool.query("select count(*)::int as count from pg_constraint where conname='order_items_single_digital_unit'");
  if (constraints.rows[0].count !== 1) throw new Error("Database constraints verification failed.");

  const commercialRows = await pool.query(
    "select (select count(*)::int from licenses) as licenses, (select count(*)::int from payments) as payments",
  );
  const allowExistingTestTransactions = process.env.ALLOW_TEST_DATABASE === "true" && process.env.ALLOW_EXISTING_TEST_TRANSACTIONS === "true";
  if (!allowExistingTestTransactions && (commercialRows.rows[0].licenses !== 0 || commercialRows.rows[0].payments !== 0)) {
    throw new Error("Database verification failed: unexpected licenses or payments exist.");
  }

  console.log(`Database verification passed (20 tables, 5 stored SKUs, 4 active, ${commercialRows.rows[0].licenses} licenses, ${commercialRows.rows[0].payments} payments).`);
} finally {
  await pool.end();
}
