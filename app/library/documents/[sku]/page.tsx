import Link from "next/link";
import { redirect } from "next/navigation";
import { Download } from "lucide-react";
import { getProtectedDocument } from "@/src/data/documents";
import { AuthenticationRequiredError, LicenseRequiredError, requireLicense } from "@/src/services/licenses";
import { protectedDocumentAvailable } from "@/src/services/protected-documents";

export const dynamic = "force-dynamic";

export default async function ProtectedDocumentPage({ params }: { params: Promise<{ sku: string }> }) {
  const { sku } = await params;
  const document = getProtectedDocument(sku);
  if (!document) redirect("/library?access=invalid");
  try {
    await requireLicense(document.skuCode);
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) redirect(`/login?returnTo=${encodeURIComponent(`/library/documents/${document.skuCode}`)}`);
    if (error instanceof LicenseRequiredError) redirect("/library?access=denied");
    throw error;
  }

  const available = await protectedDocumentAvailable(document.skuCode);
  if (!available) return <main className="library-page"><section className="library-shell"><div className="library-empty"><span className="eyebrow">Documento protegido</span><h1>{document.title}</h1><p>Este documento ainda não foi colocado no servidor. A tua licença mantém-se associada à conta.</p><Link className="secondary" href="/library">Voltar à biblioteca</Link></div></section></main>;

  const source = `/api/protected/documents/${encodeURIComponent(document.skuCode)}`;
  return <main className="document-page"><section className="document-shell">
    <header className="document-header"><div><Link href="/library">← Biblioteca</Link><span className="eyebrow">Português · PDF protegido</span><h1>{document.title}</h1><p>{document.description}</p></div><a className="primary" href={`${source}?download=1`}><Download/>Descarregar PDF</a></header>
    <iframe className="document-frame" src={source} title={document.title}/>
  </section></main>;
}
