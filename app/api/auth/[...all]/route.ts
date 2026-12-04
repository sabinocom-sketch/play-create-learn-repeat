import { isIP } from "node:net";
import { getAuth } from "@/lib/auth";

export const dynamic = "force-dynamic";

const AUTH_CLIENT_IP_HEADER = "x-pclr-client-ip";

function withRenderClientIp(request: Request) {
  const headers = new Headers(request.headers);
  headers.delete(AUTH_CLIENT_IP_HEADER);

  // Render guarantees that the first X-Forwarded-For entry is the real client.
  // Copy only that validated value into an application-owned header so callers
  // cannot spoof the address Better Auth uses for rate limiting.
  const clientIp = headers.get("x-forwarded-for")?.split(",", 1)[0]?.trim();
  if (clientIp && isIP(clientIp)) headers.set(AUTH_CLIENT_IP_HEADER, clientIp);

  return new Request(request, { headers });
}

export function GET(request: Request) {
  return getAuth().handler(withRenderClientIp(request));
}

export function POST(request: Request) {
  return getAuth().handler(withRenderClientIp(request));
}
