import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import pg from "pg";
import { requireIsolatedLocalDatabase } from "./db/test-safety.mjs";

requireIsolatedLocalDatabase();
const baseUrl = "http://127.0.0.1:3101";
const secret = process.env.BETTER_AUTH_SECRET || "phase-c1-isolated-test-secret-2026-000000000000";
const documents = [
  ["SUDOKU-200", "sudoku-200-desafios-pt.pdf"],
  ["MUSIC-L01-PT", "teoria-musical-licao-1-pt.pdf"],
  ["MUSIC-L02-PT", "teoria-musical-licao-2-pt.pdf"],
];
const suffix = randomUUID().slice(0, 8);
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const fixtures = { users: [], sessions: [], orders: [], items: [], licenses: [] };
let server;

try {
  const actors = await prepareFixtures();
  server = spawn(process.execPath, ["dist/standalone/server.js"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, HOST: "127.0.0.1", PORT: "3101", NODE_ENV: "production", BETTER_AUTH_URL: baseUrl, BETTER_AUTH_SECRET: secret },
  });
  server.stdout.on("data", (chunk) => process.stderr.write(`[server] ${chunk}`));
  server.stderr.on("data", (chunk) => process.stderr.write(`[server] ${chunk}`));
  await waitForServer();

  const results = [];
  for (let index = 0; index < documents.length; index += 1) {
    const [sku, filename] = documents[index];
    const path = `/api/protected/documents/${sku}`;
    const activeCookie = cookie(actors.licensed[index].token);
    const otherCookie = cookie(actors.licensed[(index + 1) % documents.length].token);
    const noLicenseCookie = cookie(actors.noLicense.token);
    const expiredCookie = cookie(actors.expired.token);
    const expectedBytes = await readFile(`products/documents/files/${filename}`);
    const expectedHash = sha256(expectedBytes);

    await expect(results, `${sku}: no session`, path, {}, 401);
    await expect(results, `${sku}: no license`, path, { cookie: noLicenseCookie }, 403);
    await expect(results, `${sku}: other product license`, path, { cookie: otherCookie }, 403);
    await expect(results, `${sku}: expired session`, path, { cookie: expiredCookie }, 401);

    const full = await expect(results, `${sku}: full inline`, path, { cookie: activeCookie }, 200);
    const fullBytes = Buffer.from(await full.arrayBuffer());
    assertHeader(full, "content-type", "application/pdf");
    assertHeader(full, "cache-control", "private, no-store, max-age=0");
    assertIncludes(full.headers.get("content-disposition"), "inline", `${sku}: inline disposition`);
    const fullContentLength = full.headers.get("content-length");
    if (fullContentLength !== null) assertEqual(Number(fullContentLength), expectedBytes.length, `${sku}: full content length`);
    assertEqual(fullBytes.length, expectedBytes.length, `${sku}: full body length`);
    assertEqual(sha256(fullBytes), expectedHash, `${sku}: full file hash`);

    const download = await expect(results, `${sku}: download`, `${path}?download=1`, { cookie: activeCookie }, 200);
    assertIncludes(download.headers.get("content-disposition"), "attachment", `${sku}: download disposition`);
    assertEqual(sha256(Buffer.from(await download.arrayBuffer())), expectedHash, `${sku}: download hash`);

    const range = await expect(results, `${sku}: valid range`, path, { cookie: activeCookie, range: "bytes=0-99" }, 206);
    const rangeContentLength = range.headers.get("content-length");
    if (rangeContentLength !== null) assertEqual(Number(rangeContentLength), 100, `${sku}: range length`);
    assertEqual(range.headers.get("content-range"), `bytes 0-99/${expectedBytes.length}`, `${sku}: content range`);
    const rangeBytes = Buffer.from(await range.arrayBuffer());
    assertEqual(rangeBytes.length, 100, `${sku}: range body length`);
    assertEqual(rangeBytes.compare(expectedBytes.subarray(0, 100)), 0, `${sku}: range bytes`);
    await expect(results, `${sku}: unauthorized range`, path, { range: "bytes=0-99" }, 401);
    await expect(results, `${sku}: unlicensed range`, path, { cookie: noLicenseCookie, range: "bytes=0-99" }, 403);
    await expect(results, `${sku}: invalid range`, path, { cookie: activeCookie, range: `bytes=${expectedBytes.length}-` }, 416);

    const licenseId = actors.licensed[index].licenseId;
    await setLicense(licenseId, "suspended");
    await expect(results, `${sku}: suspended`, path, { cookie: activeCookie }, 403);
    await setLicense(licenseId, "revoked");
    await expect(results, `${sku}: revoked`, path, { cookie: activeCookie }, 403);
    await setLicense(licenseId, "active");
  }

  await expect(results, "unknown SKU", "/api/protected/documents/UNKNOWN", {}, 404);
  await expectOneOf(results, "path traversal", "/api/protected/documents/%2e%2e%2fSUDOKU-200", {}, [400, 404]);
  for (const [, filename] of documents) {
    await expect(results, `public root blocked: ${filename}`, `/${filename}`, {}, 404);
    await expect(results, `public documents blocked: ${filename}`, `/documents/${filename}`, {}, 404);
    await expect(results, `source path blocked: ${filename}`, `/products/documents/files/${filename}`, {}, 404);
  }
  console.log(JSON.stringify({ generatedAt: new Date().toISOString(), baseUrl, results }, null, 2));
} finally {
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise((resolve) => server.once("exit", resolve));
  }
  await cleanup();
  await pool.end();
}

