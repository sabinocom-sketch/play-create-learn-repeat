import { createPool } from "./db/connection.mjs";
import { allocatePartialRefund } from "../src/services/partial-refund-admin.mjs";

const args = process.argv.slice(2);
const values = new Map();
const allocations = [];
let dryRun = false;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--dry-run") { dryRun = true; continue; }
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}.`);
  if (arg === "--allocate") {
    const separator = value.lastIndexOf(":");
    const orderItemId = value.slice(0, separator);
    const amountMinor = Number(value.slice(separator + 1));
    if (separator < 1 || !orderItemId || !Number.isSafeInteger(amountMinor)) throw new Error(`Invalid allocation ${value}. Use ORDER_ITEM_UUID:AMOUNT_MINOR.`);
    allocations.push({ orderItemId, amountMinor });
  } else if (["--refund", "--decision", "--reason"].includes(arg)) values.set(arg, value);
  else throw new Error(`Unknown option ${arg}.`);
  index += 1;
}

const refundReference = values.get("--refund");
if (!refundReference) {
  throw new Error("Usage: npm run refund:allocate -- --refund REFUND_ID [--allocate ORDER_ITEM_UUID:AMOUNT_MINOR ... --decision ID --reason TEXT] [--dry-run]");
}
if (process.env.ALLOW_TEST_DATABASE !== "true") throw new Error("Set ALLOW_TEST_DATABASE=true. This command is restricted to the authorised Stripe sandbox database.");

const pool = createPool();
const client = await pool.connect();
try {
  await client.query("begin");
  const refund = await client.query(
    `select r.id,r.provider_refund_id,r.status,r.amount_minor,r.currency,p.provider_payment_id,p.status payment_status,
      o.id order_id,o.status order_status,o.license_review_required
     from refunds r join payments p on p.id=r.payment_id join orders o on o.id=p.order_id
     where r.id::text=$1 or r.provider_refund_id=$1 for update of r,p,o`,
    [refundReference],
  );
  if (!refund.rows[0]) throw new Error(`Refund ${refundReference} was not found.`);
  const items = await client.query(
    `select i.id order_item_id,i.sku_code_snapshot sku,i.title_snapshot title,i.unit_price_minor,i.currency,
      coalesce((select sum(a.amount_minor)::int from refund_item_allocations a join refunds ar on ar.id=a.refund_id
        where a.order_item_id=i.id and ar.status='succeeded'),0) allocated_refund_minor,
      l.status license_status
     from order_items i left join license_grants g on g.order_item_id=i.id left join licenses l on l.id=g.license_id
     where i.order_id=$1 order by i.sku_code_snapshot`,
    [refund.rows[0].order_id],
  );
  console.log(JSON.stringify({ refund: refund.rows[0], products: items.rows }, null, 2));
  if (!allocations.length) {
    await client.query("rollback");
    console.log("Read-only inspection complete. Add --allocate, --decision and --reason to apply a decision.");
  } else {
    const decisionId = values.get("--decision");
    const reason = values.get("--reason");
    if (!decisionId || !reason) throw new Error("--decision and --reason are required when allocations are supplied.");
    const result = await allocatePartialRefund(client, refund.rows[0].id, allocations, decisionId, reason);
    if (dryRun) {
      await client.query("rollback");
      console.log(JSON.stringify({ dryRun: true, result }, null, 2));
    } else {
      await client.query("commit");
      console.log(JSON.stringify({ applied: true, result }, null, 2));
    }
  }
} catch (error) {
  await client.query("rollback").catch(() => undefined);
  throw error;
} finally {
  client.release();
  await pool.end();
}
