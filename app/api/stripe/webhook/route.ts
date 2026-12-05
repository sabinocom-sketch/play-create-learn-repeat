import { NextResponse } from "next/server";
import type { PoolClient } from "pg";
import type Stripe from "stripe";
import { getPool } from "@/db";
import { monotonicPaymentState, type PaymentState } from "@/src/services/checkout-policy";
import { grantOrderLicenses, markPartialRefundReview, restoreDisputeGrants, transitionPaymentGrants } from "@/src/services/license-grants";
import { getStripe, requireWebhookSecret, stripeLivemode } from "@/src/services/stripe-config";

export const runtime = "nodejs";

function objectId(value: string | { id: string } | null | undefined): string | null {
  return typeof value === "string" ? value : value?.id ?? null;
}

function eventSummary(event: Stripe.Event): Record<string, unknown> {
  const object = event.data.object as unknown as Record<string, unknown>;
  return {
    objectId: typeof object.id === "string" ? object.id : null,
    objectType: typeof object.object === "string" ? object.object : null,
    requestId: event.request?.id ?? null,
    apiVersion: event.api_version ?? null,
  };
}

async function updatePaymentState(client: PoolClient, providerPaymentId: string, incoming: PaymentState, failureCode?: string | null) {
  const current = await client.query<{ id: string; order_id: string; status: PaymentState }>(
    "select id,order_id,status from payments where provider='stripe' and provider_payment_id=$1 and livemode=$2 for update",
    [providerPaymentId, stripeLivemode()],
  );
  if (!current.rows[0]) throw new Error(`Payment ${providerPaymentId} is not known yet.`);
  const next = monotonicPaymentState(current.rows[0].status, incoming);
  await client.query(
    "update payments set status=$1::payment_status,failure_code=case when $1::text='succeeded' then null when $1::text='failed' then coalesce($2,failure_code) else failure_code end,paid_at=case when $1::text='succeeded' then coalesce(paid_at,now()) else paid_at end,updated_at=now() where id=$3",
    [next, failureCode ?? null, current.rows[0].id],
  );
  if (next === "succeeded") await client.query("update orders set status='paid',updated_at=now() where id=$1 and status not in ('refunded','partially_refunded')", [current.rows[0].order_id]);
  if (next === "failed" || next === "cancelled") await client.query("update orders set status=$1::order_status,updated_at=now() where id=$2 and status='pending_payment'", [next === "failed" ? "failed" : "cancelled", current.rows[0].order_id]);
}

async function processCheckout(client: PoolClient, checkout: Stripe.Checkout.Session, eventType: string, providerEventId: string) {
  const orderId = checkout.metadata?.order_id ?? checkout.client_reference_id;
  const paymentIntentId = objectId(checkout.payment_intent);
  if (!orderId) throw new Error("Checkout Session has no order reference.");
  const order = await client.query<{ id: string; user_id: string; total_minor: number; currency: string; livemode: boolean }>("select id,user_id,total_minor,currency,livemode from orders where id=$1 for update", [orderId]);
  if (!order.rows[0]) throw new Error(`Order ${orderId} does not exist.`);
  if (checkout.livemode !== order.rows[0].livemode) throw new Error("Stripe checkout mode does not match the order mode.");
  if (checkout.metadata?.user_id && checkout.metadata.user_id !== order.rows[0].user_id) throw new Error("Stripe buyer does not match the server-side order owner.");
  if (checkout.amount_total !== null && checkout.amount_total !== order.rows[0].total_minor) throw new Error("Stripe amount does not match the server-side order total.");
  if (checkout.currency && checkout.currency.toUpperCase() !== order.rows[0].currency) throw new Error("Stripe currency does not match the server-side order currency.");

  if (eventType === "checkout.session.expired") {
    await client.query("update orders set status='cancelled',updated_at=now() where id=$1 and status='pending_payment'", [orderId]);
    return;
  }
  if (eventType === "checkout.session.async_payment_failed") {
    if (paymentIntentId) await updatePaymentState(client, paymentIntentId, "failed", "async_payment_failed");
    else await client.query("update orders set status='failed',updated_at=now() where id=$1 and status='pending_payment'", [orderId]);
    return;
  }
  if (!paymentIntentId) throw new Error("Completed Checkout Session has no PaymentIntent.");

  const succeeded = checkout.payment_status === "paid" || eventType === "checkout.session.async_payment_succeeded";
  const invoiceId = objectId(checkout.invoice);
  const presentment = (checkout as Stripe.Checkout.Session & { presentment_details?: { presentment_amount?: number; presentment_currency?: string } }).presentment_details;
  const country = checkout.customer_details?.address?.country ?? null;
  const tax = checkout.total_details?.amount_tax ?? null;
  await client.query(
    `insert into payments(order_id,provider,provider_payment_id,status,amount_minor,currency,provider_invoice_id,presentment_amount_minor,presentment_currency,tax_amount_minor,customer_country,paid_at,livemode)
     values($1,'stripe',$2,$3::payment_status,$4,$5,$6,$7,$8,$9,$10,case when $3::text='succeeded' then now() else null end,$11)
     on conflict(provider,livemode,provider_payment_id) do update set
       provider_invoice_id=coalesce(excluded.provider_invoice_id,payments.provider_invoice_id),
       presentment_amount_minor=coalesce(excluded.presentment_amount_minor,payments.presentment_amount_minor),
       presentment_currency=coalesce(excluded.presentment_currency,payments.presentment_currency),
       tax_amount_minor=coalesce(excluded.tax_amount_minor,payments.tax_amount_minor),
       customer_country=coalesce(excluded.customer_country,payments.customer_country),updated_at=now()`,
    [orderId, paymentIntentId, succeeded ? "succeeded" : "processing", order.rows[0].total_minor, order.rows[0].currency, invoiceId,
      presentment?.presentment_amount ?? null, presentment?.presentment_currency?.toUpperCase() ?? null, tax, country, checkout.livemode],
  );
  await updatePaymentState(client, paymentIntentId, succeeded ? "succeeded" : "processing");
  if (succeeded) {
    const payment = await client.query<{ id: string }>("select id from payments where provider='stripe' and provider_payment_id=$1 and livemode=$2", [paymentIntentId, checkout.livemode]);
    if (!payment.rows[0]) throw new Error(`Payment ${paymentIntentId} was not persisted.`);
    await grantOrderLicenses(client, orderId, payment.rows[0].id, providerEventId);
  }
}

