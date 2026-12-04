import "server-only";
import type { PoolClient } from "pg";
import { licenseFulfillmentPaused } from "./stripe-config";
import { currentEntitlementFromGrantStates } from "./license-grant-policy.mjs";
import { remainingProductValue, shouldRevokeForRemainingValue, validateAllocationPlan } from "./partial-refund-policy.mjs";

type GrantTransition = "granted" | "suspended" | "reactivated" | "revoked" | "refunded";

type OrderRow = {
  id: string;
  user_id: string;
  status: string;
  total_minor: number;
  currency: string;
  license_grant_eligible: boolean;
};

async function lockEntitlement(client: PoolClient, userId: string, skuId: string) {
  await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`license:${userId}:${skuId}`]);
}

async function lockEntitlements(client: PoolClient, keys: Array<{ user_id: string; sku_id: string }>) {
  const ordered = [...new Map(keys.map((key) => [`${key.user_id}\0${key.sku_id}`, key])).values()]
    .sort((left, right) => `${left.user_id}\0${left.sku_id}`.localeCompare(`${right.user_id}\0${right.sku_id}`));
  for (const key of ordered) await lockEntitlement(client, key.user_id, key.sku_id);
}

async function appendGrantEvent(client: PoolClient, grantId: string, transition: GrantTransition, providerEventId: string, reason: string, metadata?: Record<string, unknown>) {
  const latest = await client.query<{ event_type: GrantTransition }>(
    "select event_type from license_grant_events where grant_id=$1 order by sequence desc limit 1",
    [grantId],
  );
  const current = latest.rows[0]?.event_type;
  const activeEquivalent = (state: GrantTransition | undefined) => state === "granted" || state === "reactivated";
  if (current === transition || (activeEquivalent(current) && activeEquivalent(transition))) return false;
  const eventKey = `stripe:${providerEventId}:${transition}:${grantId}`;
  const inserted = await client.query(
    `insert into license_grant_events(grant_id,event_key,event_type,provider_event_id,reason,metadata)
     values($1,$2,$3,$4,$5,$6) on conflict(event_key) do nothing returning id`,
    [grantId, eventKey, transition, providerEventId, reason, metadata ?? null],
  );
  return Boolean(inserted.rowCount);
}

async function reconcileCurrentLicense(client: PoolClient, userId: string, skuId: string, providerEventId: string) {
  await lockEntitlement(client, userId, skuId);
  const grants = await client.query<{ id: string; order_item_id: string; state: GrantTransition }>(
    `select g.id,g.order_item_id,
       coalesce((select e.event_type from license_grant_events e where e.grant_id=g.id order by e.sequence desc limit 1),'granted') as state
       from license_grants g where g.user_id=$1 and g.sku_id=$2 order by g.sequence desc for update`,
    [userId, skuId],
  );
  const active = grants.rows.find((grant) => grant.state === "granted" || grant.state === "reactivated");
  const suspended = grants.rows.find((grant) => grant.state === "suspended");
  const source = active ?? suspended ?? grants.rows[0];
  if (!source) return;
  const nextStatus = currentEntitlementFromGrantStates(grants.rows.map((grant) => grant.state));
  if (nextStatus === "none") return;
  const current = await client.query<{ id: string; status: string; order_item_id: string }>(
    "select id,status,order_item_id from licenses where user_id=$1 and sku_id=$2 for update",
    [userId, skuId],
  );
  let licenseId = current.rows[0]?.id;
  if (!licenseId) {
    const inserted = await client.query<{ id: string }>(
      `insert into licenses(user_id,sku_id,order_item_id,status,revoked_at,reason)
       values($1,$2,$3,$4::license_status,case when $4='active' then null else now() end,$5) returning id`,
      [userId, skuId, source.order_item_id, nextStatus, `Reconciled from Stripe event ${providerEventId}`],
    );
    licenseId = inserted.rows[0].id;
  } else {
    await client.query(
      `update licenses set order_item_id=$1,status=$2::license_status,
       revoked_at=case when $2='active' then null else coalesce(revoked_at,now()) end,
       reason=case when $2='active' then null else $3 end,updated_at=now() where id=$4`,
      [source.order_item_id, nextStatus, `Reconciled from Stripe event ${providerEventId}`, licenseId],
    );
  }
  await client.query("update license_grants set license_id=$1 where user_id=$2 and sku_id=$3 and license_id is null", [licenseId, userId, skuId]);
  if (!current.rows[0] || current.rows[0].status !== nextStatus || current.rows[0].order_item_id !== source.order_item_id) {
    await client.query(
      `insert into license_events(license_id,event_type,reason,metadata)
       values($1,$2,$3,$4)`,
      [licenseId, `stripe_${nextStatus}`, `Stripe entitlement reconciliation`, { providerEventId, sourceGrantId: source.id }],
    );
  }
}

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

