export const ONDAS_SKU: "ONDAS-BASE";
export const LAUNCH_TTL_MS: 60000;
export function createLaunchCode(): string;
export function hashLaunchCode(code: string): string;
export function safeSecretMatch(value: string | null | undefined, expected: string | null | undefined): boolean;
export function validLaunchCode(value: unknown): value is string;
export function fixedWindowLimiter(options: { limit: number; windowMs: number }): (key: string, now?: number) => boolean;
