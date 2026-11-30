const usable = new Set(["granted", "reactivated"]);

export function currentEntitlementFromGrantStates(states) {
  if (states.some((state) => usable.has(state))) return "active";
  if (states.includes("suspended")) return "suspended";
  if (states.includes("refunded")) return "refunded";
  return states.length ? "revoked" : "none";
}

export function transitionForDispute(status) {
  if (status === "lost") return "revoked";
  if (status === "won" || status === "warning_closed") return "reactivated";
  return "suspended";
}

export function shouldGrantForFinancialState({ paymentStatus, refundedMinor, amountMinor, eligible, paused = false }) {
  return paused !== true && eligible === true && paymentStatus === "succeeded" && refundedMinor < amountMinor;
}