export async function transitionOrderItemGrant(client: PoolClient, orderItemId: string, refundId: string, transition: "revoked" | "refunded", decisionId: string, reason: string, metadata?: Record<string, unknown>) {
  if (!decisionId.trim() || !reason.trim()) throw new Error("A durable decision ID and reason are required.");
  const candidate = await client.query<{ id: string; user_id: string; sku_id: string; payment_id: string; order_id: string }>(
    "select id,user_id,sku_id,payment_id,order_id from license_grants where order_item_id=$1",
    [orderItemId],
  );
  const row = candidate.rows[0];
  if (!row) throw new Error(`No licence grant exists for order item ${orderItemId}.`);
  await client.query("select id from orders where id=$1 for update", [row.order_id]);
  await client.query("select id from payments where id=$1 for update", [row.payment_id]);
  const refund = await client.query<{ id: string }>("select id from refunds where id=$1 and payment_id=$2 and status='succeeded'", [refundId, row.payment_id]);
  if (!refund.rows[0]) throw new Error("The manual decision must reference a succeeded refund for the same payment.");
  await lockEntitlement(client, row.user_id, row.sku_id);
  const grant = await client.query<{ id: string }>("select id from license_grants where id=$1 for update", [row.id]);
  if (!grant.rows[0]) throw new Error(`Licence grant ${row.id} disappeared during reconciliation.`);
  await appendGrantEvent(client, row.id, transition, `manual:${decisionId}`, reason, { refundId, decisionId, ...metadata });
  await reconcileCurrentLicense(client, row.user_id, row.sku_id, `manual:${decisionId}`);
}

type PartialRefundAllocation = { orderItemId: string; amountMinor: number };

