import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
export const ONDAS_SKU = "ONDAS-BASE";
export const LAUNCH_TTL_MS = 60_000;
export const createLaunchCode = () => randomBytes(32).toString("base64url");
export const hashLaunchCode = (code) => createHash("sha256").update(code, "utf8").digest("hex");
export function safeSecretMatch(value, expected) { if (!value || !expected) return false; const a = Buffer.from(value), b = Buffer.from(expected); return a.length === b.length && timingSafeEqual(a, b); }
export const validLaunchCode = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
export function fixedWindowLimiter({ limit, windowMs }) { const buckets = new Map(); return (key, now = Date.now()) => { const bucket = buckets.get(key); if (!bucket || bucket.resetAt <= now) { buckets.set(key, { count: 1, resetAt: now + windowMs }); return true; } if (bucket.count >= limit) return false; bucket.count += 1; return true; }; }
