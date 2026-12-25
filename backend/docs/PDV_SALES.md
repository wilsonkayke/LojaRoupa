# PDV: pagamentos e finalização de vendas (Sprint 08.3)

**Contrato atual:** `44a2bc79c055a69f39a126403e1683067aae3e293a0b4380bf922ee4bc758a51`, com 21 tabelas públicas,
9 migrations aplicadas e nenhuma pendente nos bancos locais de desenvolvimento (`localhost:5432/loja_roupa`) e de
homologação (`127.0.0.1:5434/loja_roupa_homolog`). **Nada foi publicado em produção.**

| Migration | Contrato | 5432 | 5434 |
|---|---|---|---|
| `20261221T2206_pos_sales_payments` | `0b999e5304fa…` → `29594fd1c40c…` | 23/12/2026 | aplicada |
| `20261224T0517_pix_end_to_end_id` | `29594fd1c40c…` → `44a2bc79c055…` | 25/12/2026 | 25/12/2026 |

A primeira acrescenta colunas, CHECKs, índices e gatilhos; a segunda troca um CHECK (ver "Identificador do Pix").
Nenhuma apaga ou reescreve dados, nem toca em migrations anteriores.

## Fluxo
1. `POST /pos/cart/quote` (opcionalmente com `sellerId` + `authorization`): o servidor precifica e
   devolve `total` e `fingerprint` (sha256 das linhas, preços, quantidades, desconto e total).
2. Se o desconto passar do limite do operador: `POST /pos/discount-authorizations` com login/senha de
   quem autoriza. Resposta: token de uso único (2 min). Nenhuma sessão é emitida.
3. `POST /pos/sales` com `idempotencyKey`, `cashSessionId`, `sellerId`, itens, desconto, autorização,
   pagamentos, `expectedFingerprint` e `expectedTotal`. **Uma transação** grava tudo ou nada.
4. `GET /pos/sales` e `GET /pos/sales/:id`: histórico.
5. `GET /pos/sale-attempts/:key`: o que aconteceu com uma finalização sem resposta (somente leitura).

## Modelagem (entidades reutilizadas)
| Tabela | Uso na venda do PDV | Novo |
|---|---|---|
| `Order` | a venda (`channel = PDV`; gravada `PENDING` = em construção e selada `COMPLETED` na mesma transação; `PAID/DELIVERED`) | `cashSessionId`, `requestHash`, `discountType`, `discountValue`, `discountReason`, `completedAt` |
| `OrderItem` | linha vendida com o preço efetivo | `listPrice`, `promotionalPrice` (preço de tabela e promoção da época) |
| `OrderItemVariant` | variantes reais consumidas (kits: componentes) com `unitCost` histórico (interno, nunca exposto) | — |
| `Payment` | um por forma, `CONFIRMED`; dinheiro guarda recebido/troco; crédito guarda parcelas | CHECKs de referência e `paidAt` |
| `CashMovement` | `SALE` = líquido em dinheiro na gaveta | `orderId`, `paymentId` (único) |
| `CashSession` | sessão realmente usada pela venda | `cashSalesTotal` (congelado no fechamento) |
| `StockMovement` | `SALE` por variante, ligado à venda e ao operador | — |
| `PosDiscountAuthorization` | **nova**: autorização gerencial auditável | tabela inteira |

Vendedor (`sellerId`) e operador (`cashierId` = usuário autenticado) ficam separados.
O número da venda é o `id` do pedido.

## Regras
- **Dinheiro:** recebido ≥ restante; excesso vira troco; grava recebido, aplicado e troco; só o líquido
  entra na gaveta.
- **Pix / débito / crédito:** exigem confirmação explícita do operador (sem gateway, TEF ou confirmação
  simulada); sem troco; nunca na gaveta; referência opcional (≤ 60, recusa sequência de 13+ dígitos: nunca
  número de cartão; exceção única: o EndToEndId completo, só no Pix). Débito: 1 parcela. Crédito: 1–12; a parcela base é `total ÷ n` e as primeiras
  `total mod n` recebem 1 centavo a mais; sem juros.