async function prepareFixtures() {
  const skuRows = await pool.query("select id,code from skus where code=any($1::text[])", [documents.map(([sku]) => sku)]);
  const skuIds = new Map(skuRows.rows.map((row) => [row.code, row.id]));
  if (skuIds.size !== documents.length) throw new Error("The isolated catalog is missing an approved PDF SKU.");
  const licensed = [];
  for (let index = 0; index < documents.length; index += 1) {
    const [sku] = documents[index];
    licensed.push(await createActor(`licensed-${index}`, skuIds.get(sku), sku, true));
  }
  return {
    licensed,
    noLicense: await createActor("no-license", null, null, true),
    expired: await createActor("expired", null, null, false),
  };
}

async function createActor(label, skuId, skuCode, validSession) {
  const userId = `phase-c1-${label}-${suffix}`;
  const sessionId = randomUUID();
  const token = `phase-c1-${label}-${suffix}-token`;
  fixtures.users.push(userId); fixtures.sessions.push(sessionId);
  await pool.query(`insert into "user" (id,name,email,email_verified) values ($1,$2,$3,true)`, [userId, `Phase C1 ${label}`, `${userId}@example.invalid`]);
  await pool.query(`insert into session (id,expires_at,token,user_id) values ($1,now()+($2::int * interval '1 minute'),$3,$4)`, [sessionId, validSession ? 60 : -1, token, userId]);
  if (!skuId) return { userId, token };
  const orderId = randomUUID(), itemId = randomUUID(), licenseId = randomUUID();
  fixtures.orders.push(orderId); fixtures.items.push(itemId); fixtures.licenses.push(licenseId);
  await pool.query(`insert into orders (id,order_number,user_id,status,currency,subtotal_minor,total_minor,provider,idempotency_key)
    values ($1,$2,$3,'paid','EUR',1,1,'test',$4)`, [orderId, `PHASE-C1-${label}-${suffix}`, userId, `phase-c1-${label}-${suffix}`]);
  await pool.query(`insert into order_items (id,order_id,sku_id,quantity,unit_price_minor,currency,sku_code_snapshot,title_snapshot,locale_snapshot)
    values ($1,$2,$3,1,1,'EUR',$4,$4,'pt-PT')`, [itemId, orderId, skuId, skuCode]);
  await pool.query(`insert into licenses (id,user_id,sku_id,order_item_id,status) values ($1,$2,$3,$4,'active')`, [licenseId, userId, skuId, itemId]);
  return { userId, token, licenseId };
}

async function setLicense(id, status) {
  await pool.query(`update licenses set status=$1::license_status,revoked_at=case when $1::text='revoked' then now() else null end,updated_at=now() where id=$2`, [status, id]);
}

async function cleanup() {
  if (fixtures.licenses.length) await pool.query("delete from licenses where id=any($1::uuid[])", [fixtures.licenses]);
  if (fixtures.items.length) await pool.query("delete from order_items where id=any($1::uuid[])", [fixtures.items]);
  if (fixtures.orders.length) await pool.query("delete from orders where id=any($1::uuid[])", [fixtures.orders]);
  if (fixtures.sessions.length) await pool.query("delete from session where id=any($1::text[])", [fixtures.sessions]);
  if (fixtures.users.length) await pool.query(`delete from "user" where id=any($1::text[])`, [fixtures.users]);
}

function cookie(token) {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `__Secure-better-auth.session_token=${token}.${signature}`;
}
function sha256(bytes) { return createHash("sha256").update(bytes).digest("hex"); }
async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Server exited early with code ${server.exitCode}.`);
    try { if ((await fetch(baseUrl)).status > 0) return; } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Standalone server did not become ready.");
}
async function expect(results, name, path, requestHeaders, status) {
  const response = await fetch(`${baseUrl}${path}`, { redirect: "manual", headers: requestHeaders });
  results.push({ name, path, status: response.status });
  assertEqual(response.status, status, `${name}: HTTP status`);
  return response;
}
async function expectOneOf(results, name, path, headers, statuses) {
  const response = await fetch(`${baseUrl}${path}`, { redirect: "manual", headers });
  results.push({ name, path, status: response.status });
  if (!statuses.includes(response.status)) throw new Error(`${name}: expected ${statuses.join(" or ")}, received ${response.status}.`);
}
function assertHeader(response, name, expected) { assertEqual(response.headers.get(name), expected, `Header ${name}`); }
function assertIncludes(actual, expected, label) { if (!actual?.includes(expected)) throw new Error(`${label}: expected ${actual} to include ${expected}.`); }
function assertEqual(actual, expected, label) { if (actual !== expected) throw new Error(`${label}: expected ${expected}, received ${actual}.`); }
