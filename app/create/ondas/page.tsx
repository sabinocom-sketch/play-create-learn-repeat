import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthenticationRequiredError, LicenseRequiredError, requireLicense } from "@/src/services/licenses";
export const dynamic="force-dynamic";
export default async function OndasStudioPage(){try{await requireLicense("ONDAS-BASE")}catch(error){if(error instanceof AuthenticationRequiredError)redirect("/login?returnTo=/create/ondas");if(error instanceof LicenseRequiredError)redirect("/library?access=denied");throw error}return <main className="ondas-studio-page"><header className="ondas-studio-header"><Link href="/library">← Biblioteca</Link><div><strong>Ondas</strong><span>Estúdio de composição musical</span></div><span>Licença ativa</span></header><iframe className="ondas-studio-frame" src="/api/protected/ondas/index.html" title="Ondas — Estúdio de composição musical" allow="autoplay; fullscreen" allowFullScreen/></main>}
