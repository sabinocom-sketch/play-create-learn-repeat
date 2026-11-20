"use client";
export default function LibraryError({ reset }: { reset: () => void }) {
  return <main className="library-page"><section className="library-shell"><div className="library-empty"><h1>Não foi possível abrir a biblioteca</h1><p>Tenta novamente. Se o problema continuar, termina a sessão e volta a entrar.</p><button className="primary" onClick={reset}>Tentar novamente</button></div></section></main>;
}
