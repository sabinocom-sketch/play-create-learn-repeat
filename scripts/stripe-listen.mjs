import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

if (!existsSync(".env.local")) throw new Error(".env.local was not found in the project root.");
process.loadEnvFile(".env.local");
const key = process.env.STRIPE_API_KEY?.trim();
if (!key || (!key.startsWith("rk_test_") && !key.startsWith("sk_test_"))) {
  throw new Error("STRIPE_API_KEY must contain a Stripe Test Mode key.");
}

const events = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "checkout.session.expired",
  "payment_intent.processing",
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  "payment_intent.canceled",
  "charge.succeeded",
  "charge.updated",
  "refund.created",
  "refund.updated",
  "refund.failed",
].join(",");
const stripeArgs = process.env.STRIPE_LISTEN_HELP === "true"
  ? ["listen", "--help"]
  : ["listen", "--events", events, "--forward-to", "http://127.0.0.1:3000/api/stripe/webhook"];
const windows = process.platform === "win32";
const child = spawn(
  windows ? (process.env.ComSpec ?? "cmd.exe") : "stripe",
  windows ? ["/d", "/s", "/c", "stripe", ...stripeArgs] : stripeArgs,
  { env: process.env, stdio: "inherit" },
);
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exitCode = code ?? 1;
});
