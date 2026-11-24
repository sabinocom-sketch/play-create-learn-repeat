import { cp, mkdir, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const run = (script, args = []) => { const result = spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url)), ...args], { stdio: "inherit" }); if (result.error) throw result.error; if (result.status) process.exit(result.status); };
run("./build-ondas.mjs");
run("./run-framework.mjs", ["build"]);
const standaloneRoot = new URL("../dist/standalone/", import.meta.url);
await copyProtected("../protected/ondas/", "protected/ondas/");
await copyProtected("../products/documents/files/", "protected/documents/");

async function copyProtected(sourcePath, destinationPath) {
  const source = fileURLToPath(new URL(sourcePath, import.meta.url));
  const destination = fileURLToPath(new URL(destinationPath, standaloneRoot));
  try {
    await stat(standaloneRoot);
    await stat(source);
    await mkdir(destination, { recursive: true });
    await cp(source, destination, { recursive: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
