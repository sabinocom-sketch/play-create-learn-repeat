# Fase E — recuperação e fronteira de compatibilidade

## Fronteira de rollback

Depois de a migração `0004_ordinary_scorpion` existir e o primeiro `license_grants` ser persistido, não é seguro executar uma versão anterior à Fase E. Essas versões registam reembolsos e disputas sem reconciliar acessos. A recuperação suportada é **roll-forward** para a última versão compatível com grants.

Não fazer rollback de esquema. Não apagar eventos, pagamentos, grants ou licenças. Se uma versão nova falhar, manter o webhook indisponível ou ativar temporariamente `STRIPE_TEST_LICENSE_FULFILLMENT_PAUSED=true`, corrigir a aplicação e publicar uma versão compatível. A pausa devolve erro aos eventos de concessão para que permaneçam recuperáveis; não deve ser usada como encerramento normal da janela de compras.

## Variáveis

- `STRIPE_TEST_LICENSE_GRANT_ENABLED`: controla apenas se **novas encomendas sandbox** ficam elegíveis. Desativá-la não cancela obrigações já persistidas. Em live, a elegibilidade é automática quando `STRIPE_LIVE_PAYMENTS_ENABLED=true`.
- `STRIPE_TEST_LICENSE_FULFILLMENT_PAUSED`: travão de emergência. Uma encomenda elegível não é silenciosamente ignorada; o evento falha e deve ser reenviado depois da recuperação.
- `STRIPE_TEST_CHECKOUT_ENABLED`: controla a disponibilidade do checkout sandbox.

## Diagnóstico e reconciliação

Executar primeiro em modo de simulação:

```sh
node scripts/reconcile-entitlements.mjs
```

O relatório mostra eventos não processados, pagamentos elegíveis sem grants, referências inconsistentes e divergências entre grants e licença corrente. O modo de simulação não escreve dados.

Para aplicar apenas a reconciliação idempotente das licenças correntes já fundamentadas por grants:

```sh
ALLOW_ENTITLEMENT_RECONCILIATION=true node scripts/reconcile-entitlements.mjs --apply
```

O modo de aplicação não cria grants em falta e não inventa proveniência. Eventos não processados devem ser reenviados pelo Stripe depois de corrigida a causa. Pagamentos elegíveis sem grants exigem recuperação do evento Stripe original; nunca criar uma licença manual apenas com base no montante.

## Ordem global de locks

1. Linha de `payment_events` do evento Stripe.
2. `orders`.
3. `payments`.
4. Advisory locks `license:<userId>:<skuId>`, ordenados lexicalmente.
5. `license_grants`, por ordem determinística.
6. `licenses` corrente.

Os handlers de webhook, as concessões e as decisões manuais respeitam esta ordem. A reconciliação não altera encomendas nem pagamentos: adquire diretamente o advisory lock da licença, bloqueia os grants e volta a calcular o estado financeiro dentro da mesma transação antes de escrever a licença corrente. Erros transitórios PostgreSQL `40P01` e `40001` têm no máximo três tentativas no webhook, mas os retries não substituem esta ordem.

## Reembolsos parciais

A decisão permanece manual e por item. O serviço interno exige um identificador de decisão, justificação e um reembolso `succeeded` associado ao mesmo pagamento. Não existe endpoint administrativo público. Uma futura interface deverá exigir autenticação administrativa forte, proteção CSRF, registo do operador e confirmação explícita do item/SKU; a sua ausência continua a bloquear vendas reais.
