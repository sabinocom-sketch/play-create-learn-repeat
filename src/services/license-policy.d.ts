export type LicensePolicyRow = { userId: string; status: string; skuCode: string; [key: string]: unknown };
export function activeLicensesForUser<T extends LicensePolicyRow>(rows: T[], userId: string): T[];
export function hasActiveSku(rows: LicensePolicyRow[], userId: string, skuCode: string): boolean;