async function processPaymentIntent(client: PoolClient, intent: Stripe.PaymentIntent, eventType: string) {
  const orderId = intent.metadata.order_id;
  // The Stripe account can also emit events for Invoicing or other integrations.
  // Only PaymentIntents explicitly linked to a platform order belong to this flow.
  if (!orderId) return;
  // Lock orders before payments in every payment flow. Checkout Session and
  // PaymentIntent events commonly arrive concurrently; a consistent lock
  // order prevents an order -> payment / payment -> order deadlock.
  const order = await client.query<{ total_minor: number; currency: string; livemode: boolean }>("select total_minor,currency,livemode from orders where id=$1 for update", [orderId]);
  if (!order.rows[0]) throw new Error(`Order ${orderId} does not exist.`);
  if (intent.livemode !== order.rows[0].livemode) throw new Error("Stripe PaymentIntent mode does not match the order mode.");
  if (intent.amount !== order.rows[0].total_minor || intent.currency.toUpperCase() !== order.rows[0].currency) throw new Error("PaymentIntent does not match the order amount and currency.");
  let state: PaymentState = "processing";
  if (eventType === "payment_intent.succeeded") state = "succeeded";
  else if (eventType === "payment_intent.payment_failed") state = "failed";
  else if (eventType === "payment_intent.canceled") state = "cancelled";
  await client.query(
    `insert into payments(order_id,provider,provider_payment_id,status,amount_minor,currency,failure_code,paid_at,livemode)
     values($1,'stripe',$2,$3::payment_status,$4,$5,$6,case when $3::text='succeeded' then now() else null end,$7)
     on conflict(provider,livemode,provider_payment_id) do nothing`,
    [orderId, intent.id, state, intent.amount, intent.currency.toUpperCase(), intent.last_payment_error?.code ?? null, intent.livemode],
  );
  await updatePaymentState(client, intent.id, state, intent.last_payment_error?.code ?? null);
}

async function updateChargeFinancials(client: PoolClient, charge: Stripe.Charge, balance: Stripe.BalanceTransaction | null, paymentIntentId: string) {
  return client.query(
    `update payments set provider_charge_id=$1,provider_balance_transaction_id=coalesce($2,provider_balance_transaction_id),
       fee_minor=coalesce($3,fee_minor),net_minor=coalesce($4,net_minor),settlement_currency=coalesce($5,settlement_currency),
       exchange_rate=coalesce($6,exchange_rate),updated_at=now()
      where provider='stripe' and provider_payment_id=$7 and livemode=$8`,
    [charge.id, balance?.id ?? null, balance?.fee ?? null, balance?.net ?? null, balance?.currency?.toUpperCase() ?? null,
      balance?.exchange_rate?.toString() ?? null, paymentIntentId, charge.livemode],
  );
}

