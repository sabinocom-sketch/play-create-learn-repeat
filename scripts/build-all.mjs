import { cp, mkdir, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const run = (script, args = []) => { const result = spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], { stdio: "inherit" }); if (result.error) throw result.error; if (result.status) process.exit(result.status); };
run("./build-ondas.mjs");
run("./run-framework.mjs", ["build"]);
const source = fileURLToPath(new URL("../protected/ondas/", import.meta.url));
const standaloneRoot = new URL("../dist/standalone/", import.meta.url);
const standalone = fileURLToPath(new URL("protected/ondas/", standaloneRoot));
try { await stat(standaloneRoot); await mkdir(standalone, { recursive: true }); await cp(source, standalone, { recursive: true }); } catch (error) { if (error.code !== "ENOENT") throw error; }
