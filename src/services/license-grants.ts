import "server-only";
import type { PoolClient } from "pg";
import { licenseFulfillmentPaused } from "./stripe-config";
import { appendGrantEvent, lockEntitlements, reconcileCurrentLicense } from "./license-grant-transitions.mjs";

type GrantTransition = "granted" | "suspended" | "reactivated" | "revoked" | "refunded";

type OrderRow = {
  id: string;
  user_id: string;
  status: string;
  total_minor: number;
  currency: string;
  license_grant_eligible: boolean;
};

export async function grantOrderLicenses(client: PoolClient, orderId: string, paymentId: string, providerEventId: string) {
  if (licenseFulfillmentPaused()) throw new Error("Licence fulfilment is temporarily paused; retry this event later.");
  const order = await client.query<OrderRow>(
    "select id,user_id,status,total_minor,currency,license_grant_eligible from orders where id=$1 for update",
    [orderId],
  );
  const row = order.rows[0];
  if (!row) throw new Error(`Order ${orderId} does not exist.`);
  if (!row.license_grant_eligible) return { granted: 0, ineligible: true };
  const payment = await client.query<{ id: string; order_id: string; status: string; amount_minor: number; currency: string }>(
    "select id,order_id,status,amount_minor,currency from payments where id=$1 for update",
    [paymentId],
  );
  const paid = payment.rows[0];
  if (!paid || paid.order_id !== row.id || paid.amount_minor !== row.total_minor || paid.currency !== row.currency) {
    throw new Error("Payment is not eligible for licence fulfilment.");
  }
  if (paid.status !== "succeeded" && paid.status !== "partially_refunded") return { granted: 0, financialState: paid.status };
  const refund = await client.query<{ amount: number }>(
    "select coalesce(sum(amount_minor),0)::int as amount from refunds where payment_id=$1 and status='succeeded'",
    [paymentId],
  );
  if (refund.rows[0].amount >= paid.amount_minor) return { granted: 0, refunded: true };
  const items = await client.query<{ id: string; sku_id: string }>(
    "select id,sku_id from order_items where order_id=$1 order by sku_id,id for update",
    [orderId],
  );
  if (!items.rowCount) throw new Error("Paid order has no items.");
  await lockEntitlements(client, items.rows.map((item) => ({ user_id: row.user_id, sku_id: item.sku_id })));
  for (const item of items.rows) {
    const inserted = await client.query<{ id: string }>(
      `insert into license_grants(user_id,sku_id,order_id,order_item_id,payment_id,provider_event_id)
       values($1,$2,$3,$4,$5,$6) on conflict(order_item_id) do nothing returning id`,
      [row.user_id, item.sku_id, orderId, item.id, paymentId, providerEventId],
    );
    const existing = inserted.rows[0] ? null : (await client.query<{ id: string; user_id: string; sku_id: string; order_id: string; payment_id: string }>(
      "select id,user_id,sku_id,order_id,payment_id from license_grants where order_item_id=$1 for update",
      [item.id],
    )).rows[0];
    if (!inserted.rows[0] && (!existing || existing.user_id !== row.user_id || existing.sku_id !== item.sku_id || existing.order_id !== orderId || existing.payment_id !== paymentId)) {
      throw new Error(`Existing licence grant for order item ${item.id} has incompatible provenance.`);
    }
    const grantId = inserted.rows[0]?.id ?? existing!.id;
    await appendGrantEvent(client, grantId, "granted", providerEventId, "Stripe payment confirmed");
    const dispute = await client.query<{ status: string }>(
      "select status from disputes where payment_id=$1 order by provider_created_at desc,id desc limit 1",
      [paymentId],
    );
    const disputeStatus = dispute.rows[0]?.status;
    if (disputeStatus === "lost") await appendGrantEvent(client, grantId, "revoked", providerEventId, "Existing Stripe dispute was lost");
    else if (disputeStatus && disputeStatus !== "won" && disputeStatus !== "warning_closed") {
      await appendGrantEvent(client, grantId, "suspended", providerEventId, "Existing Stripe dispute is open");
    }
    await reconcileCurrentLicense(client, row.user_id, item.sku_id, providerEventId);
  }
  return { granted: items.rowCount, disabled: false };
}

export async function markPartialRefundReview(client: PoolClient, orderId: string) {
  await client.query("update orders set license_review_required=true,updated_at=now() where id=$1", [orderId]);
}

export async function transitionPaymentGrants(client: PoolClient, paymentId: string, transition: Exclude<GrantTransition, "granted">, providerEventId: string, reason: string) {
  const candidates = await client.query<{ id: string; user_id: string; sku_id: string }>(
    "select id,user_id,sku_id from license_grants where payment_id=$1 order by user_id,sku_id,id",
    [paymentId],
  );
  await lockEntitlements(client, candidates.rows);
  const grants = await client.query<{ id: string; user_id: string; sku_id: string; state: GrantTransition }>(
    `select g.id,g.user_id,g.sku_id,
     coalesce((select event_type from license_grant_events where grant_id=g.id order by sequence desc limit 1),'granted') state
     from license_grants g where payment_id=$1 order by id for update`,
    [paymentId],
  );
  for (const grant of grants.rows) {
    if (transition === "suspended" && grant.state !== "granted" && grant.state !== "reactivated") continue;
    if (transition === "reactivated" && grant.state !== "suspended") continue;
    if (transition === "revoked" && grant.state === "refunded") continue;
    await appendGrantEvent(client, grant.id, transition, providerEventId, reason);
    await reconcileCurrentLicense(client, grant.user_id, grant.sku_id, providerEventId);
  }
}

export { allocatePartialRefund } from "./partial-refund-admin.mjs";

export async function restoreDisputeGrants(client: PoolClient, paymentId: string, providerEventId: string) {
  const payment = await client.query<{ status: string; amount_minor: number }>("select status,amount_minor from payments where id=$1 for update", [paymentId]);
  if (!payment.rows[0] || payment.rows[0].status === "refunded") return;
  const refund = await client.query<{ amount: number }>("select coalesce(sum(amount_minor),0)::int as amount from refunds where payment_id=$1 and status='succeeded'", [paymentId]);
  if (refund.rows[0].amount >= payment.rows[0].amount_minor) return;
  await transitionPaymentGrants(client, paymentId, "reactivated", providerEventId, "Stripe dispute resolved in seller's favour");
}
