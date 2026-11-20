import assert from "node:assert/strict";
import test from "node:test";
import { createLaunchCode, fixedWindowLimiter, hashLaunchCode, safeSecretMatch, validLaunchCode } from "../src/services/ondas-access-core.mjs";
test("launch codes are random, hash-only compatible and structurally valid", () => { const a = createLaunchCode(), b = createLaunchCode(); assert.notEqual(a, b); assert.equal(validLaunchCode(a), true); assert.match(hashLaunchCode(a), /^[a-f0-9]{64}$/); });
test("shared-secret comparison is timing-safe and rejects missing values", () => { assert.equal(safeSecretMatch("same", "same"), true); assert.equal(safeSecretMatch("one", "two"), false); assert.equal(safeSecretMatch("", ""), false); });
test("rate limiter rejects excess attempts and resets its window", () => { const allow = fixedWindowLimiter({ limit: 2, windowMs: 1000 }); assert.equal(allow("user", 0), true); assert.equal(allow("user", 1), true); assert.equal(allow("user", 2), false); assert.equal(allow("user", 1000), true); });
