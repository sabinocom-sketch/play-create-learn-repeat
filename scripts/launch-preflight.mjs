import pg from "pg";

const failures = [];
const checks = [];
const check = (name, valid, detail) => {
  checks.push({ name, status: valid ? "pass" : "fail", detail });
  if (!valid) failures.push(name);
};

const baseUrl = process.env.BETTER_AUTH_URL?.trim() ?? "";
const liveKey = process.env.STRIPE_LIVE_API_KEY?.trim() ?? "";
const liveWebhookSecret = process.env.STRIPE_LIVE_WEBHOOK_SECRET?.trim() ?? "";

check("production runtime", process.env.NODE_ENV === "production", "NODE_ENV must be production.");
check("public HTTPS URL", /^https:\/\/[^/]+/i.test(baseUrl) && !/localhost|\.test(?:\/|$)/i.test(baseUrl), "BETTER_AUTH_URL must be the public HTTPS domain.");
check("live Stripe key staged", /^(rk|sk)_live_/.test(liveKey), "STRIPE_LIVE_API_KEY must contain a live restricted or secret key.");
check("live webhook secret staged", liveWebhookSecret.startsWith("whsec_"), "STRIPE_LIVE_WEBHOOK_SECRET must contain the live endpoint signing secret.");
check("live switch remains explicit", ["true", "false"].includes(process.env.STRIPE_LIVE_PAYMENTS_ENABLED ?? "false"), "STRIPE_LIVE_PAYMENTS_ENABLED must be true or false.");
check("database configured", Boolean(process.env.DATABASE_URL), "DATABASE_URL is required.");

let database;
if (process.env.DATABASE_URL) {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10_000 });
  try {
    database = (await pool.query(
      `select
        (select count(*)::int from payment_events where processed_at is null) as unprocessed_events,
        (select count(*)::int from payment_events where livemode=true) as live_events,
        (select count(*)::int from orders where livemode=true) as live_orders,
        (select count(*)::int from payments where livemode=true) as live_payments,
        (select count(*)::int from payments p join orders o on o.id=p.order_id where p.livemode<>o.livemode) as mode_mismatches,
        (select count(*)::int from disputes where status not in ('won','lost','warning_closed')) as open_disputes,
        (select count(*)::int from orders where license_review_required=true) as review_required,
        (select count(*)::int from orders o join payments p on p.order_id=o.id
          where o.license_grant_eligible=true and p.status in ('succeeded','partially_refunded')
          and not exists(select 1 from license_grants g where g.payment_id=p.id)) as paid_without_grants,
        (select count(*)::int from license_grants g
          join orders o on o.id=g.order_id join order_items i on i.id=g.order_item_id join payments p on p.id=g.payment_id
          left join licenses l on l.id=g.license_id
          where g.user_id<>o.user_id or i.order_id<>g.order_id or i.sku_id<>g.sku_id or p.order_id<>g.order_id
          or (g.license_id is not null and (l.user_id<>g.user_id or l.sku_id<>g.sku_id))) as invalid_provenance`,
    )).rows[0];
    check("webhook queue clear", database.unprocessed_events === 0, `${database.unprocessed_events} unprocessed event(s).`);
    check("no open disputes", database.open_disputes === 0, `${database.open_disputes} open dispute(s).`);
    check("no refund reviews", database.review_required === 0, `${database.review_required} order(s) require review.`);
    check("no missing grants", database.paid_without_grants === 0, `${database.paid_without_grants} eligible paid order(s) lack grants.`);
    check("grant provenance valid", database.invalid_provenance === 0, `${database.invalid_provenance} invalid grant provenance row(s).`);
    check("payment modes consistent", database.mode_mismatches === 0, `${database.mode_mismatches} payment/order mode mismatch(es).`);
  } catch (error) {
    check("database readiness query", false, error instanceof Error ? error.message : "Database query failed.");
  } finally {
    await pool.end();
  }
}

console.log(JSON.stringify({ ready: failures.length === 0, livePaymentsEnabled: process.env.STRIPE_LIVE_PAYMENTS_ENABLED === "true", checks, database }, null, 2));
if (failures.length) {
  console.error(`Commercial preflight failed: ${failures.join(", ")}.`);
  process.exitCode = 1;
}
