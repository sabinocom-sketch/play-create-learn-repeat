import "server-only";
import path from "node:path";
import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { getProtectedDocument } from "@/src/data/documents";

const documentsRoot = path.resolve(process.cwd(), "protected", "documents");

export function protectedDocumentPath(skuCode: string): string | undefined {
  const document = getProtectedDocument(skuCode);
  return document ? path.join(documentsRoot, document.sourceFile) : undefined;
}

export async function protectedDocumentAvailable(skuCode: string): Promise<boolean> {
  const filePath = protectedDocumentPath(skuCode);
  if (!filePath) return false;
  try {
    await access(filePath, constants.R_OK);
    return (await stat(filePath)).isFile();
  } catch {
    return false;
  }
}
