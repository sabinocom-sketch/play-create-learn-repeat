import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { consumeOndasLaunch } from "@/src/services/ondas-access";
import { safeSecretMatch, validLaunchCode } from "@/src/services/ondas-access-core.mjs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const values = await headers(); if (!authorized(values)) return reply({ error: "unauthorized" }, 401);
  const body = await request.json().catch(() => null) as { code?: unknown } | null;
  const code = body?.code;
  if (typeof code !== "string" || !validLaunchCode(code)) return reply({ error: "invalid_code" }, 400);
  const entitlement = await consumeOndasLaunch(code, values.get("x-request-id"));
  return entitlement ? reply(entitlement, 200) : reply({ error: "invalid_or_expired_code" }, 403);
}
function authorized(headers: Headers) { const value = headers.get("authorization"); return value?.startsWith("Bearer ") === true && safeSecretMatch(value.slice(7), process.env.ONDAS_GATEWAY_SHARED_SECRET?.trim()); }
function reply(body: object, status: number) { return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } }); }