async function lockOrderAndPaymentByProviderReference(client: PoolClient, paymentIntentId: string | null, chargeId: string | null) {
  const candidate = await client.query<{ id: string; order_id: string }>(
    `select id,order_id from payments
      where provider='stripe' and livemode=$3 and (($1::text is not null and provider_payment_id=$1) or ($2::text is not null and provider_charge_id=$2))`,
    [paymentIntentId, chargeId, stripeLivemode()],
  );
  if (!candidate.rows[0]) return null;
  await client.query("select id from orders where id=$1 for update", [candidate.rows[0].order_id]);
  const payment = await client.query<{ id: string; order_id: string; amount_minor: number; currency: string; status: string }>(
    "select id,order_id,amount_minor,currency,status from payments where id=$1 for update",
    [candidate.rows[0].id],
  );
  return payment.rows[0] ?? null;
}

async function processCharge(client: PoolClient, stripe: Stripe, charge: Stripe.Charge) {
  const paymentIntentId = objectId(charge.payment_intent);
  if (!paymentIntentId) return;
  let balance = typeof charge.balance_transaction === "object" ? charge.balance_transaction : null;
  if (!balance && typeof charge.balance_transaction === "string") balance = await stripe.balanceTransactions.retrieve(charge.balance_transaction);
  let updated = await updateChargeFinancials(client, charge, balance, paymentIntentId);
  if (!updated.rowCount) {
    const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
    if (!intent.metadata.order_id) return;
    await processPaymentIntent(client, intent, intent.status === "succeeded" ? "payment_intent.succeeded" : "payment_intent.processing");
    updated = await updateChargeFinancials(client, charge, balance, paymentIntentId);
    if (!updated.rowCount) throw new Error(`Charge ${charge.id} could not be matched after PaymentIntent reconciliation.`);
  }
}

async function processRefund(client: PoolClient, refund: Stripe.Refund, providerEventId: string) {
  const paymentIntentId = objectId(refund.payment_intent);
  const chargeId = objectId(refund.charge);
  const payment = await lockOrderAndPaymentByProviderReference(client, paymentIntentId, chargeId);
  if (!payment) throw new Error(`Refund ${refund.id} cannot be matched to a payment.`);
  const status = refund.status === "succeeded" ? "succeeded" : refund.status === "failed" ? "failed" : refund.status === "canceled" ? "cancelled" : "pending";
  await client.query(
    `insert into refunds(payment_id,provider,provider_refund_id,status,amount_minor,currency,reason,failure_reason,provider_created_at)
     values($1,'stripe',$2,$3,$4,$5,$6,$7,to_timestamp($8))
     on conflict(provider,provider_refund_id) do update set
       status=case when refunds.status in ('succeeded','failed','cancelled') then refunds.status else excluded.status end,
       failure_reason=case when refunds.status in ('succeeded','failed','cancelled') then refunds.failure_reason else coalesce(excluded.failure_reason,refunds.failure_reason) end,
       updated_at=now()`,
    [payment.id, refund.id, status, refund.amount, refund.currency.toUpperCase(), refund.reason ?? null, refund.failure_reason ?? null, refund.created],
  );
  const totals = await client.query<{ amount: number }>("select coalesce(sum(amount_minor),0)::int as amount from refunds where payment_id=$1 and status='succeeded'", [payment.id]);
  const refunded = totals.rows[0].amount;
  if (refunded > 0) {
    const next = refunded >= payment.amount_minor ? "refunded" : "partially_refunded";
    await client.query("update payments set status=$1::payment_status,updated_at=now() where id=$2", [next, payment.id]);
    await client.query("update orders set status=$1::order_status,license_review_required=$2,updated_at=now() where id=$3", [next, next === "partially_refunded", payment.order_id]);
    if (next === "refunded") await transitionPaymentGrants(client, payment.id, "refunded", providerEventId, "Stripe payment fully refunded");
    else await markPartialRefundReview(client, payment.order_id);
  }
}

async function processDispute(client: PoolClient, dispute: Stripe.Dispute, providerEventId: string) {
  const paymentIntentId = objectId(dispute.payment_intent);
  const chargeId = objectId(dispute.charge);
  const payment = await lockOrderAndPaymentByProviderReference(client, paymentIntentId, chargeId);
  if (!payment) throw new Error(`Dispute ${dispute.id} cannot be matched to a payment.`);
  if (dispute.amount <= 0 || dispute.amount > payment.amount_minor || dispute.currency.toUpperCase() !== payment.currency) {
    throw new Error(`Dispute ${dispute.id} does not match the payment amount and currency.`);
  }
  const final = ["won", "lost", "warning_closed"].includes(dispute.status);
  await client.query(
    `insert into disputes(payment_id,provider,provider_dispute_id,status,amount_minor,currency,reason,evidence_due_by,provider_created_at,closed_at)
     values($1,'stripe',$2,$3,$4,$5,$6,case when $7::bigint is null then null else to_timestamp($7) end,to_timestamp($8),case when $9 then now() else null end)
     on conflict(provider,provider_dispute_id) do update set
       status=case when disputes.status in ('won','lost','warning_closed') then disputes.status else excluded.status end,
       reason=coalesce(excluded.reason,disputes.reason),evidence_due_by=coalesce(excluded.evidence_due_by,disputes.evidence_due_by),
       closed_at=case when disputes.status in ('won','lost','warning_closed') then disputes.closed_at else excluded.closed_at end,updated_at=now()`,
    [payment.id, dispute.id, dispute.status, dispute.amount, dispute.currency.toUpperCase(), dispute.reason ?? null,
      dispute.evidence_details?.due_by ?? null, dispute.created, final],
  );
  const persisted = await client.query<{ status: string }>("select status from disputes where provider='stripe' and provider_dispute_id=$1", [dispute.id]);
  const effectiveStatus = persisted.rows[0]?.status ?? dispute.status;
  if (effectiveStatus === "lost") await transitionPaymentGrants(client, payment.id, "revoked", providerEventId, "Stripe dispute lost");
  else if (effectiveStatus === "won" || effectiveStatus === "warning_closed") await restoreDisputeGrants(client, payment.id, providerEventId);
  else await transitionPaymentGrants(client, payment.id, "suspended", providerEventId, "Stripe dispute open");
}

