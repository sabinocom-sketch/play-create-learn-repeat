import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { getAuth } from "@/lib/auth";
import { issueOndasLaunch } from "@/src/services/ondas-access";
import { fixedWindowLimiter } from "@/src/services/ondas-access-core.mjs";
export const dynamic = "force-dynamic";
const allowed = fixedWindowLimiter({ limit: 10, windowMs: 60_000 });
export async function POST(request: Request) {
  const values = await headers(), session = await getAuth().api.getSession({ headers: values });
  if (!session) return NextResponse.redirect(new URL("/login?returnTo=/library/ondas", request.url), 303);
  if (!allowed(session.user.id)) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: noStore() });
  const appUrl = process.env.ONDAS_APP_URL?.trim(); if (!appUrl) throw new Error("ONDAS_APP_URL is required.");
  const grant = await issueOndasLaunch(session.user.id, values.get("x-request-id"));
  if (!grant) return NextResponse.redirect(new URL("/library?access=denied", request.url), 303);
  const callback = new URL("/auth/callback", appUrl); callback.searchParams.set("code", grant.code);
  return NextResponse.redirect(callback, 303);
}
function noStore() { return { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }; }
