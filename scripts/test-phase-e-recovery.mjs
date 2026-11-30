import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import pg from "pg";
import { requireIsolatedLocalDatabase } from "./db/test-safety.mjs";

requireIsolatedLocalDatabase();
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const activeUserId = `recovery-active-${randomUUID()}`;
const refundedUserId = `recovery-refunded-${randomUUID()}`;

async function seedScenario(client, { userId, paymentStatus, licenseStatus, refunded }) {
  const sku = (await client.query("select id from skus where code='MUSIC-L02-PT'")).rows[0];
  const orderId = randomUUID();
  const itemId = randomUUID();
  const eventId = `evt_recovery_${randomUUID()}`;
  await client.query(`insert into "user"(id,name,email,email_verified) values($1,'Recovery',$2,true)`, [userId, `${userId}@example.invalid`]);
  await client.query(
    `insert into orders(id,order_number,user_id,status,currency,subtotal_minor,total_minor,provider,idempotency_key,license_grant_eligible)
     values($1,$2,$3,'paid','EUR',100,100,'stripe',$4,true)`,
    [orderId, `REC-${randomUUID()}`, userId, `rec:${randomUUID()}`],
  );
  await client.query(
    `insert into order_items(id,order_id,sku_id,quantity,unit_price_minor,currency,sku_code_snapshot,title_snapshot,locale_snapshot)
     values($1,$2,$3,1,100,'EUR','MUSIC-L02-PT','Lição 2','pt-PT')`, [itemId, orderId, sku.id],
  );
  const paymentId = (await client.query(
    "insert into payments(order_id,provider,provider_payment_id,status,amount_minor,currency) values($1,'stripe',$2,$3,100,'EUR') returning id",
    [orderId, `pi_${randomUUID()}`, paymentStatus],
  )).rows[0].id;
  if (refunded) {
    await client.query(
      "insert into refunds(payment_id,provider,provider_refund_id,status,amount_minor,currency) values($1,'stripe',$2,'succeeded',100,'EUR')",
      [paymentId, `re_${randomUUID()}`],
    );
  }
  await client.query("insert into payment_events(provider,provider_event_id,event_type,payload,livemode,processed_at) values('stripe',$1,'test.recovery','{}',false,now())", [eventId]);
  const grantId = (await client.query(
    "insert into license_grants(user_id,sku_id,order_id,order_item_id,payment_id,provider_event_id) values($1,$2,$3,$4,$5,$6) returning id",
    [userId, sku.id, orderId, itemId, paymentId, eventId],
  )).rows[0].id;
  await client.query("insert into license_grant_events(grant_id,event_key,event_type,provider_event_id) values($1,$2,'granted',$3)", [grantId, `stripe:${eventId}:granted:${grantId}`, eventId]);
  await client.query(
    "insert into licenses(user_id,sku_id,order_item_id,status,revoked_at,reason) values($1,$2,$3,$4::license_status,case when $4::license_status='active' then null else now() end,'Recovery regression scenario')",
    [userId, sku.id, itemId, licenseStatus],
  );
}

const client = await pool.connect();
try {
  await seedScenario(client, { userId: activeUserId, paymentStatus: "succeeded", licenseStatus: "revoked", refunded: false });
  await seedScenario(client, { userId: refundedUserId, paymentStatus: "refunded", licenseStatus: "refunded", refunded: true });
} finally {
  client.release();
  await pool.end();
}

const run = (args, extra = {}) => spawnSync(process.execPath, ["scripts/reconcile-entitlements.mjs", ...args], {
  cwd: process.cwd(), env: { ...process.env, ...extra }, encoding: "utf8",
});
const dry = run([]);
if (dry.status !== 0 || !dry.stdout.includes(activeUserId) || dry.stdout.includes(`"user_id": "${refundedUserId}"`)) {
  throw new Error(dry.stderr || dry.stdout || "Dry-run did not isolate the legitimate active entitlement divergence.");
}
const applied = run(["--apply"], { ALLOW_ENTITLEMENT_RECONCILIATION: "true" });
if (applied.status !== 0 || !applied.stdout.includes('"applied": 1')) throw new Error(applied.stderr || applied.stdout || "Recovery apply failed.");
const after = run([]);
if (after.status !== 0) throw new Error(after.stderr || "Post-recovery dry-run failed.");
const report = JSON.parse(after.stdout);
if (report.entitlementDivergences.some((entry) => entry.user_id === activeUserId || entry.user_id === refundedUserId)) {
  throw new Error("Recovery was not financially safe and idempotent.");
}
const verificationPool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
try {
  const states = await verificationPool.query("select user_id,status from licenses where user_id=any($1::text[]) order by user_id", [[activeUserId, refundedUserId]]);
  const byUser = new Map(states.rows.map((row) => [row.user_id, row.status]));
  if (byUser.get(activeUserId) !== "active") throw new Error("The eligible paid entitlement was not recovered.");
  if (byUser.get(refundedUserId) !== "refunded") throw new Error("A fully refunded entitlement was reactivated.");
} finally {
  await verificationPool.end();
}
console.log("Phase E recovery passed (financial authority, explicit apply, audit and idempotent second dry-run). ");
