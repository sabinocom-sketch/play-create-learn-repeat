import { randomUUID } from "node:crypto";
import pg from "pg";
import { requireIsolatedLocalDatabase } from "./db/test-safety.mjs";

requireIsolatedLocalDatabase();
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const client = await pool.connect();
try {
  const tables = await client.query("select count(*)::int as count from pg_tables where schemaname='public'");
  if (tables.rows[0].count !== 20) throw new Error(`Expected 20 tables after the partial-refund allocation migration, found ${tables.rows[0].count}.`);
  const columns = await client.query(
    `select table_name,column_name from information_schema.columns
      where table_schema='public' and (table_name,column_name) in
      (('orders','checkout_expires_at'),('payments','presentment_amount_minor'),('payments','provider_balance_transaction_id'),
       ('orders','livemode'),('payments','livemode'),('payment_events','event_created_at'),('payment_events','livemode'),('refunds','provider_refund_id'),('disputes','provider_dispute_id'),
       ('payments','provider_invoice_id'))`,
  );
  if (columns.rowCount !== 8) throw new Error("Phase D financial reconciliation columns are incomplete.");

  await client.query("begin");
  const userId = `phase-d-${randomUUID()}`;
  await client.query(`insert into "user"(id,name,email,email_verified) values($1,'Phase D','phase-d@example.invalid',true)`, [userId]);
  const sku = await client.query("select id from skus where code='SUDOKU-200'");
  if (!sku.rows[0]) throw new Error("Test catalog was not seeded.");
  const orderId = randomUUID();
  await client.query(
    `insert into orders(id,order_number,user_id,status,currency,subtotal_minor,total_minor,provider,idempotency_key)
     values($1,$2,$3,'pending_payment','EUR',200,200,'stripe',$4)`,
    [orderId, `TEST-${randomUUID()}`, userId, `test:${randomUUID()}`],
  );
  await client.query(
    `insert into order_items(order_id,sku_id,quantity,unit_price_minor,currency,sku_code_snapshot,title_snapshot,locale_snapshot)
     values($1,$2,1,200,'EUR','SUDOKU-200','Sudoku — 200 desafios','pt-PT')`,
    [orderId, sku.rows[0].id],
  );
  const payment = await client.query(
    `insert into payments(order_id,provider,provider_payment_id,status,amount_minor,currency,presentment_amount_minor,presentment_currency,
      provider_invoice_id,provider_charge_id,provider_balance_transaction_id,fee_minor,net_minor,settlement_currency,exchange_rate)
     values($1,'stripe',$2,'succeeded',200,'EUR',219,'USD',$3,$4,$5,30,170,'EUR',1.095) returning id`,
    [orderId, `pi_${randomUUID()}`, `in_${randomUUID()}`, `ch_${randomUUID()}`, `txn_${randomUUID()}`],
  );
  await client.query(
    "update payments set status=$1::payment_status,paid_at=case when $1::text='succeeded' then coalesce(paid_at,now()) else paid_at end where id=$2",
    ["succeeded", payment.rows[0].id],
  );
  await client.query(
    `insert into refunds(payment_id,provider,provider_refund_id,status,amount_minor,currency)
     values($1,'stripe',$2,'succeeded',100,'EUR')`,
    [payment.rows[0].id, `re_${randomUUID()}`],
  );
  await client.query(
    `insert into disputes(payment_id,provider,provider_dispute_id,status,amount_minor,currency,reason)
     values($1,'stripe',$2,'needs_response',100,'EUR','fraudulent')`,
    [payment.rows[0].id, `dp_${randomUUID()}`],
  );
  const eventId = `evt_${randomUUID()}`;
  await client.query(
    `insert into payment_events(provider,provider_event_id,event_type,payload,event_created_at,livemode,processed_at)
     values('stripe',$1,'payment_intent.succeeded','{}',now(),false,now())`,
    [eventId],
  );
  await client.query(
    `insert into payment_events(provider,provider_event_id,event_type,payload,livemode)
     values('stripe',$1,'payment_intent.succeeded','{}',false) on conflict(provider,provider_event_id) do nothing`,
    [eventId],
  );
  const counts = await client.query(
    "select (select count(*)::int from refunds where payment_id=$1) refunds,(select count(*)::int from disputes where payment_id=$1) disputes,(select count(*)::int from licenses where user_id=$2) licenses,(select count(*)::int from payment_events where provider_event_id=$3) events",
    [payment.rows[0].id, userId, eventId],
  );
  if (counts.rows[0].refunds !== 1 || counts.rows[0].disputes !== 1 || counts.rows[0].licenses !== 0 || counts.rows[0].events !== 1) {
    throw new Error(`Unexpected Phase D transactional state: ${JSON.stringify(counts.rows[0])}`);
  }
  await client.query("rollback");
  console.log("Phase D PostgreSQL regression passed (20 tables, idempotent events, dispute reconciliation, multi-currency reconciliation, partial refund, 0 licences). ");
} catch (error) {
  await client.query("rollback").catch(() => undefined);
  throw error;
} finally {
  client.release();
  await pool.end();
}
