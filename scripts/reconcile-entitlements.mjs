import pg from "pg";

const apply = process.argv.includes("--apply");
if (apply && process.env.ALLOW_ENTITLEMENT_RECONCILIATION !== "true") {
  throw new Error("Set ALLOW_ENTITLEMENT_RECONCILIATION=true explicitly before applying reconciliation.");
}
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const report = { mode: apply ? "apply" : "dry-run", unprocessedEvents: [], eligiblePaymentsWithoutGrants: [], invalidProvenance: [], entitlementDivergences: [], applied: 0 };

async function loadEntitlements(queryable, userId = null, skuId = null) {
  return (await queryable.query(
    `with latest as (
       select g.id,g.sequence,g.user_id,g.sku_id,g.order_item_id,
         case
           when p.status='refunded' or coalesce((select sum(r.amount_minor) from refunds r where r.payment_id=p.id and r.status='succeeded'),0)>=p.amount_minor then 'refunded'
           when (select d.status from disputes d where d.payment_id=p.id order by d.provider_created_at desc,d.id desc limit 1)='lost' then 'revoked'
           when coalesce((select d.status from disputes d where d.payment_id=p.id order by d.provider_created_at desc,d.id desc limit 1),'won') not in ('won','warning_closed') then 'suspended'
           when p.status not in ('succeeded','partially_refunded') then 'revoked'
           else coalesce((select e.event_type from license_grant_events e where e.grant_id=g.id order by e.sequence desc limit 1),'granted')
         end state
       from license_grants g join payments p on p.id=g.payment_id
     ), aggregated as (
       select user_id,sku_id,
         case when bool_or(state in ('granted','reactivated')) then 'active'
              when bool_or(state='suspended') then 'suspended'
              when bool_or(state='refunded') then 'refunded' else 'revoked' end expected_status,
         (array_agg(order_item_id order by
            case when state in ('granted','reactivated') then 0 when state='suspended' then 1 else 2 end,
            sequence desc))[1] source_order_item_id
       from latest group by user_id,sku_id
     )
     select * from aggregated
      where ($1::text is null or user_id=$1) and ($2::uuid is null or sku_id=$2)
      order by user_id,sku_id`,
    [userId, skuId],
  )).rows;
}

try {
  report.unprocessedEvents = (await pool.query(
    "select provider_event_id,event_type,received_at,processing_error from payment_events where processed_at is null order by received_at",
  )).rows;
  report.eligiblePaymentsWithoutGrants = (await pool.query(
    `select o.id order_id,p.id payment_id,p.provider_payment_id
       from orders o join payments p on p.order_id=o.id
      where o.license_grant_eligible and p.status in ('succeeded','partially_refunded')
        and not exists(select 1 from license_grants g where g.payment_id=p.id)
      order by o.created_at`,
  )).rows;
  report.invalidProvenance = (await pool.query(
    `select g.id from license_grants g
      join orders o on o.id=g.order_id join order_items i on i.id=g.order_item_id join payments p on p.id=g.payment_id
      left join licenses l on l.id=g.license_id
     where g.user_id<>o.user_id or i.order_id<>g.order_id or i.sku_id<>g.sku_id or p.order_id<>g.order_id
        or (g.license_id is not null and (l.user_id<>g.user_id or l.sku_id<>g.sku_id))`,
  )).rows;
  const entitlements = await loadEntitlements(pool);

  for (const expected of entitlements) {
    const current = (await pool.query("select id,status,order_item_id from licenses where user_id=$1 and sku_id=$2", [expected.user_id, expected.sku_id])).rows[0];
    const divergent = !current || current.status !== expected.expected_status || current.order_item_id !== expected.source_order_item_id;
    if (divergent) {
      report.entitlementDivergences.push({ ...expected, current: current ?? null });
    }
    if (!apply || !divergent) continue;
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [`license:${expected.user_id}:${expected.sku_id}`]);
      await client.query("select id from license_grants where user_id=$1 and sku_id=$2 order by sequence for update", [expected.user_id, expected.sku_id]);
      const refreshed = (await loadEntitlements(client, expected.user_id, expected.sku_id))[0];
      if (!refreshed) {
        await client.query("commit");
        continue;
      }
      const locked = await client.query("select id,status,order_item_id from licenses where user_id=$1 and sku_id=$2 for update", [expected.user_id, expected.sku_id]);
      const currentLocked = locked.rows[0];
      if (currentLocked && currentLocked.status === refreshed.expected_status && currentLocked.order_item_id === refreshed.source_order_item_id) {
        await client.query("commit");
        continue;
      }
      let licenseId = locked.rows[0]?.id;
      if (!licenseId) {
        licenseId = (await client.query(
          `insert into licenses(user_id,sku_id,order_item_id,status,revoked_at,reason)
           values($1,$2,$3,$4::license_status,case when $4='active' then null else now() end,'Recovery reconciliation') returning id`,
          [refreshed.user_id, refreshed.sku_id, refreshed.source_order_item_id, refreshed.expected_status],
        )).rows[0].id;
      } else {
        await client.query(
          `update licenses set order_item_id=$1,status=$2::license_status,
             revoked_at=case when $2='active' then null else coalesce(revoked_at,now()) end,
             reason=case when $2='active' then null else 'Recovery reconciliation' end,updated_at=now() where id=$3`,
          [refreshed.source_order_item_id, refreshed.expected_status, licenseId],
        );
      }
      await client.query("update license_grants set license_id=$1 where user_id=$2 and sku_id=$3 and license_id is null", [licenseId, refreshed.user_id, refreshed.sku_id]);
      await client.query(
        "insert into audit_events(event_type,subject_type,subject_id,metadata) values('entitlement_reconciled','user_sku',$1,$2)",
        [`${refreshed.user_id}:${refreshed.sku_id}`, { expectedStatus: refreshed.expected_status, sourceOrderItemId: refreshed.source_order_item_id }],
      );
      await client.query("commit");
      report.applied += 1;
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  await pool.end();
}
