import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

if (!existsSync(".env.local")) throw new Error(".env.local was not found in the project root.");
process.loadEnvFile(".env.local");
const key = process.env.STRIPE_API_KEY?.trim();
if (!key || (!key.startsWith("rk_test_") && !key.startsWith("sk_test_"))) {
  throw new Error("STRIPE_API_KEY must contain a Stripe Test Mode key.");
}

const child = spawn(
  process.platform === "win32" ? "stripe.cmd" : "stripe",
  ["listen", "--forward-to", "http://127.0.0.1:3000/api/stripe/webhook"],
  { env: process.env, stdio: "inherit" },
);
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exitCode = code ?? 1;
});
