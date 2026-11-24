import "server-only";
import Stripe from "stripe";
import { paymentsEnabled } from "./payments";

let stripeClient: Stripe | undefined;

export type CheckoutAccess = { enabled: boolean; reason?: string };

export function checkoutAccessFor(email: string): CheckoutAccess {
  if (paymentsEnabled) return { enabled: true };
  if (process.env.STRIPE_TEST_CHECKOUT_ENABLED !== "true") return { enabled: false, reason: "Checkout is disabled." };
  const allowed = new Set((process.env.STRIPE_TEST_ALLOWED_EMAILS ?? "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean));
  if (!allowed.has(email.trim().toLowerCase())) return { enabled: false, reason: "This account is not authorised for test checkout." };
  return { enabled: true };
}

export function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  if (!key) throw new Error("STRIPE_SECRET_KEY is required for Stripe operations.");
  if (!key.startsWith("sk_test_")) throw new Error("Only Stripe Test Mode secret keys are accepted during Phase D.");
  stripeClient ??= new Stripe(key, { maxNetworkRetries: 2, timeout: 20_000 });
  return stripeClient;
}

export function requireWebhookSecret(): string {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret?.startsWith("whsec_")) throw new Error("A Stripe Test Mode webhook signing secret is required.");
  return secret;
}

export function automaticTaxEnabled(): boolean {
  return process.env.STRIPE_AUTOMATIC_TAX_ENABLED === "true";
}

export function digitalProductTaxCode(): string | undefined {
  const code = process.env.STRIPE_TAX_CODE_DIGITAL_PRODUCTS?.trim();
  if (automaticTaxEnabled() && !code) throw new Error("STRIPE_TAX_CODE_DIGITAL_PRODUCTS is required when Stripe Tax is enabled.");
  return code || undefined;
}

export function publicBaseUrl(): string {
  return (process.env.BETTER_AUTH_URL ?? "http://localhost:3000").replace(/\/$/, "");
}
