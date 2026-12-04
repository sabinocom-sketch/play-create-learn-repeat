/**
 * Real payments require an explicit production-only switch. Keeping the switch
 * absent or false preserves the existing sandbox allow-list flow.
 */
export const paymentsEnabled = process.env.NODE_ENV === "production"
  && process.env.STRIPE_LIVE_PAYMENTS_ENABLED === "true";
