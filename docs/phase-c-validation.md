# Fase C — relatório de validação do Ondas

Data: 2026-11-22

Decisão atual: **NO-GO para preparar o deploy**. PostgreSQL, matriz HTTP, build standalone, Playwright desktop integrado e revogação no navegador estão aprovados. Falta apenas a validação num Android físico exigida para o GO desta fase.

## Resultados executados

- Plataforma: 19/19 testes Node aprovados.
- Verificações após a correção da biblioteca: `npm run typecheck` e `npm run lint` aprovados em Node 22.
- Ondas: 134 testes executados; os testes funcionais pesados de exportação passam em Node 22 após usar limites compatíveis com a máquina. O Vitest ainda devolve erro de transporte interno do worker ao encerrar neste ambiente.
- Build Ondas integrado: aprovado; saída criada apenas em `protected/ondas`.
- Playwright desktop integrado: **2/2 cenários aprovados em conjunto**. O percurso funcional concluiu em 36,0 segundos e comprovou biblioteca, iframe autenticada, ativação de áudio, 49 teclas, reprodução, piano roll, bateria, importação WAV pelo seletor real, arranjador, mixer, volume, panorama, download WAV com cabeçalho RIFF e sinal, exportação/importação `.ondas`, persistência após recarregamento e fullscreen. O link da biblioteca foi corrigido de `/library/ondas` para `/create/ondas`, mantendo a verificação de licença nessa página.
- Revogação no navegador: **aprovada**. Com reprodução funcional e o estúdio aberto, a licença foi revogada na base; o heartbeat redirecionou para `/library?access=revoked` em **60 175 ms**. Uma nova abertura no mesmo contexto autenticado foi recusada em `/library?access=denied`.
- PostgreSQL 18.6: instalado diretamente no Ubuntu WSL, sem Docker, limitado a `127.0.0.1:55432`. Migrações, catálogo e verificação aprovados (15 tabelas, 4 SKUs, 0 licenças e 0 pagamentos antes das fixtures).
- PostgreSQL nativo Windows 18.3 portátil: usado para a validação final, limitado a `127.0.0.1:55434`, sem Docker ou WSL. Migrações, catálogo e verificação aprovados; a matriz de 24 verificações HTTP voltou a passar antes do Playwright.
- Build Render standalone: aprovado em Node 22.23.5 com `RENDER=true`; a plataforma gerou `dist/standalone` com sucesso.
- `npm audit --omit=dev` do Ondas: 0 vulnerabilidades.
- Auditoria completa do Ondas: 4 vulnerabilidades apenas de desenvolvimento (2 moderadas e 2 críticas) em Vitest/Vite (`@vitest/mocker`, `tinypool`, `vite`). A correção total exige uma atualização incompatível do Vitest e não foi aplicada.

## Evidência de controlo de acesso HTTP

Recolhida em 2026-11-22 pelo teste automatizado `scripts/test-phase-c-http.mjs`. Não foi usada a base de produção.

| Cenário | HTTP esperado | HTTP observado |
| --- | ---: | ---: |
| Sem sessão: `/create/ondas` | 307 para login | 307, `/login?returnTo=/create/ondas` |
| Sem sessão: HTML/JS/CSS/outro asset | 401 | 401 em todos os quatro recursos |
| Sessão expirada | 401/307 conforme rota | página 307 para login; HTML 401 |
| Sessão válida sem licença | 403/307 conforme rota | página 307 para biblioteca; HTML/JS/CSS/outro 403 |
| Licença ativa | 200 | página, HTML, JS, CSS, SVG e `_session`: 200 |
| Licença suspensa | 403 | página 307 para biblioteca; HTML 403 |
| Licença revogada | 403 | página 307 para biblioteca; HTML 403 |
| Revogação com aplicação aberta (`_session`) | 403 e retorno à biblioteca | `_session` passou de 200 para 403 |
| Falha de ligação à base | 5xx, nunca acesso autorizado | 200 antes, 500 durante, 200 após recuperação/revalidação |

## Segurança e regressões