async function processEvent(client: PoolClient, stripe: Stripe, event: Stripe.Event) {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "checkout.session.async_payment_failed":
    case "checkout.session.expired":
      return processCheckout(client, event.data.object, event.type, event.id);
    case "payment_intent.processing":
    case "payment_intent.succeeded":
    case "payment_intent.payment_failed":
    case "payment_intent.canceled":
      return processPaymentIntent(client, event.data.object, event.type);
    case "charge.succeeded":
    case "charge.updated":
      return processCharge(client, stripe, event.data.object);
    case "refund.created":
    case "refund.updated":
    case "refund.failed":
      return processRefund(client, event.data.object, event.id);
    case "charge.dispute.created":
    case "charge.dispute.updated":
    case "charge.dispute.closed":
      return processDispute(client, event.data.object, event.id);
    default:
      return;
  }
}

export async function POST(request: Request) {
  const signature = request.headers.get("stripe-signature");
  if (!signature) return NextResponse.json({ error: "Missing Stripe signature." }, { status: 400 });
  const rawBody = await request.text();
  const stripe = getStripe();
  let event: Stripe.Event;
  try {
    event = await stripe.webhooks.constructEventAsync(rawBody, signature, requireWebhookSecret());
  } catch {
    return NextResponse.json({ error: "Invalid Stripe signature." }, { status: 400 });
  }
  if (event.livemode !== stripeLivemode()) return NextResponse.json({ error: "Stripe event mode does not match the application mode." }, { status: 400 });

  const pool = getPool();
  const summary = eventSummary(event);
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(
        `insert into payment_events(provider,provider_event_id,event_type,payload,event_created_at,livemode)
         values('stripe',$1,$2,$3,to_timestamp($4),$5) on conflict(provider,livemode,provider_event_id) do nothing`,
        [event.id, event.type, summary, event.created, event.livemode],
      );
      const claimed = await client.query<{ processed_at: Date | null }>(
        "select processed_at from payment_events where provider='stripe' and provider_event_id=$1 and livemode=$2 for update",
        [event.id, event.livemode],
      );
      if (claimed.rows[0]?.processed_at) {
        await client.query("commit");
        return NextResponse.json({ received: true, duplicate: true });
      }
      await processEvent(client, stripe, event);
      await client.query(
        "insert into audit_events(event_type,subject_type,subject_id,metadata) values('stripe_webhook_processed','stripe_event',$1,$2)",
        [event.id, { type: event.type, attempt }],
      );
      await client.query(
        "update payment_events set processed_at=now(),processing_error=null where provider='stripe' and provider_event_id=$1 and livemode=$2",
        [event.id, event.livemode],
      );
      await client.query("commit");
      return NextResponse.json({ received: true });
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
      if ((code === "40P01" || code === "40001") && attempt < maxAttempts) continue;
      const message = error instanceof Error ? error.message.slice(0, 1000) : "Unknown webhook processing error";
      await pool.query(
        `insert into payment_events(provider,provider_event_id,event_type,payload,event_created_at,livemode,processing_error)
         values('stripe',$1,$2,$3,to_timestamp($4),$5,$6)
         on conflict(provider,livemode,provider_event_id) do update set processing_error=excluded.processing_error
         where payment_events.processed_at is null`,
        [event.id, event.type, summary, event.created, event.livemode, message],
      );
      console.error("Stripe webhook processing failed", { eventId: event.id, type: event.type, attempt, error: message });
      return NextResponse.json({ error: "Webhook processing failed." }, { status: 500 });
    } finally {
      client.release();
    }
  }
  return NextResponse.json({ error: "Webhook processing failed." }, { status: 500 });
}
