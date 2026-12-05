import { createHash, randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import type Stripe from "stripe";
import { getPool } from "@/db";
import { getAuth } from "@/lib/auth";
import { normalizeCart, validCheckoutIdempotencyKey } from "@/src/services/checkout-policy";
import { automaticTaxEnabled, checkoutAccessFor, checkoutIntegrationIdentifier, digitalProductTaxCode, getStripe, invoiceCreationEnabled, licenseGrantEnabled, publicBaseUrl, stripeLivemode } from "@/src/services/stripe-config";

export const runtime = "nodejs";

type CatalogRow = {
  id: string;
  code: string;
  price_minor: number;
  currency: string;
  title: string;
  locale: string;
};

const attempts = new Map<string, number[]>();

function withinRateLimit(userId: string): boolean {
  const now = Date.now();
  const recent = (attempts.get(userId) ?? []).filter((time) => now - time < 60_000);
  if (recent.length >= 5) return false;
  recent.push(now);
  attempts.set(userId, recent);
  return true;
}

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
}

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export async function POST(request: Request) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) return jsonError("Authentication required.", 401);
  const access = checkoutAccessFor(session.user.email);
  if (!access.enabled) return jsonError(access.reason ?? "Checkout is disabled.", 503);
  if (!withinRateLimit(session.user.id)) return jsonError("Too many checkout attempts. Please wait a minute.", 429);

  let skus: ReturnType<typeof normalizeCart>;
  let clientKey: string;
  try {
    const body = await request.json() as { skus?: unknown; idempotencyKey?: unknown };
    skus = normalizeCart(body.skus);
    clientKey = validCheckoutIdempotencyKey(body.idempotencyKey);
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Invalid checkout request.", 400);
  }

  const idempotencyKey = `checkout:${createHash("sha256").update(`${session.user.id}:${clientKey}`).digest("hex")}`;
  const pool = getPool();
  const existing = await pool.query<{ id: string; provider_checkout_id: string | null }>(
    "select id,provider_checkout_id from orders where user_id=$1 and idempotency_key=$2",
    [session.user.id, idempotencyKey],
  );
  const stripe = getStripe();
  if (existing.rows[0]) {
    const priorItems = await pool.query<{ sku_code_snapshot: string }>(
      "select sku_code_snapshot from order_items where order_id=$1 order by sku_code_snapshot",
      [existing.rows[0].id],
    );
    const priorCart = priorItems.rows.map((row) => row.sku_code_snapshot).sort().join("|");
    const requestedCart = [...skus].sort().join("|");
    if (priorCart !== requestedCart) return jsonError("Idempotency key was already used for a different cart.", 409);
  }
  if (existing.rows[0]?.provider_checkout_id) {
    const checkout = await stripe.checkout.sessions.retrieve(existing.rows[0].provider_checkout_id);
    if (checkout.livemode !== stripeLivemode()) return jsonError("Stripe checkout mode does not match the application mode.", 500);
    if (checkout.status === "open" && checkout.url) return NextResponse.json({ url: checkout.url, reused: true }, { headers: { "Cache-Control": "private, no-store" } });
    return NextResponse.json({ error: "The previous Checkout Session is no longer open.", resetIdempotencyKey: true }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
  }

  const catalog = await pool.query<CatalogRow>(
    `select s.id,s.code,s.price_minor,s.currency,e.title,e.locale
       from skus s join product_editions e on e.id=s.product_edition_id join products p on p.id=e.product_id
      where s.code=any($1::text[]) and s.active=true and e.active=true and p.active=true`,
    [skus],
  );
  if (catalog.rowCount !== skus.length) return jsonError("One or more products are unavailable.", 409);
  const byCode = new Map(catalog.rows.map((row) => [row.code, row]));
  const ordered = skus.map((sku) => byCode.get(sku)!);
  if (ordered.some((row) => row.currency !== "EUR")) return jsonError("The catalog currency is inconsistent.", 500);

  const licensed = await pool.query<{ code: string }>(
    `select s.code from licenses l join skus s on s.id=l.sku_id
      where l.user_id=$1 and l.status='active' and s.code=any($2::text[])`,
    [session.user.id, skus],
  );
  if (licensed.rowCount) return jsonError(`Already licensed: ${licensed.rows.map((row) => row.code).join(", ")}.`, 409);

  const total = ordered.reduce((sum, row) => sum + row.price_minor, 0);
  const orderId = existing.rows[0]?.id ?? randomUUID();
  const orderNumber = `PCLR-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 8).toUpperCase()}`;
  const client = await pool.connect();
  try {
    await client.query("begin");
    if (existing.rows[0]) {
      const priorItems = await client.query<{ sku_code_snapshot: string; unit_price_minor: number }>(
        "select sku_code_snapshot,unit_price_minor from order_items where order_id=$1 order by sku_code_snapshot",
        [orderId],
      );
      const priorSignature = priorItems.rows.map((row) => `${row.sku_code_snapshot}:${row.unit_price_minor}`).sort().join("|");
      const requestedSignature = ordered.map((row) => `${row.code}:${row.price_minor}`).sort().join("|");
      if (priorSignature !== requestedSignature) throw new Error("Idempotency key was already used for a different cart.");
      await client.query("update orders set status='pending_payment',updated_at=now() where id=$1 and status='failed'", [orderId]);
    } else {
      await client.query(
        `insert into orders(id,order_number,user_id,status,currency,subtotal_minor,total_minor,provider,idempotency_key,license_grant_eligible,livemode)
         values($1,$2,$3,'pending_payment','EUR',$4,$4,'stripe',$5,$6,$7)`,
        [orderId, orderNumber, session.user.id, total, idempotencyKey, licenseGrantEnabled(), stripeLivemode()],
      );
      for (const row of ordered) {
        await client.query(
          `insert into order_items(order_id,sku_id,quantity,unit_price_minor,currency,sku_code_snapshot,title_snapshot,locale_snapshot)
           values($1,$2,1,$3,$4,$5,$6,$7)`,
          [orderId, row.id, row.price_minor, row.currency, row.code, row.title, row.locale],
        );
      }
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    if ((error as { code?: string }).code === "23505") {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const raced = await pool.query<{ id: string; provider_checkout_id: string | null }>("select id,provider_checkout_id from orders where user_id=$1 and idempotency_key=$2", [session.user.id, idempotencyKey]);
        if (raced.rows[0]?.provider_checkout_id) {
          const racedItems = await pool.query<{ sku_code_snapshot: string }>("select sku_code_snapshot from order_items where order_id=$1 order by sku_code_snapshot", [raced.rows[0].id]);
          const racedCart = racedItems.rows.map((row) => row.sku_code_snapshot).sort().join("|");
          const requestedCart = [...skus].sort().join("|");
          if (racedCart !== requestedCart) return jsonError("Idempotency key was already used for a different cart.", 409);
          const checkout = await stripe.checkout.sessions.retrieve(raced.rows[0].provider_checkout_id);
          if (checkout.livemode !== stripeLivemode()) return jsonError("Stripe checkout mode does not match the application mode.", 500);
          if (checkout.status === "open" && checkout.url) return NextResponse.json({ url: checkout.url, reused: true }, { headers: { "Cache-Control": "private, no-store" } });
          return NextResponse.json({ error: "The previous Checkout Session is no longer open.", resetIdempotencyKey: true }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
        }
        await wait(100);
      }
      return jsonError("Checkout creation is already in progress. Please retry.", 409);
    }
    throw error;
  } finally {
    client.release();
  }

  try {
    const taxCode = digitalProductTaxCode();
    const params: Stripe.Checkout.SessionCreateParams = {
      mode: "payment",
      origin_context: "web",
      integration_identifier: checkoutIntegrationIdentifier(orderId),
      adaptive_pricing: { enabled: true },
      automatic_tax: { enabled: automaticTaxEnabled() },
      billing_address_collection: "required",
      tax_id_collection: { enabled: true },
      customer_email: session.user.email,
      client_reference_id: orderId,
      line_items: ordered.map((row) => ({
        quantity: 1,
        price_data: {
          currency: "eur",
          unit_amount: row.price_minor,
          tax_behavior: "inclusive",
          product_data: { name: row.title, metadata: { sku: row.code }, ...(taxCode ? { tax_code: taxCode } : {}) },
        },
      })),
      success_url: `${publicBaseUrl()}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${publicBaseUrl()}/checkout/cancelled`,
      metadata: { order_id: orderId, user_id: session.user.id },
      payment_intent_data: { metadata: { order_id: orderId, user_id: session.user.id } },
      ...(invoiceCreationEnabled() ? { invoice_creation: { enabled: true, invoice_data: { metadata: { order_id: orderId } } } } : {}),
    };
    const checkout = await stripe.checkout.sessions.create(params, { idempotencyKey });
    if (checkout.livemode !== stripeLivemode() || !checkout.url) throw new Error("Stripe returned a Checkout Session for the wrong mode.");
    await pool.query(
      "update orders set provider_checkout_id=$1,checkout_expires_at=to_timestamp($2),updated_at=now() where id=$3",
      [checkout.id, checkout.expires_at, orderId],
    );
    return NextResponse.json({ url: checkout.url }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    await pool.query("update orders set status='failed',updated_at=now() where id=$1 and status='pending_payment'", [orderId]);
    console.error("Stripe Checkout Session creation failed", { orderId, error: error instanceof Error ? error.message : "Unknown error" });
    return jsonError("Unable to create a checkout session.", 502);
  }
}
