import { randomUUID } from "node:crypto";
import pg from "pg";
import { requireIsolatedLocalDatabase } from "./db/test-safety.mjs";

requireIsolatedLocalDatabase();
const iterations = Number(process.env.PCLR_CONCURRENCY_ITERATIONS ?? 100);
if (!Number.isInteger(iterations) || iterations < 100) throw new Error("PCLR_CONCURRENCY_ITERATIONS must be at least 100.");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 8 });
const stats = { iterations, duplicateEvents: 0, distinctGrantEvents: 0, paymentRefund: 0, repurchaseRefund: 0, disputeRefund: 0, sameSku: 0, reverseMultiProduct: 0, multiproductRollbacks: 0, deadlocks: 0, retries: 0, inconsistencies: 0 };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const transient = (error) => error?.code === "40P01" || error?.code === "40001";

async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("set local deadlock_timeout='100ms'");
    await client.query("set local lock_timeout='5s'");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (transient(error)) stats.deadlocks += 1;
    throw error;
  } finally {
    client.release();
  }
}

async function seedPayment(admin, userId, skuId, suffix = randomUUID()) {
  const orderId = randomUUID();
  const itemId = randomUUID();
  await admin.query(
    `insert into orders(id,order_number,user_id,status,currency,subtotal_minor,total_minor,provider,idempotency_key,license_grant_eligible)
     values($1,$2,$3,'paid','EUR',100,100,'stripe',$4,true)`,
    [orderId, `CON-${suffix}`, userId, `con:${suffix}`],
  );
  await admin.query(
    `insert into order_items(id,order_id,sku_id,quantity,unit_price_minor,currency,sku_code_snapshot,title_snapshot,locale_snapshot)
     values($1,$2,$3,1,100,'EUR','TEST','Test','pt-PT')`,
    [itemId, orderId, skuId],
  );
  const paymentId = (await admin.query(
    `insert into payments(order_id,provider,provider_payment_id,status,amount_minor,currency)
     values($1,'stripe',$2,'succeeded',100,'EUR') returning id`,
    [orderId, `pi_${suffix}`],
  )).rows[0].id;
  return { orderId, itemId, paymentId };
}

