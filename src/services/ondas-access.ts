import "server-only";
import { and, eq, gt, isNull } from "drizzle-orm";
import { getDb } from "@/db";
import { auditEvents, licenses, ondasLaunchGrants, skus } from "@/db/schema";
import { hasLicense } from "@/src/services/licenses";
import { createLaunchCode, hashLaunchCode, LAUNCH_TTL_MS, ONDAS_SKU } from "./ondas-access-core.mjs";

export async function issueOndasLaunch(userId: string, requestId?: string | null) {
  const [licensedSku] = await getDb().select({ id: skus.id }).from(licenses).innerJoin(skus, eq(licenses.skuId, skus.id))
    .where(and(eq(licenses.userId, userId), eq(licenses.status, "active"), eq(skus.code, ONDAS_SKU))).limit(1);
  if (!licensedSku) return null;
  const code = createLaunchCode(), expiresAt = new Date(Date.now() + LAUNCH_TTL_MS);
  const [grant] = await getDb().insert(ondasLaunchGrants).values({ codeHash: hashLaunchCode(code), userId, skuId: licensedSku.id, expiresAt }).returning({ id: ondasLaunchGrants.id });
  await getDb().insert(auditEvents).values({ actorUserId: userId, eventType: "ondas.launch.issued", subjectType: "ondas_launch_grant", subjectId: grant.id, requestId: requestId ?? null, metadata: { expiresAt: expiresAt.toISOString() } });
  return { code, expiresAt };
}

export async function consumeOndasLaunch(code: string, requestId?: string | null) {
  const now = new Date();
  return getDb().transaction(async (tx) => {
    const [grant] = await tx.update(ondasLaunchGrants).set({ consumedAt: now })
      .where(and(eq(ondasLaunchGrants.codeHash, hashLaunchCode(code)), isNull(ondasLaunchGrants.consumedAt), gt(ondasLaunchGrants.expiresAt, now)))
      .returning({ id: ondasLaunchGrants.id, userId: ondasLaunchGrants.userId });
    if (!grant) return null;
    const [active] = await tx.select({ id: licenses.id }).from(licenses).innerJoin(skus, eq(licenses.skuId, skus.id))
      .where(and(eq(licenses.userId, grant.userId), eq(licenses.status, "active"), eq(skus.code, ONDAS_SKU))).limit(1);
    await tx.insert(auditEvents).values({ actorUserId: grant.userId, eventType: active ? "ondas.launch.consumed" : "ondas.launch.denied", subjectType: "ondas_launch_grant", subjectId: grant.id, requestId: requestId ?? null, metadata: { reason: active ? "accepted" : "license_inactive" } });
    return active ? { userId: grant.userId, skuCode: ONDAS_SKU } : null;
  });
}

export const revalidateOndasEntitlement = (userId: string) => hasLicense(userId, ONDAS_SKU);
