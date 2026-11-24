import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = process.env.PCLR_EMBEDDED_POSTGRES_ROOT;
if (!root) throw new Error("PCLR_EMBEDDED_POSTGRES_ROOT must point to the portable embedded-postgres installation.");
const moduleUrl = pathToFileURL(resolve(root, "node_modules/embedded-postgres/dist/index.js")).href;
const { default: EmbeddedPostgres } = await import(moduleUrl);
const port = 55439;
const database = new EmbeddedPostgres({
  databaseDir: join(tmpdir(), "pclr-phase-d-postgres-data"),
  user: "postgres",
  password: "phase-d-local-only",
  port,
  persistent: false,
  autoRehydrateSymlinks: true,
  onLog: () => undefined,
});
const env = {
  ...process.env,
  DATABASE_URL: `postgresql://postgres:phase-d-local-only@127.0.0.1:${port}/postgres`,
  ALLOW_TEST_DATABASE: "true",
};

try {
  await database.initialise();
  await database.start();
  for (const [command, args] of [
    [process.execPath, ["scripts/db/migrate.mjs"]],
    [process.execPath, ["scripts/db/seed.mjs"]],
    [process.execPath, ["scripts/db/verify.mjs"]],
    [process.execPath, ["scripts/test-phase-d-db.mjs"]],
  ]) {
    const result = spawnSync(command, args, { cwd: process.cwd(), env, encoding: "utf8" });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    if (result.status !== 0) throw new Error(`${args.join(" ")} failed with exit code ${result.status}.`);
  }
} finally {
  await database.stop().catch(() => undefined);
}
