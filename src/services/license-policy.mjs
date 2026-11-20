export function activeLicensesForUser(rows, userId) {
  if (!userId) return [];
  return rows.filter((row) => row.userId === userId && row.status === "active");
}

export function hasActiveSku(rows, userId, skuCode) {
  if (!skuCode) return false;
  return activeLicensesForUser(rows, userId).some((row) => row.skuCode === skuCode);
}
