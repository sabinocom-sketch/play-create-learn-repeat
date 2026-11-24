import Link from "next/link";

export default function CheckoutCancelledPage() {
  return <main className="auth-shell"><section className="auth-card">
    <span className="eyebrow">Stripe Checkout</span>
    <h1>Compra não concluída</h1>
    <p>Não foi confirmado qualquer pagamento. Os produtos continuam no carrinho para poderes tentar novamente.</p>
    <p>No payment was confirmed. Your cart remains available.</p>
    <div className="auth-links"><Link href="/">Voltar ao catálogo</Link></div>
  </section></main>;
}
