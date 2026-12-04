import { randomUUID } from "node:crypto";
import pg from "pg";
import { requireIsolatedLocalDatabase } from "./db/test-safety.mjs";

requireIsolatedLocalDatabase();
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const client = await pool.connect();
try {
  const tables = await client.query("select count(*)::int count from pg_tables where schemaname='public'");
  if (tables.rows[0].count !== 20) throw new Error(`Expected 20 Phase E tables, found ${tables.rows[0].count}.`);
  await client.query("begin");
  const userId = `phase-e-${randomUUID()}`;
  await client.query(`insert into "user"(id,name,email,email_verified) values($1,'Phase E',$2,true)`, [userId, `${userId}@example.invalid`]);
  const sku = await client.query("select id from skus where code='MUSIC-L01-PT'");
  if (!sku.rows[0]) throw new Error("Test catalog was not seeded.");

  const createPurchase = async (eligible) => {
    const orderId = randomUUID();
    const itemId = randomUUID();
    await client.query(
      `insert into orders(id,order_number,user_id,status,currency,subtotal_minor,total_minor,provider,idempotency_key,license_grant_eligible)
       values($1,$2,$3,'paid','EUR',100,100,'stripe',$4,$5)`,
      [orderId, `TEST-${randomUUID()}`, userId, `test:${randomUUID()}`, eligible],
    );
    await client.query(
      `insert into order_items(id,order_id,sku_id,quantity,unit_price_minor,currency,sku_code_snapshot,title_snapshot,locale_snapshot)
       values($1,$2,$3,1,100,'EUR','MUSIC-L01-PT','Lição 1','pt-PT')`,
      [itemId, orderId, sku.rows[0].id],
    );
    const payment = await client.query(
      `insert into payments(order_id,provider,provider_payment_id,status,amount_minor,currency) values($1,'stripe',$2,'succeeded',100,'EUR') returning id`,
      [orderId, `pi_${randomUUID()}`],
    );
    const eventId = `evt_${randomUUID()}`;
    await client.query(
      "insert into payment_events(provider,provider_event_id,event_type,payload,livemode,processed_at) values('stripe',$1,'checkout.session.completed','{}',false,now())",
      [eventId],
    );
    return { orderId, itemId, paymentId: payment.rows[0].id, eventId };
  };

  const historical = await createPurchase(false);
  const first = await createPurchase(true);
  const license = await client.query(
    `insert into licenses(user_id,sku_id,order_item_id,status) values($1,$2,$3,'active') returning id`,
    [userId, sku.rows[0].id, first.itemId],
  );
  const firstGrant = await client.query(
    `insert into license_grants(user_id,sku_id,license_id,order_id,order_item_id,payment_id,provider_event_id)
     values($1,$2,$3,$4,$5,$6,$7) returning id`,
    [userId, sku.rows[0].id, license.rows[0].id, first.orderId, first.itemId, first.paymentId, first.eventId],
  );
  await client.query(
    "insert into license_grant_events(grant_id,event_key,event_type) values($1,$2,'granted')",
    [firstGrant.rows[0].id, `grant:${randomUUID()}`],
  );
  const distinctEvent = `evt_${randomUUID()}`;
  await client.query(
    "insert into payment_events(provider,provider_event_id,event_type,payload,livemode,processed_at) values('stripe',$1,'checkout.session.async_payment_succeeded','{}',false,now())",
    [distinctEvent],
  );
  const repeatedGrant = await client.query(
    `insert into license_grants(user_id,sku_id,license_id,order_id,order_item_id,payment_id,provider_event_id)
     values($1,$2,$3,$4,$5,$6,$7) on conflict(order_item_id) do nothing returning id`,
    [userId, sku.rows[0].id, license.rows[0].id, first.orderId, first.itemId, first.paymentId, distinctEvent],
  );
  if (repeatedGrant.rowCount !== 0) throw new Error("A distinct Stripe event duplicated the immutable grant.");
  const preservedGrant = await client.query("select id,provider_event_id from license_grants where order_item_id=$1", [first.itemId]);
  if (preservedGrant.rows[0].provider_event_id !== first.eventId) throw new Error("The original grant provenance was overwritten.");
  await client.query(
    "insert into license_grant_events(grant_id,event_key,event_type,provider_event_id) values($1,$2,'granted',$3)",
    [preservedGrant.rows[0].id, `stripe:${distinctEvent}:granted:${preservedGrant.rows[0].id}`, distinctEvent],
  );

  const second = await createPurchase(true);
  const secondGrant = await client.query(
    `insert into license_grants(user_id,sku_id,license_id,order_id,order_item_id,payment_id,provider_event_id)
     values($1,$2,$3,$4,$5,$6,$7) returning id`,
    [userId, sku.rows[0].id, license.rows[0].id, second.orderId, second.itemId, second.paymentId, second.eventId],
  );
  await client.query("insert into license_grant_events(grant_id,event_key,event_type) values($1,$2,'granted')", [secondGrant.rows[0].id, `grant:${randomUUID()}`]);
  await client.query("insert into license_grant_events(grant_id,event_key,event_type) values($1,$2,'refunded')", [firstGrant.rows[0].id, `refund:${randomUUID()}`]);
  const valid = await client.query(
    `select count(*)::int count from license_grants g where g.user_id=$1 and g.sku_id=$2 and
     (select event_type from license_grant_events where grant_id=g.id order by sequence desc limit 1) in ('granted','reactivated')`,
    [userId, sku.rows[0].id],
  );
  if (valid.rows[0].count !== 1) throw new Error("Refunding an old grant invalidated a later valid purchase.");

  const historicalState = await client.query("select license_grant_eligible from orders where id=$1", [historical.orderId]);
  if (historicalState.rows[0].license_grant_eligible !== false) throw new Error("Historical order unexpectedly became eligible.");

  await client.query("savepoint atomicity");
  try {
    await client.query("insert into license_grant_events(grant_id,event_key,event_type) values($1,$2,'revoked')", [secondGrant.rows[0].id, "duplicate-key"]);
    await client.query("insert into license_grant_events(grant_id,event_key,event_type) values($1,$2,'revoked')", [secondGrant.rows[0].id, "duplicate-key"]);
    throw new Error("Expected the unique event key to reject a duplicate.");
  } catch (error) {
    if (error.message.startsWith("Expected")) throw error;
    await client.query("rollback to savepoint atomicity");
  }
  const rolledBack = await client.query("select count(*)::int count from license_grant_events where event_key='duplicate-key'");
  if (rolledBack.rows[0].count !== 0) throw new Error("Failed entitlement transaction was not rolled back completely.");

  await client.query("rollback");
  console.log("Phase E PostgreSQL validation passed (20 tables, historical exclusion, repurchase provenance, idempotency and rollback). ");
} catch (error) {
  await client.query("rollback").catch(() => undefined);
  throw error;
} finally {
  client.release();
  await pool.end();
}