export async function allocatePartialRefund(client: PoolClient, refundId: string, allocations: PartialRefundAllocation[], decisionId: string, reason: string) {
  const durableDecisionId = decisionId.trim();
  const durableReason = reason.trim();
  if (!durableDecisionId || !durableReason) throw new Error("A durable decision ID and reason are required.");

  const refund = await client.query<{
    id: string; payment_id: string; amount_minor: number; currency: string; order_id: string;
    payment_amount_minor: number; payment_status: string; order_status: string;
  }>(
    `select r.id,r.payment_id,r.amount_minor,r.currency,p.order_id,p.amount_minor payment_amount_minor,
      p.status payment_status,o.status order_status
     from refunds r join payments p on p.id=r.payment_id join orders o on o.id=p.order_id
     where r.id=$1 and r.status='succeeded' for update of r,p,o`,
    [refundId],
  );
  const financial = refund.rows[0];
  if (!financial) throw new Error("The allocation must reference a succeeded refund.");
  if (financial.payment_status !== "partially_refunded" || financial.order_status !== "partially_refunded") {
    throw new Error("Product allocation is allowed only while the payment and order are partially refunded.");
  }
  validateAllocationPlan(financial.amount_minor, allocations);

  const itemIds = allocations.map((allocation) => allocation.orderItemId);
  const items = await client.query<{ id: string; unit_price_minor: number; currency: string }>(
    `select id,unit_price_minor,currency from order_items
     where order_id=$1 and id=any($2::uuid[]) order by id for update`,
    [financial.order_id, itemIds],
  );
  if (items.rowCount !== allocations.length) throw new Error("Every allocation must reference a product from the refunded order.");
  const itemsById = new Map(items.rows.map((item) => [item.id, item]));
  for (const allocation of allocations) {
    const item = itemsById.get(allocation.orderItemId)!;
    if (item.currency !== financial.currency) throw new Error("Refund and product currencies must match.");
    const prior = await client.query<{ amount: number }>(
      `select coalesce(sum(a.amount_minor),0)::int amount from refund_item_allocations a
       join refunds r on r.id=a.refund_id
       where a.order_item_id=$1 and r.status='succeeded' and a.refund_id<>$2`,
      [allocation.orderItemId, refundId],
    );
    remainingProductValue(item.unit_price_minor, prior.rows[0].amount + allocation.amountMinor);
  }

  let inserted = 0;
  for (const allocation of allocations) {
    const result = await client.query(
      `insert into refund_item_allocations(refund_id,order_item_id,amount_minor,decision_id,reason)
       values($1,$2,$3,$4,$5) on conflict(refund_id,order_item_id) do nothing`,
      [refundId, allocation.orderItemId, allocation.amountMinor, durableDecisionId, durableReason],
    );
    inserted += result.rowCount ?? 0;
  }
  const persisted = await client.query<{ order_item_id: string; amount_minor: number; decision_id: string; reason: string }>(
    `select order_item_id,amount_minor,decision_id,reason from refund_item_allocations
     where refund_id=$1 order by order_item_id`,
    [refundId],
  );
  const requested = [...allocations].sort((left, right) => left.orderItemId.localeCompare(right.orderItemId));
  if (persisted.rowCount !== requested.length || persisted.rows.some((row, index) => {
    const expected = requested[index];
    return row.order_item_id !== expected.orderItemId || row.amount_minor !== expected.amountMinor
      || row.decision_id !== durableDecisionId || row.reason !== durableReason;
  })) throw new Error("This refund already has a different product allocation decision.");

  for (const allocation of allocations) {
    const item = itemsById.get(allocation.orderItemId)!;
    const cumulative = await client.query<{ amount: number }>(
      `select coalesce(sum(a.amount_minor),0)::int amount from refund_item_allocations a
       join refunds r on r.id=a.refund_id where a.order_item_id=$1 and r.status='succeeded'`,
      [allocation.orderItemId],
    );
    const remainingMinor = remainingProductValue(item.unit_price_minor, cumulative.rows[0].amount);
    if (shouldRevokeForRemainingValue(item.unit_price_minor, remainingMinor)) {
      await transitionOrderItemGrant(client, allocation.orderItemId, refundId, "refunded", durableDecisionId, durableReason, {
        allocatedMinor: allocation.amountMinor,
        cumulativeRefundedMinor: cumulative.rows[0].amount,
        productPriceMinor: item.unit_price_minor,
        remainingMinor,
      });
    }
  }

  const unresolved = await client.query<{ required: boolean }>(
    `select exists(
       select 1 from refunds r where r.payment_id=$1 and r.status='succeeded'
       and r.amount_minor<>(select coalesce(sum(a.amount_minor),0)::int from refund_item_allocations a where a.refund_id=r.id)
     ) required`,
    [financial.payment_id],
  );
  await client.query("update orders set license_review_required=$1,updated_at=now() where id=$2", [unresolved.rows[0].required, financial.order_id]);
  if (inserted > 0) {
    await client.query(
      `insert into audit_events(event_type,subject_type,subject_id,request_id,metadata)
       values('partial_refund_allocated','refund',$1,$2,$3)`,
      [refundId, durableDecisionId, { reason: durableReason, allocations }],
    );
  }
  return { refundedProducts: allocations.length, reviewRequired: unresolved.rows[0].required, idempotent: inserted === 0 };
}

export async function restoreDisputeGrants(client: PoolClient, paymentId: string, providerEventId: string) {
  const payment = await client.query<{ status: string; amount_minor: number }>("select status,amount_minor from payments where id=$1 for update", [paymentId]);
  if (!payment.rows[0] || payment.rows[0].status === "refunded") return;
  const refund = await client.query<{ amount: number }>("select coalesce(sum(amount_minor),0)::int as amount from refunds where payment_id=$1 and status='succeeded'", [paymentId]);
  if (refund.rows[0].amount >= payment.rows[0].amount_minor) return;
  await transitionPaymentGrants(client, paymentId, "reactivated", providerEventId, "Stripe dispute resolved in seller's favour");
}
