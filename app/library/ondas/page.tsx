import { redirect } from "next/navigation";
import { AuthenticationRequiredError, LicenseRequiredError, requireLicense } from "@/src/services/licenses";
export const dynamic = "force-dynamic";
export default async function OndasPage() {
  try { await requireLicense("ONDAS-BASE"); } catch (error) { handleAccessError(error); }
  return <main className="library-page"><section className="library-shell"><div className="library-empty"><span className="eyebrow">Integração protegida</span><h1>Ondas</h1><p>A licença foi validada, mas o produto ainda não está integrado na plataforma.</p><a className="secondary" href="/library">Voltar à biblioteca</a></div></section></main>;
}
function handleAccessError(error: unknown): never { if (error instanceof AuthenticationRequiredError) redirect("/login?returnTo=/library/ondas"); if (error instanceof LicenseRequiredError) redirect("/library?access=denied"); throw error; }
