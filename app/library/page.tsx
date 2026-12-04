import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BookOpen, Gamepad2, Music2, RotateCcw } from "lucide-react";
import { getAuth } from "@/lib/auth";
import { documentLibraryHref } from "@/src/data/documents";
import { getUserLicenses, type LibraryCategory, type UserLicense } from "@/src/services/licenses";

export const dynamic = "force-dynamic";

const categoryCopy: Record<LibraryCategory, { label: string; icon: typeof Gamepad2 }> = {
  play: { label: "Play", icon: Gamepad2 },
  create: { label: "Create", icon: Music2 },
  learn: { label: "Learn", icon: BookOpen },
};

const copy = {
  pt: { account: "Conta", catalog: "Catálogo", library: "Biblioteca", space: "O meu espaço", title: "Os teus produtos, num só lugar.", lead: "Apenas licenças ativas associadas à tua conta são apresentadas.", emptyTitle: "A tua biblioteca está vazia", emptyLead: "Ainda não existem licenças ativas associadas à tua conta. Nenhum produto é disponibilizado automaticamente.", explore: "Explorar o catálogo", exploreMore: "Explorar outros produtos", categoryEmpty: "Sem produtos disponíveis nesta área.", active: "Licença ativa", open: "Abrir", unavailable: "Conteúdo ainda indisponível", repeatTitle: "Progressão preparada para o futuro", repeatLead: "Este espaço será ativado quando existirem dados reais de utilização. Não apresentamos progresso fictício." },
  en: { account: "Account", catalog: "Catalogue", library: "Library", space: "My space", title: "Your products, all in one place.", lead: "Only active licences linked to your account are shown.", emptyTitle: "Your library is empty", emptyLead: "There are no active licences linked to your account yet. No product is made available automatically.", explore: "Explore the catalogue", exploreMore: "Explore other products", categoryEmpty: "No products available in this area.", active: "Active licence", open: "Open", unavailable: "Content not available yet", repeatTitle: "Ready for future progress", repeatLead: "This area will be enabled when real usage data exists. We do not display fictional progress." },
} as const;

export default async function LibraryPage({ searchParams }: { searchParams: Promise<{ lang?: string }> }) {
  const locale = (await searchParams).lang === "en" ? "en" : "pt";
  const t = copy[locale];
  const session = await getAuth().api.getSession({ headers: await headers() });
  if (!session) redirect("/login?returnTo=/library");
  const items = await getUserLicenses(session.user.id);

  return <main className="library-page"><section className="library-shell">
    <header className="library-header"><div><Link className="auth-brand" href="/">Play. <i>Create.</i> <em>Learn.</em> <strong>Repeat.</strong></Link><p>{t.library}</p></div><nav><Link href="/?view=products">{t.catalog}</Link><Link href="/account">{t.account}</Link><Link className="active" href={`/library?lang=${locale}`}>{t.library}</Link><Link href={`/library?lang=${locale === "pt" ? "en" : "pt"}`}>{locale.toUpperCase()}</Link></nav></header>
    <div className="library-heading"><span className="eyebrow">{t.space}</span><h1>{t.title}</h1><p>{t.lead}</p></div>
    {items.length === 0 ? <EmptyLibrary locale={locale}/> : <><div className="library-sections">{(["play", "create", "learn"] as const).map((category) => <LibrarySection key={category} category={category} items={items.filter((item) => item.category === category)} locale={locale}/>)}</div><div className="library-catalog-action"><Link className="secondary" href="/?view=products">{t.exploreMore}</Link></div></>}
    <section className="repeat-panel"><RotateCcw/><div><span className="eyebrow">Repeat</span><h2>{t.repeatTitle}</h2><p>{t.repeatLead}</p></div></section>
  </section></main>;
}

function EmptyLibrary({ locale }: { locale: "pt" | "en" }) {
  const t = copy[locale];
  return <section className="library-empty"><BookOpen/><h2>{t.emptyTitle}</h2><p>{t.emptyLead}</p><Link className="secondary" href="/?view=products">{t.explore}</Link></section>;
}

function LibrarySection({ category, items, locale }: { category: LibraryCategory; items: UserLicense[]; locale: "pt" | "en" }) {
  const categoryInfo = categoryCopy[category]; const Icon = categoryInfo.icon; const t = copy[locale];
  return <section className="library-category"><div className="library-category-title"><Icon/><h2>{categoryInfo.label}</h2></div>{items.length === 0 ? <p className="category-empty">{t.categoryEmpty}</p> : <div className="licensed-grid">{items.map((item) => <article key={item.id}><div><span>{item.skuCode}</span><h3>{item.title}</h3><p>{localeLabel(item.locale)} · {t.active}</p></div>{isLibraryContentAvailable(item) ? <Link className="primary" href={hrefFor(item.skuCode)}>{t.open}</Link> : <span className="unavailable">{t.unavailable}</span>}</article>)}</div>}</section>;
}

function isLibraryContentAvailable(item: UserLicense): boolean {
  return item.skuCode === "ONDAS-BASE" || item.publishable;
}

function hrefFor(skuCode: string): string {
  if (skuCode === "ONDAS-BASE") return "/create/ondas";
  return documentLibraryHref(skuCode) ?? "/library?access=invalid";
}

function localeLabel(locale: string): string {
  if (locale === "pt-PT") return "Português";
  if (locale === "en") return "English";
  return "Multilingue";
}
