import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { createConnection, createServer } from "node:net";

const embeddedRoot = process.env.EMBEDDED_POSTGRES_ROOT;
if (!embeddedRoot) throw new Error("EMBEDDED_POSTGRES_ROOT is required.");
const moduleUrl = pathToFileURL(join(embeddedRoot, "node_modules", "embedded-postgres", "dist", "index.js")).href;
const { default: EmbeddedPostgres } = await import(moduleUrl);
const databaseDir = join(process.env.TEMP || process.cwd(), `pclr-phase-c1-pg-${process.pid}`);
const port = await reservePort();
const user = "postgres";
const password = randomBytes(24).toString("hex");
const database = "pclr_phase_c1";
const pg = new EmbeddedPostgres({
  databaseDir, port, user, password, persistent: false,
  authMethod: "scram-sha-256", autoRehydrateSymlinks: true,
  postgresFlags: ["-c", "listen_addresses=127.0.0.1"],
  onLog: (message) => process.stderr.write(`[postgres] ${String(message)}\n`),
  onError: (message) => process.stderr.write(`[postgres:error] ${String(message)}\n`),
});
let platformServer;

try {
  await pg.initialise();
  await pg.start();
  await waitForTcpPort(port);
  await pg.createDatabase(database);
  const databaseUrl = `postgres://${user}:${password}@127.0.0.1:${port}/${database}`;
  const env = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    ALLOW_TEST_DATABASE: "true",
    BETTER_AUTH_SECRET: "phase-c-test-secret-only-2026-00000000000000000000000000000000",
    BETTER_AUTH_URL: "http://localhost:3100",
    RENDER: "true",
  };

  run(process.execPath, ["scripts/db/migrate.mjs"], env);
  run(process.execPath, ["scripts/test-phase-c1-catalog.mjs"], env);
  run(process.execPath, ["scripts/test-phase-c1-http.mjs"], env);
  run(process.execPath, ["scripts/test-phase-c-http.mjs"], env);

  platformServer = spawn(process.execPath, ["dist/standalone/server.js"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...env, HOST: "127.0.0.1", PORT: "3100", NODE_ENV: "production" },
  });
  platformServer.stdout.on("data", (chunk) => process.stderr.write(`[platform] ${chunk}`));
  platformServer.stderr.on("data", (chunk) => process.stderr.write(`[platform:error] ${chunk}`));
  await waitForServer(platformServer, "http://localhost:3100");
  const playwright = join(process.cwd(), "products", "ondas", "node_modules", ".bin", "playwright.cmd");
  run(playwright, ["test", "--config", "playwright.platform.config.ts"], { ...env, PLATFORM_BASE_URL: "http://localhost:3100" }, join(process.cwd(), "products", "ondas"));
  console.log(JSON.stringify({ postgres: "18.6 portable", catalog: "passed", http: "passed", playwright: "passed" }, null, 2));
} finally {
  if (platformServer && platformServer.exitCode === null) {
    platformServer.kill("SIGTERM");
    await new Promise((resolve) => platformServer.once("exit", resolve));
  }
  try { await pg.stop(); } catch {}
  await removeWithRetry(databaseDir);
}

function run(command, args, env, cwd = process.cwd()) {
  const result = spawnSync(command, args, { cwd, env, stdio: "inherit", shell: process.platform === "win32" && command.endsWith(".cmd") });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed with exit code ${result.status}.`);
}

async function waitForServer(server, url) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Platform server exited with code ${server.exitCode}.`);
    try { if ((await fetch(url, { redirect: "manual" })).status > 0) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Platform server did not become ready.");
}

async function reservePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const selectedPort = typeof address === "object" && address ? address.port : 0;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (!selectedPort) throw new Error("Unable to reserve a local PostgreSQL port.");
  return selectedPort;
}

async function waitForTcpPort(selectedPort) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const connected = await new Promise((resolve) => {
      const socket = createConnection({ host: "127.0.0.1", port: selectedPort });
      socket.setTimeout(250);
      socket.once("connect", () => { socket.destroy(); resolve(true); });
      socket.once("error", () => resolve(false));
      socket.once("timeout", () => { socket.destroy(); resolve(false); });
    });
    if (connected) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`PostgreSQL did not start on port ${selectedPort}.`);
}

async function removeWithRetry(target) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
      return;
    } catch (error) {
      if (attempt === 7) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}
