import { redirect } from "next/navigation";
import { AuthenticationRequiredError, LicenseRequiredError, requireLicense } from "@/src/services/licenses";
export const dynamic = "force-dynamic";
export default async function OndasPage() {
  try { await requireLicense("ONDAS-BASE"); } catch (error) { handleAccessError(error); }
  redirect("/create/ondas");
}
function handleAccessError(error: unknown): never { if (error instanceof AuthenticationRequiredError) redirect("/login?returnTo=/library/ondas"); if (error instanceof LicenseRequiredError) redirect("/library?access=denied"); throw error; }
