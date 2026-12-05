# Fase D — Stripe Checkout (implementação local)

## Limites desta fase

- Stripe Checkout alojado, pagamentos únicos e carrinho com vários produtos.
- Catálogo e preços são relidos da base de dados no servidor; o cliente não pode definir valores.
- Por omissão, o código aceita apenas chaves de Test Mode `rk_test_` ou `sk_test_`, preferindo uma chave restrita, e rejeita eventos `livemode`.
- O modo live só fica disponível em produção com `STRIPE_LIVE_PAYMENTS_ENABLED=true`; sem essa variável, permanece ativo o checkout sandbox limitado por `STRIPE_TEST_CHECKOUT_ENABLED` e `STRIPE_TEST_ALLOWED_EMAILS`.
- A página de sucesso não confirma a encomenda e não cria licenças. Apenas um webhook Stripe com assinatura válida atualiza pagamentos.
- A Fase D não atribui licenças; o ponto de integração fica reservado para a Fase E.

## Configuração

Definir no ambiente local de teste:

- `STRIPE_TEST_API_KEY`: preferencialmente uma chave restrita `rk_test_` com o mínimo de permissões; durante a migração, `STRIPE_API_KEY` e `STRIPE_SECRET_KEY` continuam aceites apenas no modo sandbox.
- `STRIPE_TEST_WEBHOOK_SECRET`: segredo do endpoint local criado por `stripe listen`; `STRIPE_WEBHOOK_SECRET` continua aceite como fallback sandbox.
- `STRIPE_TEST_CHECKOUT_ENABLED`: `true` apenas durante os testes autorizados.
- `STRIPE_TEST_ALLOWED_EMAILS`: lista separada por vírgulas das contas de teste.
- `STRIPE_AUTOMATIC_TAX_ENABLED`: ativar apenas depois de configurar as origens/registos no Stripe Tax.
- `STRIPE_TAX_CODE_DIGITAL_PRODUCTS`: código fiscal aplicável aos conteúdos digitais quando o cálculo automático estiver ativo.
- `STRIPE_INVOICE_CREATION_ENABLED`: cria uma fatura paga para compras únicas apenas depois de configurar e validar os dados de faturação no sandbox.

Preparação do ambiente live, sem o ativar antecipadamente:

- guardar uma chave restrita `rk_live_` (ou `sk_live_` apenas como fallback) em `STRIPE_LIVE_API_KEY`, com as permissões mínimas necessárias;
- criar um endpoint webhook live separado e guardar o respetivo `whsec_...` em `STRIPE_LIVE_WEBHOOK_SECRET`;
- confirmar que `BETTER_AUTH_URL` é o domínio público HTTPS;
- manter `STRIPE_LIVE_PAYMENTS_ENABLED=false` até à janela de lançamento;
- manter `STRIPE_AUTOMATIC_TAX_ENABLED=false` e `STRIPE_INVOICE_CREATION_ENABLED=false` quando esses produtos opcionais da Stripe não forem utilizados.

Executar `npm run launch:preflight` no Render Shell antes de ativar o interruptor. O comando é somente de leitura, não imprime segredos e falha se encontrar configuração live incompleta, eventos por processar, disputas abertas, revisões de reembolso, pagamentos elegíveis sem grants ou proveniência inválida.

Quando o interruptor live estiver ativo, uma chave de teste, uma sessão sandbox ou um webhook de teste são rejeitados. Quando estiver inativo, acontece o inverso. Encomendas live ficam automaticamente elegíveis para atribuição de licenças; a variável `STRIPE_TEST_LICENSE_GRANT_ENABLED` continua exclusiva do sandbox.

Quando a criação de faturas estiver ativa, a chave restrita usada em validações operacionais precisa de `Invoices: Read`. O webhook guarda o identificador da fatura no pagamento local para permitir reconciliação sem depender de dados pessoais ou do PDF.

Não é necessária uma chave publicável: a sessão é criada no servidor e o navegador é redirecionado para a página alojada pelo Stripe.

## Webhook local

Encaminhar eventos do mesmo modo da aplicação para `/api/stripe/webhook`. O endpoint valida a assinatura sobre o corpo bruto antes de consultar a idempotência, rejeita eventos do modo oposto, regista apenas um resumo sem dados pessoais e tolera repetições e eventos fora de ordem.

Autenticar a CLI separadamente com `stripe login` e depois executar `npm run stripe:listen`. A CLI encaminha os eventos para a aplicação local em `127.0.0.1:5173` e não reutiliza a chave restrita da aplicação, evitando conceder-lhe `Debugging Tools Write`. Copiar o segredo `whsec_...` apresentado para `STRIPE_WEBHOOK_SECRET` em `.env.local`; nunca o enviar para o chat ou versionar.

Eventos processados: Checkout Session concluída/expirada/assíncrona, estados de PaymentIntent, Charge para taxas e liquidação, Refund e o ciclo de contestações (`charge.dispute.created`, `updated` e `closed`). As contestações ficam associadas ao pagamento numa tabela financeira própria; eventos finais não regridem com entregas atrasadas e não existe revogação automática de licenças. Reembolsos são iniciados manualmente no painel Stripe; não existe endpoint nem botão público de reembolso.

## Moedas e impostos

Os preços base e as encomendas permanecem em EUR, com `tax_behavior=inclusive`. O Adaptive Pricing do Stripe pode apresentar e cobrar moeda local elegível. Os valores de apresentação são guardados separadamente dos valores base e de liquidação. A ativação de Stripe Tax depende da configuração fiscal e não substitui aconselhamento, faturação ou obrigações legais. Enquanto o estado de Stripe Tax estiver `pending`, `STRIPE_AUTOMATIC_TAX_ENABLED` deve permanecer `false`.

Antes de usar a fatura do Stripe como documento fiscal entregue ao cliente, validar no sandbox que o PDF apresenta o pagamento como liquidado, discrimina corretamente o IVA e contém a identificação fiscal completa do vendedor. A simples criação de uma fatura paga pela API não prova estes requisitos.
