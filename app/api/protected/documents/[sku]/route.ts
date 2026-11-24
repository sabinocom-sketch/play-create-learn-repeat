import { open, stat } from "node:fs/promises";
import { getProtectedDocument } from "@/src/data/documents";
import { protectedDocumentPath } from "@/src/services/protected-documents";
import { AuthenticationRequiredError, LicenseRequiredError, requireLicense } from "@/src/services/licenses";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ sku: string }> }) {
  const { sku } = await context.params;
  const document = getProtectedDocument(sku);
  const filePath = protectedDocumentPath(sku);
  if (!document || !filePath) return new Response("Document not found.", { status: 404 });

  try {
    await requireLicense(document.skuCode);
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) return new Response("Authentication required.", { status: 401 });
    if (error instanceof LicenseRequiredError) return new Response("Active license required.", { status: 403 });
    throw error;
  }

  let fileSize: number;
  try {
    fileSize = (await stat(filePath)).size;
  } catch (error) {
    if (isMissingFile(error)) return new Response("Document not available.", { status: 404 });
    throw error;
  }

  const disposition = new URL(request.url).searchParams.get("download") === "1" ? "attachment" : "inline";
  const commonHeaders = {
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store, max-age=0",
    "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(document.downloadName)}`,
    "Content-Type": "application/pdf",
    "X-Content-Type-Options": "nosniff",
  };
  const range = parseRange(request.headers.get("range"), fileSize);
  if (range === "invalid") return new Response(null, { status: 416, headers: { ...commonHeaders, "Content-Range": `bytes */${fileSize}` } });

  const start = range?.start ?? 0;
  const end = range?.end ?? fileSize - 1;
  const length = Math.max(0, end - start + 1);
  const handle = await open(filePath, "r");
  try {
    const bytes = new Uint8Array(length);
    await handle.read(bytes, 0, length, start);
    return new Response(bytes, {
      status: range ? 206 : 200,
      headers: {
        ...commonHeaders,
        "Content-Length": String(length),
        ...(range ? { "Content-Range": `bytes ${start}-${end}/${fileSize}` } : {}),
      },
    });
  } finally {
    await handle.close();
  }
}

function parseRange(value: string | null, size: number): { start: number; end: number } | "invalid" | undefined {
  if (!value) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
  if (!match || size <= 0) return "invalid";
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return "invalid";
  if (!rawStart) {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return "invalid";
    return { start: Math.max(0, size - suffixLength), end: size - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd ? Number(rawEnd) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) return "invalid";
  return { start, end: Math.min(end, size - 1) };
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT";
}
