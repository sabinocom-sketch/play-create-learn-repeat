import "server-only";
import Stripe from "stripe";
import { paymentsEnabled } from "./payments";

let stripeClient: Stripe | undefined;

export type CheckoutAccess = { enabled: boolean; reason?: string };

export function stripeLivemode(): boolean {
  return paymentsEnabled;
}

export function checkoutAccessFor(email: string): CheckoutAccess {
  if (paymentsEnabled) return { enabled: true };
  if (process.env.STRIPE_TEST_CHECKOUT_ENABLED !== "true") return { enabled: false, reason: "Checkout is disabled." };
  const allowed = new Set((process.env.STRIPE_TEST_ALLOWED_EMAILS ?? "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean));
  if (!allowed.has(email.trim().toLowerCase())) return { enabled: false, reason: "This account is not authorised for test checkout." };
  return { enabled: true };
}

export function getStripe(): Stripe {
  const key = (stripeLivemode()
    ? process.env.STRIPE_LIVE_API_KEY
    : process.env.STRIPE_TEST_API_KEY ?? process.env.STRIPE_API_KEY ?? process.env.STRIPE_SECRET_KEY)?.trim();
  if (!key) throw new Error(`${stripeLivemode() ? "STRIPE_LIVE_API_KEY" : "STRIPE_TEST_API_KEY"} is required for Stripe operations.`);
  const expectedPrefixes = stripeLivemode() ? ["rk_live_", "sk_live_"] : ["rk_test_", "sk_test_"];
  if (!expectedPrefixes.some((prefix) => key.startsWith(prefix))) {
    throw new Error(`Stripe ${stripeLivemode() ? "Live Mode" : "Test Mode"} requires a matching restricted or secret key.`);
  }
  stripeClient ??= new Stripe(key, { apiVersion: "2026-11-18.endive", maxNetworkRetries: 2, timeout: 20_000 });
  return stripeClient;
}

export function requireWebhookSecret(): string {
  const secret = (stripeLivemode()
    ? process.env.STRIPE_LIVE_WEBHOOK_SECRET
    : process.env.STRIPE_TEST_WEBHOOK_SECRET ?? process.env.STRIPE_WEBHOOK_SECRET)?.trim();
  if (!secret?.startsWith("whsec_")) throw new Error("A Stripe webhook signing secret is required.");
  return secret;
}

export function automaticTaxEnabled(): boolean {
  return process.env.STRIPE_AUTOMATIC_TAX_ENABLED === "true";
}

export function invoiceCreationEnabled(): boolean {
  return process.env.STRIPE_INVOICE_CREATION_ENABLED === "true";
}

export function licenseGrantEnabled(): boolean {
  return stripeLivemode() || process.env.STRIPE_TEST_LICENSE_GRANT_ENABLED === "true";
}

export function licenseFulfillmentPaused(): boolean {
  return process.env.STRIPE_TEST_LICENSE_FULFILLMENT_PAUSED === "true";
}

export function checkoutIntegrationIdentifier(orderId: string): string {
  const letters = orderId.toLowerCase().replace(/[^0-9a-f]/g, "").slice(0, 8)
    .replace(/[0-9a-f]/g, (value) => String.fromCharCode(97 + Number.parseInt(value, 16)));
  return `pclr_checkout_${letters}`;
}

export function digitalProductTaxCode(): string | undefined {
  const code = process.env.STRIPE_TAX_CODE_DIGITAL_PRODUCTS?.trim();
  if (automaticTaxEnabled() && !code) throw new Error("STRIPE_TAX_CODE_DIGITAL_PRODUCTS is required when Stripe Tax is enabled.");
  return code || undefined;
}

export function publicBaseUrl(): string {
  const url = (process.env.BETTER_AUTH_URL ?? "http://localhost:3000").replace(/\/$/, "");
  if (stripeLivemode() && !url.startsWith("https://")) throw new Error("Live payments require an HTTPS BETTER_AUTH_URL.");
  return url;
}
