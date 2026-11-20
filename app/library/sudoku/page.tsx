import { redirect } from "next/navigation";
import { AuthenticationRequiredError, LicenseRequiredError, requireLicense } from "@/src/services/licenses";
export const dynamic = "force-dynamic";
export default async function SudokuPage() {
  try { await requireLicense("SUDOKU-200"); } catch (error) { if (error instanceof AuthenticationRequiredError) redirect("/login?returnTo=/library/sudoku"); if (error instanceof LicenseRequiredError) redirect("/library?access=denied"); throw error; }
  return <main className="library-page"><section className="library-shell"><div className="library-empty"><span className="eyebrow">Integração protegida</span><h1>Sudoku</h1><p>A licença foi validada. O ficheiro ou aplicação final ainda não foi disponibilizado neste repositório.</p><a className="secondary" href="/library">Voltar à biblioteca</a></div></section></main>;
}
