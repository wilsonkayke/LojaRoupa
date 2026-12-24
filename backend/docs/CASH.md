# Caixa do PDV: modelagem e decisões

## Tabelas (migration `20261221T1858_pos_cash_sessions`, ainda não aplicada)

- **`CashSession`**: uma sessão financeira da gaveta.
  - Abertura: `openingAmount`, `openingNote`, `openedById`, `openedAt` (hora do servidor), `openKey` e `openHash`.
  - Fechamento: `closedById`, `closedAt`, `closingKey` e `closingHash`, os totais congelados (`suppliesTotal`, `withdrawalsTotal`, `expectedAmount`), `countedAmount`, `difference` (contado − esperado), `closingNote` e `blindClose`.
- **`CashMovement`**: suprimento (`SUPPLY`), sangria (`WITHDRAWAL`) ou recebimento líquido de venda em dinheiro (`SALE`, Sprint 08.3.1).
  - Campos: valor sempre positivo, justificativa, operador, chave de idempotência e hash do pedido.
  - O sinal vem do tipo (`src/cash/cash-math.ts`, `CASH_DIRECTION`).
- Os valores usam `Money = Numeric(12,2)` e são calculados em centavos (`bigint`). Nunca há ponto flutuante.
- O **saldo inicial fica só na sessão** e nunca vira movimento, então não é contado duas vezes.
  `esperado = inicial + Σ suprimentos + Σ vendas em dinheiro (líquido) − Σ sangrias`.
- **Vendas (Sprint 08.3.1, migration `20261221T2206_pos_sales_payments`):** cada pagamento `CASH`
  confirmado de uma venda do PDV gera **um** `CashMovement` `SALE` com o valor **líquido**
  (recebido − troco), ligado a `orderId` e `paymentId` (único). Pix, débito e crédito **nunca** entram
  na gaveta: aparecem separados (`pixTotal`, `debitTotal`, `creditTotal`), somados dos `Payment`
  confirmados das vendas da sessão. Os movimentos `SALE` não aparecem na lista de suprimentos/sangrias.
  - O fechamento congela `cashSalesTotal`. Sessões fechadas antes desta migration ficam com `NULL`
    (lido como 0), e continuam válidas.
  - Visão OWNER/MANAGER: abertura, suprimentos, sangrias, vendas em dinheiro, Pix, débito, crédito,
    total vendido, esperado em dinheiro e número de vendas. SELLER continua sem nenhum valor e o
    fechamento às cegas não muda.
- **Cancelamentos e estornos (futuro):** entram como novos `CashMovementType`, cada um com seu sinal
  em `CASH_DIRECTION`.
- **Múltiplos terminais (futuro):** basta uma coluna `terminalId` incluída no índice `cash_session_single_open`.

## Garantias no banco
| Regra | Como |
|---|---|
| Um único caixa aberto | Índice único parcial `cash_session_single_open` (`status = 'OPEN'`) |
| Fechamento coerente | CHECKs `cash_session_closing_complete`, `cash_session_closing_math` (esperado e diferença conferidos pelo banco; desde 08.3.1 inclui `coalesce("cashSalesTotal", 0)`) e `cash_session_closing_note_required`. Gatilho `cash_session_guard` v2: um fechamento novo exige `cashSalesTotal` e confere suprimentos, sangrias e vendas com a soma real dos movimentos |
| Venda só em caixa aberto | Gatilho `order_pdv_sale_guard` (`FOR SHARE` na sessão) e `cash_movement_guard` v2: `SALE` exige pagamento `CASH` confirmado de uma venda da mesma sessão com o mesmo valor líquido; CHECK `cash_movement_sale_link` |
| Valores válidos | `openingAmount >= 0`; `amount > 0`; formato de chaves e hashes; textos não vazios com até 500 caracteres |
| Sessão encerrada imutável | Gatilho `cash_session_guard`: nada muda depois de `CLOSED` (inclusive reabrir); dados de abertura nunca mudam; `DELETE` recusado |
| Movimento só em sessão aberta | Gatilho `cash_movement_guard` (`FOR SHARE` na sessão); `UPDATE` e `DELETE` recusados |
| Permissões mínimas | `loja_roupa_app`: `CashSession` com SELECT, INSERT e UPDATE; `CashMovement` com SELECT e INSERT; sem DELETE e sem TRUNCATE |
| Histórico preservado | FKs para `User` com `ON DELETE RESTRICT`; funcionários desativados continuam aparecendo |

## Concorrência e idempotência
- Toda operação numa sessão existente trava **primeiro e somente** a linha da sessão (`FOR UPDATE`).
  A ordem de bloqueio é sempre a mesma. Só depois disso vêm a verificação da chave, do estado e do saldo.
- Duas sangrias simultâneas rodam em série: a segunda já enxerga a primeira e é recusada se faltar
  saldo (`INSUFFICIENT_CASH`).
- Suprimentos e sangrias concorrentes com o fechamento: o fechamento soma exatamente os movimentos
  confirmados antes dele. O que chega depois recebe `CASH_SESSION_CLOSED`.
- Abertura: `INSERT … ON CONFLICT DO NOTHING`. Se a chave for repetida, a resposta é a original.
  Se outra sessão já estiver aberta, `CASH_ALREADY_OPEN`.
- A chave do cliente acompanha o hash SHA-256 do pedido normalizado (operação, sessão, operador e
  dados). Mesma chave e mesmo pedido devolvem o resultado original com `replayed: true`. Mesma chave
  com outros dados dá `IDEMPOTENCY_KEY_CONFLICT`.
- Suprimento, sangria e fechamento levam o id da sessão na URL. Uma requisição antiga para uma sessão
  já fechada nunca atinge a sessão nova.

## Autorização (backend)
- O operador é sempre o usuário da sessão autenticada.
- **OWNER e MANAGER:** tudo — saldo, suprimento, sangria, histórico, divergências e detalhes.
- **SELLER:**
  - pode abrir o caixa, ver se ele está aberto (sem nenhum valor) e fechá-lo **às cegas**;
  - o fechamento exige observação da conferência antes de qualquer cálculo, então nenhuma resposta ou
    mensagem de erro depende do saldo esperado;
  - não pode fazer suprimento nem sangria, nem consultar histórico ou divergências (403).

## Dia comercial
`America/Bahia`. As datas são guardadas em `timestamptz`. O caixa não fecha à meia-noite: a API
informa `fromPreviousDay` e a interface mostra um alerta.
