import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import pg from "pg";

const baseUrl = "http://127.0.0.1:3100";
const databaseUrl = process.env.DATABASE_URL;
const secret = process.env.BETTER_AUTH_SECRET;
if (!databaseUrl || !secret) throw new Error("DATABASE_URL and BETTER_AUTH_SECRET are required.");

const ids = {
  activeUser: "phase-c-active",
  noLicenseUser: "phase-c-no-license",
  activeSession: "phase-c-session-active",
  noLicenseSession: "phase-c-session-no-license",
  expiredSession: "phase-c-session-expired",
  order: "10000000-0000-4000-8000-000000000001",
  orderItem: "10000000-0000-4000-8000-000000000002",
  license: "10000000-0000-4000-8000-000000000003",
};
const tokens = {
  active: "phase-c-active-token",
  noLicense: "phase-c-no-license-token",
  expired: "phase-c-expired-token",
};

const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
let server;

try {
  await prepareFixtures();
  server = spawn(process.execPath, ["dist/standalone/server.js"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: "3100",
      NODE_ENV: "production",
      BETTER_AUTH_URL: baseUrl,
    },
  });
  server.stdout.on("data", (chunk) => process.stderr.write(`[server] ${chunk}`));
  server.stderr.on("data", (chunk) => process.stderr.write(`[server] ${chunk}`));
  await waitForServer();

  const html = await readFile("protected/ondas/index.html", "utf8");
  const js = html.match(/src="([^"]+\.js)"/)?.[1];
  const css = html.match(/href="([^"]+\.css)"/)?.[1];
  if (!js || !css) throw new Error("Could not discover built Ondas JS/CSS assets.");
  const paths = {
    page: "/create/ondas",
    html: "/api/protected/ondas/index.html",
    js: normalizeAsset(js),
    css: normalizeAsset(css),
    other: "/api/protected/ondas/icon.svg",
    session: "/api/protected/ondas/_session",
  };

  const results = [];
  await record(results, "no-session-page", paths.page, null, 307, "/login?returnTo=/create/ondas");
  for (const key of ["html", "js", "css", "other"]) await record(results, `no-session-${key}`, paths[key], null, 401);

  const noLicenseCookie = cookie(tokens.noLicense);
  await record(results, "no-license-page", paths.page, noLicenseCookie, 307, "/library?access=denied");
  for (const key of ["html", "js", "css", "other"]) await record(results, `no-license-${key}`, paths[key], noLicenseCookie, 403);

  const activeCookie = cookie(tokens.active);
  await setLicense("active");
  await record(results, "active-page", paths.page, activeCookie, 200);
  for (const key of ["html", "js", "css", "other", "session"]) await record(results, `active-${key}`, paths[key], activeCookie, 200);

  await setLicense("suspended");
  await record(results, "suspended-page", paths.page, activeCookie, 307, "/library?access=denied");
  await record(results, "suspended-html", paths.html, activeCookie, 403);

  await setLicense("revoked");
  await record(results, "revoked-page", paths.page, activeCookie, 307, "/library?access=denied");
  await record(results, "revoked-html", paths.html, activeCookie, 403);

  await setLicense("active");
  await record(results, "open-session-before-revocation", paths.session, activeCookie, 200);
  await setLicense("revoked");
  await record(results, "open-session-after-revocation", paths.session, activeCookie, 403);

  const expiredCookie = cookie(tokens.expired);
  await record(results, "expired-session-page", paths.page, expiredCookie, 307, "/login?returnTo=/create/ondas");
  await record(results, "expired-session-html", paths.html, expiredCookie, 401);

  console.log(JSON.stringify({ generatedAt: new Date().toISOString(), baseUrl, paths, results }, null, 2));
} finally {
  if (server && server.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise((resolve) => server.once("exit", resolve));
  }
  await pool.end();
}

function normalizeAsset(asset) {
  if (asset.startsWith("/api/protected/ondas/")) return asset;
  return `/api/protected/ondas/${asset.replace(/^\.?\//, "")}`;
}

function cookie(token) {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return `__Secure-better-auth.session_token=${token}.${signature}`;
}

async function prepareFixtures() {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("delete from licenses where id=$1", [ids.license]);
    await client.query("delete from order_items where id=$1", [ids.orderItem]);
    await client.query("delete from orders where id=$1", [ids.order]);
    await client.query("delete from session where id in ($1,$2,$3)", [ids.activeSession, ids.noLicenseSession, ids.expiredSession]);
    await client.query("delete from \"user\" where id in ($1,$2)", [ids.activeUser, ids.noLicenseUser]);
    await client.query(`insert into "user" (id,name,email,email_verified) values
      ($1,'Phase C Active','phase-c-active@example.invalid',true),
      ($2,'Phase C No License','phase-c-no-license@example.invalid',true)`, [ids.activeUser, ids.noLicenseUser]);
    await client.query(`insert into session (id,expires_at,token,user_id) values
      ($1,now()+interval '1 hour',$2,$3),
      ($4,now()+interval '1 hour',$5,$6),
      ($7,now()-interval '1 minute',$8,$3)`, [
      ids.activeSession, tokens.active, ids.activeUser,
      ids.noLicenseSession, tokens.noLicense, ids.noLicenseUser,
      ids.expiredSession, tokens.expired,
    ]);
    await client.query(`insert into orders (id,order_number,user_id,status,currency,subtotal_minor,total_minor,provider,idempotency_key)
      values ($1,'PHASE-C-ORDER',$2,'paid','EUR',500,500,'test','phase-c-order')`, [ids.order, ids.activeUser]);
    await client.query(`insert into order_items (id,order_id,sku_id,quantity,unit_price_minor,currency,sku_code_snapshot,title_snapshot,locale_snapshot)
      values ($1,$2,'00000000-0000-4000-8000-000000000021',1,500,'EUR','ONDAS-BASE','Ondas','mul')`, [ids.orderItem, ids.order]);
    await client.query(`insert into licenses (id,user_id,sku_id,order_item_id,status)
      values ($1,$2,'00000000-0000-4000-8000-000000000021',$3,'active')`, [ids.license, ids.activeUser, ids.orderItem]);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function setLicense(status) {
  await pool.query("update licenses set status=$1::license_status, revoked_at=case when $1::text='revoked' then now() else null end, updated_at=now() where id=$2", [status, ids.license]);
}

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`Server exited early with code ${server.exitCode}.`);
    try {
      const response = await fetch(baseUrl, { redirect: "manual" });
      if (response.status > 0) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Standalone server did not become ready.");
}

async function record(results, name, path, cookieHeader, expectedStatus, expectedLocation) {
  const response = await fetch(`${baseUrl}${path}`, {
    redirect: "manual",
    headers: cookieHeader ? { cookie: cookieHeader } : {},
  });
  const location = response.headers.get("location");
  const result = { name, path, status: response.status, location };
  results.push(result);
  if (response.status !== expectedStatus) throw new Error(`${name}: expected HTTP ${expectedStatus}, received ${response.status}.`);
  if (expectedLocation && location !== expectedLocation) throw new Error(`${name}: expected Location ${expectedLocation}, received ${location}.`);
}