- **Misto:** no máximo uma entrada por forma; eletrônicos nunca excedem o total; soma líquida = total.
- **Precisão:** strings decimais validadas (até 2 casas; recusa NaN, Infinity, notação científica);
  cálculo em centavos `bigint`; `numeric(12,2)` no banco.
- **Desconto (mudança de regra aprovada nesta sprint):** SELLER ≤ 5%; MANAGER ≤ 20%; OWNER ≤ 100%.
  Acima de 20% exige justificativa e OWNER. Antes, MANAGER podia 100% e não havia justificativa: os testes
  `pos-pricing.spec.ts` e `pos.int-spec.ts` foram ajustados e documentam a mudança.
- **100%:** só OWNER, com justificativa; total 0, sem pagamento, sem lançamento financeiro, com baixa de
  estoque e histórico (`fullyDiscounted: true`).

## Identificador do Pix (EndToEndId, Sprint 08.3.5.1)
**Fonte oficial:** Banco Central, Catálogo de Serviços do SFN, volume VI, pacote `spi.5.13.2`
(<https://www.bcb.gov.br/content/estabilidadefinanceira/cedsfn/Catalogos/spi.5.13.2.zip>, lido em 24/12/2026):
planilha `PACS008.xlsx` e esquema `pacs.008.spi.1.16.xsd`. São 32 caracteres, com distinção de maiúsculas:

| Parte | Tamanho | Regra |
|---|---|---|
| `E` | 1 | fixo |
| agente | 8 | `[0-9A-Z]`: ISPB do participante ou início do CNPJ do iniciador (**pode ter letras**) |
| `yyyyMMddHHmm` | 12 | data e hora **em UTC** (3 h à frente de Brasília) |
| sequencial | 11 | `[a-zA-Z0-9]` |

- **Não é o TxId:** o TxId é escolhido por quem recebe (26 a 35 letras e números na API Pix 2.11.0) e não tem
  estrutura fixa. Ele continua aceito como referência comum, desde que sem 13+ dígitos seguidos.
- **Uma só expressão** na API (`PIX_END_TO_END_ID`), no PDV e no CHECK `payment_external_id_valid`; um teste
  confere que são idênticas. Exige data existente (bissextos incluídos), anos 2020–2099.
- **Só no Pix.** Em débito/crédito é recusado (`400 INVALID_REFERENCE`). Número de cartão é recusado em todas
  as formas. Espaços de copiar e colar são removidos. A mensagem de erro nunca repete o valor.
- **Opcional:** a venda em Pix pode ser concluída sem identificador (`Payment.externalId` nulo).
- **Não confirma o pagamento:** a confirmação do recebimento pelo operador continua obrigatória, e o sistema
  não consulta o Banco Central. A tolerância de 12 h do SPI vale para o processamento e não é conferida aqui.
- A API é mais estrita que o banco: um código quase igual a um E2E, com agente terminado em letra (menos de 13
  dígitos seguidos), é recusado pela API e aceito pelo CHECK. É proposital: o CHECK novo só **amplia** o
  anterior, então nenhum registro existente o viola.
- **Reutilização não é detectada:** o mesmo E2E é aceito em duas vendas distintas, sem aviso (ver Pendências). A
  idempotência impede registrar duas vezes a *mesma* venda, não reaproveitar um comprovante.
- Se o banco recusar a referência (versão nova com a migration pendente), a venda é desfeita por inteiro e a
  resposta é `400 INVALID_REFERENCE`, sem levar a linha recusada para o log.

**Migration `20261224T0517_pix_end_to_end_id`** (contrato `29594fd1c40c…` → `44a2bc79c055…`): duas operações, na
mesma transação, trocam só o CHECK `payment_external_id_valid`. Não altera dados, permissões nem gatilhos.
- **Aplicada em 25/12/2026** em 5432 e 5434, com backup validado antes de cada aplicação. Comparação antes/depois:
  dados idênticos (47 registros em 5432, 108 em 5434); mudaram só o CHECK e os metadados do Prisma.
- **Ordem em outros bancos:** backup, migration e só depois a versão nova da aplicação.
- **Falha no meio:** nada muda; corrigir a causa e repetir. A troca exige trava exclusiva em `Payment`: aplicar
  com o backend parado. `PGOPTIONS` não limitou a espera pela trava; use `?options=-c%20lock_timeout%3D3000` na URL.
- **Reversão, antes de existir venda com E2E:** `prisma migration plan --from 44a2bc79c055… --to 29594fd1c40c…`
  gera a migration inversa (ensaiada: a estrutura volta idêntica).
- **Reversão, depois de gravar um E2E:** a inversa é recusada sem alterar nada, porque a regra antiga não aceita
  esses registros (e vendas concluídas são imutáveis). O caminho é corrigir para a frente; restaurar o backup
  perde as vendas posteriores a ele. **Já é o caso da 5434**, que tem vendas com E2E desde a homologação manual; na
  5432 passa a valer na primeira venda com E2E.

## Autorização gerencial
- Credenciais conferidas por `AuthService.verifyCredentials` (Argon2, tempo constante, sem emitir sessão).
  Erro genérico `AUTHORIZATION_DENIED` para credencial inválida, autorizador inativo, o próprio
  operador ou perfil insuficiente. Limite de tentativas: 5 por login do autorizador e 10 por operador na
  janela de `loginRateLimit.ttlMs` (só falhas contam) → 429. Cada verificação em curso ocupa uma vaga do
  limite, reservada no mesmo passo síncrono da conferência (`PosAuthorizationAttempts.begin`): solicitações
  simultâneas nunca verificam mais senhas que o limite, e a vaga volta quando não há falha (Sprint 08.3.4.1).
  **Limitação:** o contador fica em memória,
  por processo (como o limite de login, ver AUTH.md): reinício do servidor zera a janela e, com várias
  instâncias, cada uma conta separadamente. Um armazenamento compartilhado (ex.: Redis) fica para quando
  houver mais de uma instância; não faz parte desta etapa.
- Mudança do autorizador invalida a autorização (Sprint 08.3.2): ao conceder, a linha do autorizador fica
  `FOR SHARE` até o commit e o carimbo de credenciais lido na verificação Argon2 é reconferido
  (`AuthService.credentialsUnchanged`); depois, qualquer troca de senha, perfil, desativação ou logout move
  `User.updatedAt` para depois de `createdAt` da autorização, e a finalização/espera recusa com
  `AUTHORIZATION_INVALID`. Todas essas rotinas travam a linha do usuário *antes* de ler o relógio
  (`clock_timestamp()`): quem esperou pela concessão recebe um carimbo posterior a ela (Sprint 08.3.2.2;
  antes, um logout iniciado durante a concessão podia ficar com carimbo anterior e não invalidá-la).
- O token (32 bytes aleatórios) é devolvido uma vez; o banco guarda só o sha256. Vínculo:
  `approvalHash = sha256(fingerprint + operador + vendedor + caixa)`, além de subtotal, desconto e
  `expiresAt` (≤ 2 min, relógio do banco).
- Na finalização: trava a autorização (`FOR UPDATE`), confere token, operador, uso, validade, autorizador
  ativo com o mesmo perfil, vínculo e reavalia o carrinho com o limite do autorizador; consome no mesmo
  commit da venda (`usedAt`, `usedFor`, `orderId`). Gatilho impede reuso, edição e exclusão.
- Venda em espera: a autorização é consumida ao colocar em espera (`heldSaleId`) e **nunca** guardada com a
  venda; ao recuperar, um desconto acima do limite volta como `pendingDiscount` com a divergência
  `DISCOUNT_NEEDS_AUTHORIZATION` e exige nova autorização.

## Revalidação na finalização
Produtos/variantes ativos, quantidade e disponibilidade (com reservas vencidas expiradas antes), preços e
promoções, composição dos kits, desconto e autorização, vendedor e operador ativos, caixa aberto e o
mesmo `cashSessionId`, pagamentos contra o total do servidor. Mudou preço/disponibilidade →
`409 SALE_REVIEW_REQUIRED` com o `quote` novo; nunca finaliza silenciosamente outro valor.
Se havia Pix/cartão já confirmado, a resposta traz `reconciliation` (aviso explícito de conciliação
manual; nada é cobrado de novo automaticamente).

## Recuperação após F5 ou resposta perdida (Sprint 08.3.2)
- Antes de enviar `POST /pos/sales`, o PDV grava em `sessionStorage` (`pdv:sale-attempt:<operador>`) só:
  chave da tentativa, operador, caixa, total conferido e quais formas eletrônicas foram marcadas como
  recebidas (com valor). Nunca cliente, carrinho, referência/NSU, dados de cartão, senha ou token de
  autorização. O registro é lido com validação estrita e serve apenas para perguntar ao servidor.
- `GET /pos/sale-attempts/:key` (somente leitura, `no-store`): `IN_PROGRESS` enquanto a finalização com a
  chave ainda roda (a finalização segura um advisory lock da chave durante toda a transação e a consulta
  só *tenta* esse lock, sem esperar); `COMPLETED` com a venda e o troco, mesmo com o caixa já fechado;
  `NOT_FOUND` quando não há finalização em curso nem venda com a chave *até aquele momento*. Venda de outro
  operador → `403 SALE_ATTEMPT_FORBIDDEN`, sem dados. Antes do advisory lock, a consulta olha o registro em
  memória das finalizações recebidas e ainda não respondidas por este processo (inclusive as que esperam
  conexão do pool) e responde `IN_PROGRESS` (Sprint 08.3.2.1).
- **`NOT_FOUND` não é garantia absoluta.** Uma requisição ainda em trânsito na rede, ou recebida por outra
  instância (o registro em memória é por processo), pode concluir depois da resposta. Por isso o PDV só
  libera "Encerrar pendência" após **dois** `NOT_FOUND` com pelo menos 5 s de intervalo e 30 s desde o
  envio (relógio do navegador: salvaguarda de UX, não garantia), reconsultando sozinho; o texto nunca
  afirma "certamente". Se depois disso a venda original concluir, ela aparece normalmente em Vendas e no
  caixa (nada é perdido nem duplicado pelo servidor); o risco residual é só de o operador cobrar de novo.
  Proposta, não implementada (exige nova tabela): um registro persistente de "tentativa encerrada"
  (`PosSaleAttemptClosure`, chave única) gravado ao encerrar a pendência e verificado sob o mesmo advisory
  lock pela finalização, que passaria a recusar a chave — tornaria o `NOT_FOUND` definitivo.
- Após F5: o PDV bloqueia uma nova finalização e consulta. Concluída → mostra a confirmação, atualiza
  estoque e caixa e só então apaga o registro. Em andamento → consulta de novo (nunca "inexistente").
  Não registrada → orienta; se havia Pix/cartão marcado, exige que o operador confirme ter conferido os
  recebimentos antes de encerrar a pendência. Sem resposta → mantém o bloqueio. Nada é reenviado,
  cobrado ou finalizado automaticamente; o carrinho (ids e quantidades) continua salvo.
- Tentativa com resultado desconhecido ainda na memória da página e caixa fechado (ou trocado) depois: o
  PDV não reenvia; passa à mesma consulta somente leitura.
- **Sessão expirada (Sprint 08.3.4.1):** só uma recusa do serviço de vendas (com `code`) prova que nada foi
  gravado e apaga o registro (`isDefinitiveRefusal`). `401`, `429`, `5xx`, falta de resposta ou bloqueio de
  acesso sem `code` acontecem antes de o serviço olhar a chave: o registro fica, e o mesmo operador, ao
  entrar de novo, passa pela consulta acima antes de poder finalizar outra venda. Outro operador só vê o aviso.
- `sessionStorage` é da aba: fechar a aba ou o navegador apaga o registro e, com ele, esta recuperação
  (a venda, se gravada, continua em Vendas). Nenhum dado sensível é guardado no navegador.
- Outro operador na mesma aba vê apenas um aviso; o registro continua do operador original. A
  autorização gerencial não sobrevive ao F5 (fica só em memória): uma nova finalização pede nova
  autorização.

## Estoque
`StockService.sellAvailable`: saída de `physicalStock` limitada a `physical − reserved`; reservado nunca
muda; custo médio mantido; um `StockMovement` `SALE` por variante consolidada (kits + avulsos somados),
em ordem crescente de id. Ex.: físico 5, reservado 2 → vende 3; 4 é recusado.

## Concorrência e idempotência
Ordem de bloqueio (sempre a mesma; compatível com caixa, estoque e reservas):
advisory lock da chave da tentativa (só a mesma chave disputa) → `CashSession FOR UPDATE` → `User` operador/vendedor `FOR SHARE` (id crescente) →
`PosDiscountAuthorization FOR UPDATE` → autorizador `FOR SHARE` → pedidos vencidos `SKIP LOCKED` →
`StockReservation` → `ProductVariant` (id crescente, `FOR NO KEY UPDATE`, via `ReservationService.sweepAndLock`).
- Chave por tentativa + `requestHash`. Mesma chave e mesmo pedido → resultado original
  (`replayed: true`), inclusive depois do fechamento do caixa. Mesma chave com outros dados →
  `IDEMPOTENCY_KEY_CONFLICT`. `INSERT … ON CONFLICT DO NOTHING` + nova leitura sob o bloqueio da sessão.
- Pagamentos usam chave derivada (`pdv_` + sha256(chave|forma)); `CashMovement.paymentId` único.
- Fechamento concorrente: a venda trava a sessão primeiro; o fechamento espera e soma a venda, ou a venda
  espera e recebe `CASH_SESSION_CLOSED`. O gatilho `order_pdv_sale_guard` recusa venda em sessão não aberta.

## Gatilhos e restrições alterados (explicação)
| Objeto | Antes | Agora |
|---|---|---|
| CHECK do tipo de `CashMovement` | `SUPPLY`, `WITHDRAWAL` | + `SALE` (enum recriado pelo planner) |
| `cash_session_closing_math` | sem vendas | inclui `coalesce("cashSalesTotal", 0)`; sessões antigas seguem válidas |
| `cash_session_guard` | regras de imutabilidade | `CREATE OR REPLACE` com as mesmas regras + no fechamento novo exige `cashSalesTotal` e confere os três totais com os movimentos |
| `cash_movement_guard` | só em sessão aberta; sem UPDATE/DELETE | + `SALE` exige pagamento `CASH` confirmado de venda da mesma sessão **em construção**, com o mesmo valor |
| novos | — | `order_pdv_sale_guard`, `pos_sale_items_guard` (OrderItem/OrderItemVariant), guarda de `Payment`, guarda de `PosDiscountAuthorization`, `pdv_sale_integrity` (constraint trigger adiado) |

### Estado de construção e selagem (Sprint 08.3.2.1; substitui a identidade por `completedAt`)
A venda do PDV é inserida `status = PENDING` (em construção) e, depois de itens, saída de estoque,
pagamentos, recebimento em dinheiro e consumo da autorização, selada com `PENDING → COMPLETED`
(`PosSalesRepository.complete`). `order_pdv_sale_guard` só aceita a venda nascendo `PENDING` (e com
`completedAt` = hora do servidor, sem papel de identidade), só a transição `PENDING → COMPLETED` saindo de
`PENDING` e nunca a volta para `PENDING`. Os gatilhos de `OrderItem`, `OrderItemVariant`, `Payment` e o
recebimento `SALE` só aceitam `INSERT` com o pedido `PENDING` (e recusam pedido invisível para a
transação). Como `pdv_sale_integrity` recusa o COMMIT de venda que não esteja `COMPLETED`, uma venda
`PENDING` só existe dentro da própria transação: nenhuma outra transação consegue acrescentar linhas,
nem no mesmo milissegundo — não há dependência de relógio nem de precisão. Cancelamento/estorno futuros
mudam `status` (permitido a partir de `COMPLETED`) e entram como registros compensatórios.

### Integridade financeira no estado final (`pdv_sale_integrity`)
`CREATE CONSTRAINT TRIGGER … AFTER INSERT ON "Order" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN
(cashSessionId IS NOT NULL)`: um evento por venda, avaliado no COMMIT (ou antes, com `SET CONSTRAINTS
"public"."pdv_sale_integrity" IMMEDIATE`, que a finalização executa logo após selar — o evento não roda
de novo). Lê a venda gravada com uma agregação por tabela, nas FKs indexadas. Exige: venda `COMPLETED`;
`total = subtotal − desconto`; ao menos um item; `totalPrice = unitPrice × quantity`; rateio
(`allocatedTotal`) somando o item; `SIMPLE` com exatamente uma variante da mesma quantidade; quantidades
de kit múltiplas da quantidade do item; soma dos itens = subtotal; saídas `SALE` de estoque iguais às
variantes vendidas (por variante); total 0 → nenhum pagamento e nenhuma entrada de caixa; total > 0 →
pagamentos confirmados, um por forma, somando o total, dinheiro com `recebido − troco = valor`,
eletrônicos sem troco e sem valor recebido, parcelas válidas; entradas de caixa só `SALE`, da mesma
sessão, ligadas a pagamento `CASH` desta venda com o mesmo valor, em número e soma iguais aos pagamentos
em dinheiro. Qualquer divergência → `23514` e a transação inteira é desfeita; a API responde `500
SALE_INTEGRITY_FAILED` (defeito, nunca erro do usuário). Pedidos de outros canais e pedidos antigos não
disparam o gatilho.

### Limites de valor (`Numeric(12, 2)`)
Todas as colunas de dinheiro vão até R$ 9.999.999.999,99 (999.999.999.999 centavos). Em centavos
inteiros: total de cada linha (quantidade × preço) e soma das linhas → `CART_INVALID` (linha
`AMOUNT_LIMIT`) no carrinho/espera/autorização e `400 AMOUNT_OUT_OF_RANGE` na finalização; pagamentos,
recebido e troco já são limitados pelo formato (`\d{1,10}.\d{2}`) e pelo total; totais acumulados da
sessão (suprimentos, sangrias, vendas em dinheiro e saldo esperado) → `400 CASH_AMOUNT_OUT_OF_RANGE` no
movimento de caixa e na venda. Nenhum desses casos chega ao banco como estouro (HTTP 500).

## Histórico de vendas e filtros da interface
- OWNER e MANAGER veem todas as vendas e o total filtrado; SELLER vê só as que operou ou que lhe foram
  atribuídas, sem total geral (escopo aplicado pela API).
- O filtro por forma de pagamento traz cada venda uma vez, pelo **valor total** da venda. Uma venda mista
  aparece em cada uma de suas formas; por isso a soma dos totais por forma pode passar do total vendido. O
  valor recebido em cada forma está nos `Payment` e no resumo do caixa.
- Nas páginas Vendas, Produtos, Estoque, Histórico de movimentações e Reservas, a URL é a única fonte dos
  filtros. A query string muda com `window.history.replaceState` (não `router.replace`) e o `page.tsx`
  aguarda `searchParams`: no Next 16.2, uma página estática aberta já filtrada guardava aquele endereço e
  voltava a ele em silêncio. Código compartilhado: `useUrlFilters.ts`, `url-filters.ts`,
  `catalog-filters.ts` e `pos-sales-filters.ts`.

## Pendências e limitações conhecidas
1. **Sem proteção contra reutilização do EndToEndId em vendas distintas.** A API, o banco e o PDV aceitam um E2E já
   usado em outra venda, sem aviso. Até a correção, que será tratada em etapa separada, a conferência do recebimento
   no aplicativo do banco é a única barreira contra um comprovante reapresentado.
2. **Validação de ids e datas nos demais módulos.** Só `GET /pos/sales` e `GET /pos/sales/:id` foram
   corrigidos. Id acima de `int4` (2.147.483.647) ainda gera erro 500, em vez de 400, nas rotas de Caixa,
   Produtos, Estoque, Funcionários e `GET /pos/products/:id`; data inexistente, em `GET /cash/sessions`.
   Resposta genérica, sem detalhe do banco nem efeito nos dados. Correção: reutilizar `MAX_ID` e
   `IsCalendarDate` (`catalog/shared/validation.ts`).
3. **Limites de tentativas em memória.** Os contadores do login e da autorização gerencial valem por
   processo: reiniciar o servidor os zera e, com várias instâncias, cada uma conta separadamente. Antes de
   usar mais de uma instância, é preciso um armazenamento compartilhado.

Corrigido na Sprint 08.3.4.1: tentativa perdida ao expirar a sessão (ver Recuperação), limite de senhas
contornável por solicitações simultâneas (ver Autorização gerencial) e erro 500 em `GET /pos/sales` com data
inexistente ou id acima de `int4` (agora `400`; `GET /pos/sales/:id` também).

### Limitação mantida
Os limites de tentativas (autorização gerencial, login) e o registro de finalizações em andamento são em
memória, por processo: com várias instâncias só o advisory lock e o banco são compartilhados.

O histórico financeiro da venda é imutável; continuam mutáveis apenas `status`, `paymentStatus`,
`deliveryStatus`, `canceledAt`, `notes` e `updatedAt` (base para cancelamento/estorno futuros, que
entrarão como novos movimentos, nunca como edição).

## Validação da Sprint 08.3
- Homologação manual aprovada pelo responsável em 24/12/2026, em banco próprio com dados sintéticos: 10
  vendas (R$ 980,23), dinheiro, Pix, débito, crédito parcelado, pagamento misto, conjunto, desconto com
  autorização, caixa fechado com divergência simulada de −R$ 9,90. Auditoria final sem inconsistências.
- Concorrência: três rodadas completas em banco de testes isolado (177/177), além de PV13–PV17 (5/5).

### Identificador do Pix (Sprint 08.3.5)
- Ensaio da migration em cópia restaurada do banco local: integração 116 aprovados e 1 ignorado (só se aplica com a
  migration pendente); concorrência 59/59; falha simulada, trava ocupada e reversão conferidas.
- Testes automatizados em cópia descartável da homologação: API 41/41 e navegador 25/25 (E2E válido e inválido, sem
  referência, misto, histórico, recuperação, reenvio da mesma venda e os três perfis).
- Homologação manual aprovada pelo responsável em 25/12/2026, com dados sintéticos. Totais acumulados na 5434: 13
  vendas (R$ 1.180,13) e 15 pagamentos: dinheiro R$ 169,90, crédito R$ 434,93, débito R$ 79,90 e Pix R$ 495,40.
  Estoque físico e disponível de 18 peças, sem reservas; caixa #1 com a divergência simulada de −R$ 9,90 e caixa #2
  fechado com R$ 319,00, sem divergência. Auditoria íntegra, 13/13.

## Fora de escopo (preparado)
Cancelamento/estorno, impressão (o detalhe da venda já tem tudo para o cupom), maquininha, Pix
automático, gateway, fiado, comissão, juros e taxas.
