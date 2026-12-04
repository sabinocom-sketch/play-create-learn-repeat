import { transitionOrderItemGrant } from "./license-grant-transitions.mjs";
import { remainingProductValue, shouldRevokeForRemainingValue, validateAllocationPlan } from "./partial-refund-policy.mjs";

export async function allocatePartialRefund(client, refundId, allocations, decisionId, reason) {
  const durableDecisionId = decisionId.trim();
  const durableReason = reason.trim();
  if (!durableDecisionId || !durableReason) throw new Error("A durable decision ID and reason are required.");
  const refund = await client.query(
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
  const items = await client.query(
    `select id,unit_price_minor,currency from order_items
     where order_id=$1 and id=any($2::uuid[]) order by id for update`,
    [financial.order_id, itemIds],
  );
  if (items.rowCount !== allocations.length) throw new Error("Every allocation must reference a product from the refunded order.");
  const itemsById = new Map(items.rows.map((item) => [item.id, item]));
  for (const allocation of allocations) {
    const item = itemsById.get(allocation.orderItemId);
    if (item.currency !== financial.currency) throw new Error("Refund and product currencies must match.");
    const prior = await client.query(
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
  const persisted = await client.query(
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
    const item = itemsById.get(allocation.orderItemId);
    const cumulative = await client.query(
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
  const unresolved = await client.query(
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
