import { currentEntitlementFromGrantStates } from "./license-grant-policy.mjs";

/** @typedef {"granted"|"suspended"|"reactivated"|"revoked"|"refunded"} GrantTransition */

export async function lockEntitlement(client, userId, skuId) {
  await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`license:${userId}:${skuId}`]);
}

export async function lockEntitlements(client, keys) {
  const ordered = [...new Map(keys.map((key) => [`${key.user_id}\0${key.sku_id}`, key])).values()]
    .sort((left, right) => `${left.user_id}\0${left.sku_id}`.localeCompare(`${right.user_id}\0${right.sku_id}`));
  for (const key of ordered) await lockEntitlement(client, key.user_id, key.sku_id);
}

/** @param {GrantTransition} transition */
export async function appendGrantEvent(client, grantId, transition, providerEventId, reason, metadata = undefined) {
  const latest = await client.query(
    "select event_type from license_grant_events where grant_id=$1 order by sequence desc limit 1",
    [grantId],
  );
  const current = latest.rows[0]?.event_type;
  const activeEquivalent = (state) => state === "granted" || state === "reactivated";
  if (current === transition || (activeEquivalent(current) && activeEquivalent(transition))) return false;
  const eventKey = `stripe:${providerEventId}:${transition}:${grantId}`;
  const inserted = await client.query(
    `insert into license_grant_events(grant_id,event_key,event_type,provider_event_id,reason,metadata)
     values($1,$2,$3,$4,$5,$6) on conflict(event_key) do nothing returning id`,
    [grantId, eventKey, transition, providerEventId, reason, metadata ?? null],
  );
  return Boolean(inserted.rowCount);
}

export async function reconcileCurrentLicense(client, userId, skuId, providerEventId) {
  await lockEntitlement(client, userId, skuId);
  const grants = await client.query(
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
  const current = await client.query(
    "select id,status,order_item_id from licenses where user_id=$1 and sku_id=$2 for update",
    [userId, skuId],
  );
  let licenseId = current.rows[0]?.id;
  if (!licenseId) {
    const inserted = await client.query(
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
      [licenseId, `stripe_${nextStatus}`, "Stripe entitlement reconciliation", { providerEventId, sourceGrantId: source.id }],
    );
  }
}

export async function transitionOrderItemGrant(client, orderItemId, refundId, transition, decisionId, reason, metadata = undefined) {
  if (!decisionId.trim() || !reason.trim()) throw new Error("A durable decision ID and reason are required.");
  const candidate = await client.query(
    "select id,user_id,sku_id,payment_id,order_id from license_grants where order_item_id=$1",
    [orderItemId],
  );
  const row = candidate.rows[0];
  if (!row) throw new Error(`No licence grant exists for order item ${orderItemId}.`);
  await client.query("select id from orders where id=$1 for update", [row.order_id]);
  await client.query("select id from payments where id=$1 for update", [row.payment_id]);
  const refund = await client.query("select id from refunds where id=$1 and payment_id=$2 and status='succeeded'", [refundId, row.payment_id]);
  if (!refund.rows[0]) throw new Error("The manual decision must reference a succeeded refund for the same payment.");
  await lockEntitlement(client, row.user_id, row.sku_id);
  const grant = await client.query("select id from license_grants where id=$1 for update", [row.id]);
  if (!grant.rows[0]) throw new Error(`Licence grant ${row.id} disappeared during reconciliation.`);
  await appendGrantEvent(client, row.id, transition, `manual:${decisionId}`, reason, { refundId, decisionId, ...metadata });
  await reconcileCurrentLicense(client, row.user_id, row.sku_id, `manual:${decisionId}`);
}
