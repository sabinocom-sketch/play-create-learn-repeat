import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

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
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
].join(",");
const stripeArgs = process.env.STRIPE_LISTEN_HELP === "true"
  ? ["listen", "--help"]
  : ["listen", "--events", events, "--forward-to", "http://127.0.0.1:5173/api/stripe/webhook"];
const windows = process.platform === "win32";
const child = spawn(
  windows ? (process.env.ComSpec ?? "cmd.exe") : "stripe",
  windows ? ["/d", "/s", "/c", "stripe", ...stripeArgs] : stripeArgs,
  { env: process.env, stdio: ["inherit", "pipe", "pipe"] },
);
for (const [stream, destination] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
  if (!stream) continue;
  createInterface({ input: stream }).on("line", (line) => {
    destination.write(`${line.replace(/whsec_[A-Za-z0-9]+/g, "whsec_[redacted]")}\n`);
  });
}
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exitCode = code ?? 1;
});
