import { redirect } from "next/navigation";
import { documentLibraryHref } from "@/src/data/documents";

export default async function MusicTheoryPage({ searchParams }: { searchParams: Promise<{ sku?: string }> }) {
  const sku = (await searchParams).sku ?? "";
  redirect(documentLibraryHref(sku) ?? "/library?access=invalid");
}
