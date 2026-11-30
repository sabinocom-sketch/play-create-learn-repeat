import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.env.PCLR_EMBEDDED_POSTGRES_ROOT ?? join(tmpdir(), "pclr-embedded-postgres-18.6");
const moduleUrl = pathToFileURL(resolve(root, "node_modules/embedded-postgres/dist/index.js")).href;
const { default: EmbeddedPostgres } = await import(moduleUrl);
const port = Number(process.env.PCLR_PHASE_D_PORT ?? "55439");
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("PCLR_PHASE_D_PORT must be a valid local TCP port.");
const localEnvPath = resolve(".env.local");
if (existsSync(localEnvPath)) process.loadEnvFile(localEnvPath);
const localRuntimeVars = {
  RENDER: "true",
  DATABASE_URL: `postgresql://postgres:phase-d-local-only@127.0.0.1:${port}/postgres`,
  ALLOW_TEST_DATABASE: "true",
  ALLOW_EXISTING_TEST_TRANSACTIONS: "true",
  BETTER_AUTH_URL: "http://127.0.0.1:5173",
  BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
  STRIPE_TEST_ALLOWED_EMAILS: [process.env.STRIPE_TEST_ALLOWED_EMAILS, "phase-d-second@example.invalid"].filter(Boolean).join(","),
};
const devVarsPath = resolve(".dev.vars");
const stripeVariableNames = [
  "STRIPE_API_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_TEST_CHECKOUT_ENABLED",
  "STRIPE_TEST_ALLOWED_EMAILS",
  "STRIPE_AUTOMATIC_TAX_ENABLED",
  "STRIPE_INVOICE_CREATION_ENABLED",
  "STRIPE_TEST_LICENSE_GRANT_ENABLED",
  "STRIPE_TAX_CODE_DIGITAL_PRODUCTS",
];
const localVariableNames = [...new Set([...Object.keys(localRuntimeVars), ...stripeVariableNames])];
const localVariableSet = new Set(localVariableNames);
const existingDevVars = existsSync(devVarsPath) ? readFileSync(devVarsPath, "utf8") : "";
const retainedDevVars = existingDevVars.split(/\r?\n/).filter((line) => {
  const name = line.match(/^\s*([^#=]+)=/)?.[1]?.trim();
  return !name || !localVariableSet.has(name);
});
const localDevVars = localVariableNames.flatMap((name) => {
  const value = localRuntimeVars[name] ?? process.env[name];
  if (value === undefined) return [];
  if (/\r|\n/.test(value)) throw new Error(`${name} must not contain line breaks.`);
  return [`${name}=${value}`];
});
writeFileSync(devVarsPath, [...retainedDevVars, ...localDevVars].join("\n").replace(/^\n+/, "") + "\n");
const localDataRoot = process.platform === "win32" && process.env.USERPROFILE
  ? join(process.env.USERPROFILE, "AppData", "Local")
  : (process.env.LOCALAPPDATA ?? tmpdir());
const databaseDir = process.env.PCLR_PHASE_D_DATABASE_DIR ?? join(localDataRoot, "pclr", "phase-d-postgres-data");
const database = new EmbeddedPostgres({
  databaseDir,
  user: "postgres",
  password: "phase-d-local-only",
  port,
  persistent: true,
  autoRehydrateSymlinks: true,
  onLog: (message) => {
    if (/\b(?:FATAL|PANIC|ERROR)\b/.test(String(message))) process.stderr.write(`[postgres] ${String(message)}\n`);
  },
});
const env = {
  ...process.env,
  ...localRuntimeVars,
};
const serve = process.argv.includes("--serve");
let runError;
let stopTimedOut = false;

try {
  if (!existsSync(join(databaseDir, "PG_VERSION"))) await database.initialise();
  await database.start();
  for (const [command, args] of [
    [process.execPath, ["scripts/db/migrate.mjs"]],
    [process.execPath, ["scripts/db/seed.mjs"]],
    [process.execPath, ["scripts/db/verify.mjs"]],
    [process.execPath, ["scripts/test-phase-d-db.mjs"]],
    [process.execPath, ["scripts/test-phase-e-db.mjs"]],
    [process.execPath, ["scripts/test-phase-e-recovery.mjs"]],
    [process.execPath, ["scripts/test-phase-e-concurrency.mjs"]],
  ]) {
    const result = spawnSync(command, args, { cwd: process.cwd(), env, encoding: "utf8" });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    if (result.status !== 0) throw new Error(`${args.join(" ")} failed with exit code ${result.status}.`);
  }
  if (serve) {
    console.log("Starting the local Phase D application at http://127.0.0.1:5173");
    const child = spawn(process.execPath, ["scripts/run-framework.mjs", "dev", "--host", "127.0.0.1"], { cwd: process.cwd(), env, stdio: "inherit" });
    await new Promise((resolvePromise, rejectPromise) => {
      const stop = () => child.kill("SIGINT");
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      child.once("error", rejectPromise);
      child.once("exit", (code, signal) => {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
        if (code === 0 || signal === "SIGINT" || signal === "SIGTERM") resolvePromise();
        else rejectPromise(new Error(`Local application exited with code ${code ?? "unknown"}.`));
      });
    });
  }
} catch (error) {
  runError = error;
} finally {
  const stopped = await Promise.race([
    database.stop().then(() => true).catch(() => false),
    new Promise((resolvePromise) => setTimeout(() => resolvePromise(false), 10_000)),
  ]);
  if (!stopped) {
    stopTimedOut = true;
    const pgCtl = join(root, "node_modules", "@embedded-postgres", "windows-x64", "native", "bin", process.platform === "win32" ? "pg_ctl.exe" : "pg_ctl");
    spawnSync(pgCtl, ["stop", "-D", databaseDir, "-m", "fast", "-w", "-t", "10"], { encoding: "utf8" });
  }
}
if (runError) {
  console.error(runError);
  if (stopTimedOut) process.exit(1);
  throw runError;
}
if (stopTimedOut) process.exit(0);
