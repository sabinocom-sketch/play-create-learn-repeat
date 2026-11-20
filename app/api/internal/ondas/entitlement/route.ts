import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { revalidateOndasEntitlement } from "@/src/services/ondas-access";
import { safeSecretMatch } from "@/src/services/ondas-access-core.mjs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const values = await headers(), auth = values.get("authorization");
  if (!auth?.startsWith("Bearer ") || !safeSecretMatch(auth.slice(7), process.env.ONDAS_GATEWAY_SHARED_SECRET?.trim())) return reply(false, 401);
  const body = await request.json().catch(() => null) as { userId?: unknown } | null;
  if (typeof body?.userId !== "string" || body.userId.length > 255) return reply(false, 400);
  const active = await revalidateOndasEntitlement(body.userId); return reply(active, active ? 200 : 403);
}
function reply(active: boolean, status: number) { return NextResponse.json({ active }, { status, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } }); }
