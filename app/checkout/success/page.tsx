import Link from "next/link";

export default function CheckoutSuccessPage() {
  return <main className="auth-shell"><section className="auth-card">
    <span className="eyebrow">Stripe Checkout</span>
    <h1>Pagamento recebido</h1>
    <p>Estamos a confirmar o pagamento no servidor. Esta página não concede acesso por si só; a biblioteca será atualizada apenas depois do webhook validado.</p>
    <p>Payment received. Access is only granted after server-side confirmation.</p>
    <div className="auth-links"><Link href="/library">Abrir biblioteca</Link><Link href="/">Voltar ao catálogo</Link></div>
  </section></main>;
}
