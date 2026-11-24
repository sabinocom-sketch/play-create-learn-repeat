export const approvedCheckoutSkus = ["ONDAS-BASE", "SUDOKU-200", "MUSIC-L01-PT", "MUSIC-L02-PT"] as const;
export type ApprovedCheckoutSku = typeof approvedCheckoutSkus[number];

export function normalizeCart(value: unknown): ApprovedCheckoutSku[] {
  if (!Array.isArray(value)) throw new Error("Cart must be an array.");
  const unique = [...new Set(value)];
  if (unique.length === 0 || unique.length > approvedCheckoutSkus.length) throw new Error("Cart must contain between one and four products.");
  if (unique.length !== value.length) throw new Error("Duplicate products are not allowed.");
  if (!unique.every((sku): sku is ApprovedCheckoutSku => typeof sku === "string" && approvedCheckoutSkus.includes(sku as ApprovedCheckoutSku))) {
    throw new Error("Cart contains an unauthorised product.");
  }
  return unique;
}

export function validCheckoutIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{16,100}$/.test(value)) throw new Error("A valid checkout idempotency key is required.");
  return value;
}

export type PaymentState = "pending" | "processing" | "succeeded" | "failed" | "cancelled" | "refunded" | "partially_refunded";
const rank: Record<PaymentState, number> = { pending: 0, processing: 1, failed: 2, cancelled: 2, succeeded: 3, partially_refunded: 4, refunded: 5 };

export function monotonicPaymentState(current: PaymentState | undefined, incoming: PaymentState): PaymentState {
  if (!current) return incoming;
  return rank[incoming] >= rank[current] ? incoming : current;
}