const admin = await pool.connect();
try {
  const userId = `concurrency-${randomUUID()}`;
  await admin.query(`insert into "user"(id,name,email,email_verified) values($1,'Concurrency',$2,true)`, [userId, `${userId}@example.invalid`]);
  const skus = (await admin.query("select id,code from skus where active order by code limit 2")).rows;
  if (skus.length < 2) throw new Error("Concurrency tests require two active SKUs.");

  for (let index = 0; index < iterations; index += 1) {
    const eventId = `evt_con_${randomUUID()}`;
    const interrupted = await pool.connect();
    try {
      await interrupted.query("begin");
      await interrupted.query(
        "insert into payment_events(provider,provider_event_id,event_type,payload,livemode) values('stripe',$1,'test.interrupted','{}',false)",
        [eventId],
      );
      await interrupted.query("rollback");
    } finally {
      interrupted.release();
    }
    if ((await admin.query("select 1 from payment_events where provider_event_id=$1", [eventId])).rowCount) stats.inconsistencies += 1;
    const process = () => transaction(async (client) => {
      await client.query(
        `insert into payment_events(provider,provider_event_id,event_type,payload,livemode)
         values('stripe',$1,'test.concurrent','{}',false) on conflict(provider,provider_event_id) do nothing`,
        [eventId],
      );
      const row = await client.query("select processed_at from payment_events where provider='stripe' and provider_event_id=$1 for update", [eventId]);
      if (row.rows[0].processed_at) return false;
      await delay(index % 3);
      await client.query("update payment_events set processed_at=now() where provider='stripe' and provider_event_id=$1", [eventId]);
      return true;
    });
    const processed = await Promise.all([process(), process()]);
    if (processed.filter(Boolean).length !== 1) stats.inconsistencies += 1;
    stats.duplicateEvents += 1;
  }

  for (let index = 0; index < iterations; index += 1) {
    const purchase = await seedPayment(admin, userId, skus[0].id);
    const first = await pool.connect();
    const second = await pool.connect();
    let committed = false;
    try {
      await first.query("begin"); await second.query("begin");
      await first.query("set local deadlock_timeout='100ms'"); await second.query("set local deadlock_timeout='100ms'");
      await first.query("select id from orders where id=$1 for update", [purchase.orderId]);
      const secondOrder = second.query("select id from orders where id=$1 for update", [purchase.orderId]);
      await delay(1);
      await first.query("select id from payments where id=$1 for update", [purchase.paymentId]);
      await first.query("commit");
      await secondOrder;
      await second.query("select id from payments where id=$1 for update", [purchase.paymentId]);
      await second.query("commit");
      committed = true;
      stats.paymentRefund += 1;
    } catch (error) {
      if (transient(error)) stats.deadlocks += 1;
      throw error;
    } finally {
      if (!committed) {
        await first.query("rollback").catch(() => undefined); await second.query("rollback").catch(() => undefined);
      }
      first.release(); second.release();
    }
  }

  const purchases = [await seedPayment(admin, userId, skus[0].id), await seedPayment(admin, userId, skus[0].id)];
  let firstGrantId;
  for (const purchase of purchases) {
    const eventId = `evt_grant_${randomUUID()}`;
    await admin.query("insert into payment_events(provider,provider_event_id,event_type,payload,livemode,processed_at) values('stripe',$1,'test.grant','{}',false,now())", [eventId]);
    await admin.query(
      "insert into license_grants(user_id,sku_id,order_id,order_item_id,payment_id,provider_event_id) values($1,$2,$3,$4,$5,$6)",
      [userId, skus[0].id, purchase.orderId, purchase.itemId, purchase.paymentId, eventId],
    );
    firstGrantId ??= (await admin.query("select id from license_grants where order_item_id=$1", [purchase.itemId])).rows[0].id;
  }
  for (let index = 0; index < iterations; index += 1) {
    const eventId = `evt_distinct_${randomUUID()}`;
    await transaction(async (client) => {
      await client.query("insert into payment_events(provider,provider_event_id,event_type,payload,livemode) values('stripe',$1,'test.distinct','{}',false)", [eventId]);
      const purchase = purchases[0];
      const inserted = await client.query(
        "insert into license_grants(user_id,sku_id,order_id,order_item_id,payment_id,provider_event_id) values($1,$2,$3,$4,$5,$6) on conflict(order_item_id) do nothing returning id",
        [userId, skus[0].id, purchase.orderId, purchase.itemId, purchase.paymentId, eventId],
      );
      if (inserted.rowCount !== 0) stats.inconsistencies += 1;
      await client.query(
        `insert into license_grant_events(grant_id,event_key,event_type,provider_event_id)
         select $1,$2,'granted',$3 where coalesce((
           select event_type from license_grant_events where grant_id=$1 order by sequence desc limit 1
         ),'') not in ('granted','reactivated') on conflict(event_key) do nothing`,
        [firstGrantId, `stripe:${eventId}:granted:${firstGrantId}`, eventId],
      );
      await client.query("update payment_events set processed_at=now() where provider_event_id=$1", [eventId]);
    });
    stats.distinctGrantEvents += 1;
  }
  const distinctTransitions = await admin.query("select count(*)::int count from license_grant_events where grant_id=$1", [firstGrantId]);
  if (distinctTransitions.rows[0].count !== 1) stats.inconsistencies += 1;
  for (let index = 0; index < iterations; index += 1) {
    await Promise.all([0, 1].map((purchaseIndex) => transaction(async (client) => {
      await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`license:${userId}:${skus[0].id}`]);
      await client.query("select id from license_grants where payment_id=$1 for update", [purchases[purchaseIndex].paymentId]);
      await delay(index % 2);
    })));
    stats.sameSku += 1;
  }

  const sortedKeys = skus.map((sku) => `license:${userId}:${sku.id}`).sort();
  for (let index = 0; index < iterations; index += 1) {
    await Promise.all([[...sortedKeys], [...sortedKeys].reverse()].map((requested) => transaction(async (client) => {
      for (const key of [...requested].sort()) await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [key]);
      await delay(index % 2);
    })));
    stats.reverseMultiProduct += 1;
  }

  for (let index = 0; index < iterations; index += 1) {
    const oldPurchase = purchases[0]; const newPurchase = purchases[1];
    await Promise.all([oldPurchase, newPurchase].map((purchase) => transaction(async (client) => {
      await client.query("select id from orders where id=$1 for update", [purchase.orderId]);
      await client.query("select id from payments where id=$1 for update", [purchase.paymentId]);
      await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`license:${userId}:${skus[0].id}`]);
      await client.query("select id from license_grants where payment_id=$1 for update", [purchase.paymentId]);
      await delay(index % 2);
    })));
    stats.repurchaseRefund += 1;
  }

  for (let index = 0; index < iterations; index += 1) {
    const purchase = await seedPayment(admin, userId, skus[1].id);
    await Promise.all(['refund','dispute'].map((kind) => transaction(async (client) => {
      await client.query("select id from orders where id=$1 for update", [purchase.orderId]);
      await client.query("select id from payments where id=$1 for update", [purchase.paymentId]);
      if (kind === 'refund') await client.query(
        "insert into refunds(payment_id,provider,provider_refund_id,status,amount_minor,currency) values($1,'stripe',$2,'succeeded',1,'EUR')",
        [purchase.paymentId, `re_${randomUUID()}`],
      );
      else await client.query(
        "insert into disputes(payment_id,provider,provider_dispute_id,status,amount_minor,currency) values($1,'stripe',$2,'needs_response',1,'EUR')",
        [purchase.paymentId, `dp_${randomUUID()}`],
      );
    })));
    const financial = await admin.query(
      "select (select count(*)::int from refunds where payment_id=$1) refunds,(select count(*)::int from disputes where payment_id=$1) disputes",
      [purchase.paymentId],
    );
    if (financial.rows[0].refunds !== 1 || financial.rows[0].disputes !== 1) stats.inconsistencies += 1;
    stats.disputeRefund += 1;
  }

  const multiOrder = randomUUID(); const multiPayment = randomUUID(); const multiEvent = `evt_multi_${randomUUID()}`;
  await admin.query(
    `insert into orders(id,order_number,user_id,status,currency,subtotal_minor,total_minor,provider,idempotency_key,license_grant_eligible)
     values($1,$2,$3,'paid','EUR',200,200,'stripe',$4,true)`,
    [multiOrder, `MULTI-${randomUUID()}`, userId, `multi:${randomUUID()}`],
  );
  const multiItems=[];
  for (const sku of skus) {
    const itemId=randomUUID(); multiItems.push({itemId,skuId:sku.id});
    await admin.query(
      "insert into order_items(id,order_id,sku_id,quantity,unit_price_minor,currency,sku_code_snapshot,title_snapshot,locale_snapshot) values($1,$2,$3,1,100,'EUR','TEST','Test','pt-PT')",
      [itemId,multiOrder,sku.id],
    );
  }
  await admin.query(
    "insert into payments(id,order_id,provider,provider_payment_id,status,amount_minor,currency) values($1,$2,'stripe',$3,'succeeded',200,'EUR')",
    [multiPayment,multiOrder,`pi_${randomUUID()}`],
  );
  await admin.query("insert into payment_events(provider,provider_event_id,event_type,payload,livemode) values('stripe',$1,'test.multi','{}',false)",[multiEvent]);
  for (let index=0;index<iterations;index+=1) {
    try {
      await transaction(async(client)=>{
        for(const item of multiItems) await client.query(
          "insert into license_grants(user_id,sku_id,order_id,order_item_id,payment_id,provider_event_id) values($1,$2,$3,$4,$5,$6)",
          [userId,item.skuId,multiOrder,item.itemId,multiPayment,multiEvent],
        );
        throw new Error('deliberate multiproduct interruption');
      });
    } catch(error) {
      if(error.message!=='deliberate multiproduct interruption') throw error;
    }
    if ((await admin.query("select 1 from license_grants where order_id=$1",[multiOrder])).rowCount) stats.inconsistencies+=1;
    stats.multiproductRollbacks+=1;
  }

  const invalid = await seedPayment(admin, userId, skus[0].id);
  const other = await seedPayment(admin, userId, skus[1].id);
  const invalidEvent = `evt_invalid_${randomUUID()}`;
  await admin.query("insert into payment_events(provider,provider_event_id,event_type,payload,livemode) values('stripe',$1,'test.invalid','{}',false)", [invalidEvent]);
  try {
    await admin.query(
      "insert into license_grants(user_id,sku_id,order_id,order_item_id,payment_id,provider_event_id) values($1,$2,$3,$4,$5,$6)",
      [userId, skus[0].id, invalid.orderId, invalid.itemId, other.paymentId, invalidEvent],
    );
    stats.inconsistencies += 1;
  } catch (error) {
    if (!String(error.message).includes("payment does not belong")) throw error;
  }

  if (stats.deadlocks || stats.inconsistencies) throw new Error(`Concurrency validation failed: ${JSON.stringify(stats)}`);
  console.log(`Phase E concurrency passed: ${JSON.stringify(stats)}`);
} finally {
  admin.release();
  await pool.end();
}
