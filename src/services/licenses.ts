import "server-only";
import { headers } from "next/headers";
import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { licenses, productEditions, products, skus } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { activeLicensesForUser } from "./license-policy.mjs";

export type LibraryCategory = "play" | "create" | "learn";

export type UserLicense = {
  id: string;
  userId: string;
  status: "active";
  skuCode: string;
  productCode: string;
  title: string;
  locale: string;
  category: LibraryCategory;
  publishable: boolean;
  grantedAt: Date;
};

export class AuthenticationRequiredError extends Error {
  constructor() { super("Authentication is required."); this.name = "AuthenticationRequiredError"; }
}

export class LicenseRequiredError extends Error {
  constructor(public readonly skuCode: string) { super(`An active license is required for ${skuCode}.`); this.name = "LicenseRequiredError"; }
}

export async function getUserLicenses(userId: string): Promise<UserLicense[]> {
  if (!userId) return [];
  const rows = await getDb().select({
    id: licenses.id,
    userId: licenses.userId,
    status: licenses.status,
    skuCode: skus.code,
    productCode: products.code,
    title: productEditions.title,
    locale: productEditions.locale,
    productType: products.type,
    publishable: productEditions.publishable,
    grantedAt: licenses.grantedAt,
  }).from(licenses)
    .innerJoin(skus, eq(licenses.skuId, skus.id))
    .innerJoin(productEditions, eq(skus.productEditionId, productEditions.id))
    .innerJoin(products, eq(productEditions.productId, products.id))
    .where(and(eq(licenses.userId, userId), eq(licenses.status, "active")))
    .orderBy(licenses.grantedAt);

  return activeLicensesForUser(rows, userId).map((row: typeof rows[number]) => ({
    id: row.id,
    userId: row.userId,
    status: "active",
    skuCode: row.skuCode,
    productCode: row.productCode,
    title: row.title,
    locale: row.locale,
    category: categoryFor(row.productType),
    publishable: row.publishable,
    grantedAt: row.grantedAt,
  }));
}

export async function hasLicense(userId: string, skuCode: string): Promise<boolean> {
  if (!userId || !skuCode) return false;
  const [row] = await getDb().select({ id: licenses.id }).from(licenses)
    .innerJoin(skus, eq(licenses.skuId, skus.id))
    .where(and(eq(licenses.userId, userId), eq(licenses.status, "active"), eq(skus.code, skuCode)))
    .limit(1);
  return Boolean(row);
}

export async function requireLicense(skuCode: string) {
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) throw new AuthenticationRequiredError();
  if (!await hasLicense(session.user.id, skuCode)) throw new LicenseRequiredError(skuCode);
  return { user: session.user, skuCode };
}

function categoryFor(type: "application" | "game" | "lesson"): LibraryCategory {
  if (type === "game") return "play";
  if (type === "application") return "create";
  return "learn";
}
