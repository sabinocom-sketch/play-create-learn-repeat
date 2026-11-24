export function requireIsolatedLocalDatabase(databaseUrl = process.env.DATABASE_URL) {
  if (!databaseUrl) throw new Error("DATABASE_URL is required.");
  const url = new URL(databaseUrl);
  const localHosts = new Set(["localhost", "127.0.0.1", "::1", "host.docker.internal"]);
  if (!localHosts.has(url.hostname)) {
    throw new Error(`Refusing non-local database host: ${url.hostname}.`);
  }
  if (process.env.ALLOW_TEST_DATABASE !== "true") {
    throw new Error("ALLOW_TEST_DATABASE=true is required for isolated database tests.");
  }
  return url;
}
