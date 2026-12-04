/**
 * @param {number} refundAmountMinor
 * @param {Array<{orderItemId: string, amountMinor: number}>} allocations
 */
export function validateAllocationPlan(refundAmountMinor, allocations) {
  if (!allocations.length) throw new Error("At least one product allocation is required.");
  if (new Set(allocations.map((allocation) => allocation.orderItemId)).size !== allocations.length) {
    throw new Error("Each product may appear only once in a refund allocation.");
  }
  if (allocations.some((allocation) => !Number.isSafeInteger(allocation.amountMinor) || allocation.amountMinor <= 0)) {
    throw new Error("Every refund allocation must be a positive integer in minor currency units.");
  }
  const total = allocations.reduce((sum, allocation) => sum + allocation.amountMinor, 0);
  if (total !== refundAmountMinor) throw new Error("Product allocations must equal the exact refund amount.");
}

export function remainingProductValue(productPriceMinor, cumulativeRefundedMinor) {
  if (!Number.isSafeInteger(productPriceMinor) || !Number.isSafeInteger(cumulativeRefundedMinor)
    || productPriceMinor < 0 || cumulativeRefundedMinor < 0 || cumulativeRefundedMinor > productPriceMinor) {
    throw new Error("Cumulative refund allocations cannot exceed the product price.");
  }
  return productPriceMinor - cumulativeRefundedMinor;
}

export function shouldRevokeForRemainingValue(productPriceMinor, remainingMinor) {
  return remainingMinor < productPriceMinor;
}
