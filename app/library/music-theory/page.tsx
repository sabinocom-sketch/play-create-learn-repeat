import { redirect } from "next/navigation";
import { AuthenticationRequiredError, LicenseRequiredError, requireLicense } from "@/src/services/licenses";
const allowed = new Set(["MUSIC-L01-PT", "MUSIC-L01-EN"]);
export const dynamic = "force-dynamic";
export default async function MusicTheoryPage({ searchParams }: { searchParams: Promise<{ sku?: string }> }) {
  const sku = (await searchParams).sku ?? "";
  if (!allowed.has(sku)) redirect("/library?access=invalid");
  try { await requireLicense(sku); } catch (error) { if (error instanceof AuthenticationRequiredError) redirect(`/login?returnTo=${encodeURIComponent(`/library/music-theory?sku=${sku}`)}`); if (error instanceof LicenseRequiredError) redirect("/library?access=denied"); throw error; }
  return <main className="library-page"><section className="library-shell"><div className="library-empty"><span className="eyebrow">Integração protegida</span><h1>Teoria Musical — Lição 1</h1><p>A licença da edição {sku.endsWith("-PT") ? "portuguesa" : "inglesa"} foi validada. O conteúdo final ainda não foi colocado no servidor protegido.</p><a className="secondary" href="/library">Voltar à biblioteca</a></div></section></main>;
}