- Nenhum PDF, ZIP, EPUB, WAV, pacote `.ondas` ou bundle Ondas foi encontrado em `public`.
- O Ondas integrado não regista service worker.
- `paymentsEnabled` permanece `false`.
- Preços preservados: Ondas 500 cêntimos, Sudoku 200 cêntimos, lições PT/EN 100 cêntimos.
- Não foi encontrado segredo real versionado; `.env.example` contém apenas placeholders.
- O seed não cria licenças nem pagamentos.
- Não houve deploy, push ou alteração à infraestrutura de produção.

## Correções e limitações encontradas nesta execução

- Corrigido o destino do botão Ondas na biblioteca: `/library/ondas` → `/create/ondas`. A autorização continua a ser aplicada por `requireLicense("ONDAS-BASE")` na página do estúdio e pelos endpoints dos assets protegidos.
- A fixture Playwright passou a renovar a validade da sessão de teste antes de cada cenário; a sessão HTTP original expirava após uma hora e produzia um falso erro de biblioteca.
- O cache Vite incompleto foi preservado como `node_modules/.vite-phase-c-stale` e regenerado. Mesmo limpo, o otimizador recarregou repetidamente dependências do Better Auth, pelo que o modo de desenvolvimento não foi usado para declarar aprovação.
- Uma tentativa inicial do build da plataforma terminou por falta de memória. Depois de libertar memória e limitar o heap, a repetição em Node 22.23.5 concluiu e gerou `dist/standalone`; este bloqueio está resolvido.
- A configuração development foi estabilizada com variáveis locais em `.dev.vars`, cookie não seguro próprio de development e artefactos Playwright fora da árvore observada pelo Vite.
- Com essas correções, o navegador autenticou, abriu a biblioteca e navegou pelo botão corrigido até `/create/ondas`. O endpoint development `/api/protected/ondas/index.html` devolveu 500, embora o mesmo endpoint já tivesse devolvido 200 no standalone e na matriz HTTP. Por isso, o modo development não é usado como prova contra o produto; é necessário repetir no standalone.
- O WSL apresentou `CreateVm/ERROR_TIMEOUT` e ligações PostgreSQL terminadas inesperadamente. Para não depender dessa infraestrutura, a validação final foi transferida para PostgreSQL 18.3 portátil nativo no Windows. Esta alternativa eliminou o bloqueio e permitiu aprovar a matriz HTTP e os dois cenários Playwright.
- As primeiras versões da suíte tinham esperas fixas, localizadores amplos e interações artificiais com sliders. Foram substituídas por condições observáveis, seletores acessíveis específicos, seletor real de ficheiros, downloads reais e interações Playwright nativas. A repetição conjunta passou após essas correções.

## PostgreSQL local usado

Foi usado PostgreSQL 18.6 no Ubuntu WSL, sem Docker. O cluster de teste usa a porta `55432`, a base `pclr_phase_c` e uma conta exclusivamente local. Como esta instalação WSL pode suspender quando não existem processos Linux ativos, os testes mantiveram temporariamente um processo `sleep infinity`; esse processo foi terminado no final.

## Checklist Android físico

- [ ] Ligar computador e Android à mesma rede privada.
- [ ] Iniciar a plataforma de teste em `0.0.0.0`, com PostgreSQL e utilizadores exclusivamente locais.
- [ ] Autorizar apenas a porta de teste no perfil **Private** da Firewall do Windows; não criar port forwarding no router.
- [ ] Abrir `http://<IPv4-LAN-do-computador>:<porta>` no Chrome Android.
- [ ] Validar vertical e horizontal.
- [ ] Validar piano roll, toque múltiplo e scroll.
- [ ] Validar bateria e arranjador.
- [ ] Validar reprodução, pausa e paragem.
- [ ] Validar permissão e funcionamento da gravação.
- [ ] Validar exportação WAV e respetivo download.
- [ ] Validar exportação e importação `.ondas`.
- [ ] Recarregar a página e confirmar persistência do projeto.
- [ ] Validar fullscreen e retorno ao modo normal.
- [ ] Revogar a licença noutro cliente e confirmar retorno à biblioteca.
- [ ] No fim, parar o servidor/contentor e remover a regra temporária de firewall.

Não usar túnel público enquanto a matriz de autorização não estiver aprovada. Se a rede local bloquear comunicação entre dispositivos, usar temporariamente um hotspot privado controlado pelo utilizador.
