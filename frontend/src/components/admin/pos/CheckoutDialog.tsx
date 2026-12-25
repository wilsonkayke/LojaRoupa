"use client";

import { useState } from "react";
import { ArrowLeft, Banknote, CreditCard, Landmark, QrCode, Trash2, Wallet } from "lucide-react";
import { ApiError } from "../../../lib/api";
import { errorMessage } from "../../../lib/errors";
import { formatBRL } from "../../../lib/money";
import type { AuthorizationRef, CartQuote, FinalizeBody, FinalizeResult } from "../../../lib/pos";
import { posApi } from "../../../lib/pos";
import type { CartLineInput, DiscountInput } from "../../../lib/pos-cart";
import {
  ELECTRONIC,
  MAX_INSTALLMENTS,
  METHOD_LABEL,
  PAYMENT_METHODS,
  REFERENCE_MAX,
  referenceError,
  newEntry,
  newSaleKey,
  parseMoneyInput,
  splitInstallments,
  suggestedAmount,
  summarize,
  toApiPayments,
  updateEntry,
  type PaymentEntry,
  type PaymentMethod,
} from "../../../lib/pos-payments";
import { isDefinitiveRefusal } from "../../../lib/pos-sale-attempt";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Alert } from "../ui/States";

/** One finalization attempt: its key is reused until a definitive answer (safe resend). */
export interface SaleAttempt {
  key: string;
  body: FinalizeBody;
  /** "unknown": the request left but no answer came back — it may or may not have been recorded. */
  status: "sending" | "unknown";
}

export interface Reconciliation {
  methods: string[];
  message: string;
}

const ICON: Record<PaymentMethod, typeof Banknote> = { CASH: Banknote, PIX: QrCode, DEBIT: Wallet, CREDIT: CreditCard };
const serverText = (e: unknown) => (e instanceof ApiError && e.messages.length ? e.messages.join(" ") : errorMessage(e));

/**
 * Checkout of the PDV: payments (cash, Pix, debit, credit, mixed) → review →
 * explicit confirmation. Electronic receipts are registered manually after
 * the operator confirms them on the terminal/app: there is no gateway, TEF or
 * automatic confirmation. The server recomputes everything; the values shown
 * here are a live preview. Card data is never asked for.
 */
export function CheckoutDialog({
  open,
  quote,
  items,
  discount,
  authorization,
  sellerId,
  sellerName,
  operatorName,
  customerName,
  customerPhone,
  cashSessionId,
  attempt,
  onAttempt,
  onClose,
  onSuccess,
  onReview,
  onCashChanged,
}: {
  open: boolean;
  quote: CartQuote;
  items: CartLineInput[];
  discount: DiscountInput | null;
  authorization: AuthorizationRef | null;
  sellerId: number;
  sellerName: string;
  operatorName: string;
  customerName?: string;
  customerPhone?: string;
  cashSessionId: number;
  attempt: SaleAttempt | null;
  onAttempt: (a: SaleAttempt | null) => void;
  onClose: () => void;
  onSuccess: (r: FinalizeResult) => void;
  /** The server asks for a new review (prices/availability/authorization changed): adopt its quote. */
  onReview: (q: CartQuote | null, message: string, reconciliation: Reconciliation | null) => void;
  onCashChanged: () => void;
}) {
  const zero = quote.total === "0.00";
  const [step, setStep] = useState<"payments" | "review">(zero || attempt ? "review" : "payments");
  const [entries, setEntries] = useState<PaymentEntry[]>(() => (zero ? [] : [newEntry("CASH", "")]));
  const [texts, setTexts] = useState<Partial<Record<PaymentMethod, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [reconciliation, setReconciliation] = useState<Reconciliation | null>(null);
  const [busy, setBusy] = useState(false);

  const summary = summarize(quote.total, entries);
  const locked = attempt?.status === "unknown";

  function add(method: PaymentMethod) {
    const amount = suggestedAmount(quote.total, entries);
    setEntries((list) => [...list, newEntry(method, amount)]);
    setTexts((t) => ({ ...t, [method]: amount ? amount.replace(".", ",") : "" }));
  }
  function patch(method: PaymentMethod, p: Partial<PaymentEntry>) {
    setError(null); // the warning referred to the previous values
    setEntries((list) => list.map((e) => (e.method === method ? updateEntry(e, p) : e)));
  }
  function remove(method: PaymentMethod) {
    setEntries((list) => list.filter((e) => e.method !== method));
    setTexts((t) => ({ ...t, [method]: undefined }));
  }

  async function send(a: SaleAttempt) {
    setBusy(true);
    setError(null);
    onAttempt({ ...a, status: "sending" });
    try {
      const r = await posApi.finalize(a.body);
      onAttempt(null);
      onSuccess(r);
    } catch (err) {
      if (err instanceof ApiError && !isDefinitiveRefusal(err, a.status === "unknown")) {
        // The sale may have been recorded: keep the SAME key; resending never duplicates it.
        // Expired session: the record outlives the login, and the PDV verifies it before any new sale.
        onAttempt({ ...a, status: "unknown" });
        setError(null);
        return;
      }
      onAttempt(null);
      const body = err instanceof ApiError ? err.body : null;
      const rec = body && typeof body.reconciliation === "object" && body.reconciliation ? (body.reconciliation as Reconciliation) : null;
      const code = err instanceof ApiError ? err.code : undefined;
      if (code === "CASH_SESSION_CLOSED" || code === "CASH_SESSION_NOT_FOUND" || code === "CASH_NOT_OPEN") onCashChanged();
      if (code === "SALE_REVIEW_REQUIRED" || code?.startsWith("AUTHORIZATION_") || code === "DISCOUNT_REQUIRES_AUTHORIZATION") {
        const q = body && typeof body.quote === "object" ? (body.quote as CartQuote) : null;
        onReview(q, serverText(err), rec);
        return;
      }
      setReconciliation(rec);
      setError(serverText(err));
    } finally {
      setBusy(false);
    }
  }

  function confirm() {
    if (attempt?.status === "unknown") return void send(attempt);
    if (!summary.ready) return setError(summary.errors[0] ?? "Complete os pagamentos.");
    const body: FinalizeBody = {
      idempotencyKey: newSaleKey(),
      cashSessionId,
      sellerId,
      items,
      discount,
      authorization,
      ...(customerName ? { customerName } : {}),
      ...(customerPhone ? { customerPhone } : {}),
      payments: toApiPayments(entries),
      expectedFingerprint: quote.fingerprint,
      expectedTotal: quote.total,
    };
    void send({ key: body.idempotencyKey, body, status: "sending" });
  }

  const shownSummary = attempt ? summarize(attempt.body.expectedTotal, entriesFromBody(attempt.body)) : summary;

  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onClose}
      size="lg"
      title={step === "payments" ? "Pagamento" : "Revisão e confirmação"}
      description={step === "payments" ? "Informe as formas de pagamento. Pix e cartões só depois de confirmados no terminal ou aplicativo." : undefined}
      footer={
        step === "payments" ? (
          <>
            <Button variant="secondary" onClick={onClose}>
              Voltar ao carrinho
            </Button>
            <Button onClick={() => (summary.ready ? (setError(null), setStep("review")) : setError(summary.errors[0] ?? "Complete os pagamentos."))} disabled={!entries.length && !zero}>
              Revisar venda
            </Button>
          </>
        ) : (
          <>
            {!attempt && !zero && (
              <Button variant="secondary" className="mr-auto" onClick={() => setStep("payments")} disabled={busy}>
                <ArrowLeft className="size-4" aria-hidden /> Editar pagamentos
              </Button>
            )}
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              {locked ? "Fechar" : "Cancelar"}
            </Button>
            <Button onClick={confirm} loading={busy} autoFocus>
              {locked ? "Reenviar a mesma venda" : "Confirmar e finalizar"}
            </Button>
          </>
        )
      }
    >
      {step === "payments" ? (
        <div className="grid gap-4 md:grid-cols-[1fr_15rem]">
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Adicionar forma de pagamento">
              {PAYMENT_METHODS.map((m) => {
                const Icon = ICON[m];
                return (
                  <Button key={m} variant="secondary" className="h-9 px-3 text-sm" disabled={entries.some((e) => e.method === m)} onClick={() => add(m)}>
                    <Icon className="size-4" aria-hidden /> {METHOD_LABEL[m]}
                  </Button>
                );
              })}
            </div>
            {!entries.length && <p className="text-sm text-slate-500">Escolha uma ou mais formas de pagamento (uma de cada).</p>}
            <ul className="space-y-2">
              {entries.map((e) => (
                <PaymentRow
                  key={e.method}
                  entry={e}
                  text={texts[e.method] ?? (e.amount ? e.amount.replace(".", ",") : "")}
                  onText={(t) => {
                    setTexts((x) => ({ ...x, [e.method]: t }));
                    patch(e.method, { amount: parseMoneyInput(t) ?? (t.trim() ? "invalid" : "") });
                  }}
                  onPatch={(p) => patch(e.method, p)}
                  onRemove={() => remove(e.method)}
                />
              ))}
            </ul>
          </div>
          <Totals total={quote.total} s={summary} />
          {error && (
            <div className="md:col-span-2">
              <Alert tone="warning">{error}</Alert>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          {locked && (
            <Alert tone="warning">
              Resultado não confirmado pelo servidor: a venda pode ter sido registrada. <strong>Não cobre novamente.</strong> Use &quot;Reenviar a mesma venda&quot; — o
              reenvio usa a mesma identificação e nunca duplica a venda, o estoque ou o caixa; se ela já tiver sido registrada, o resultado original é
              exibido.
            </Alert>
          )}
          <div className="grid gap-3 md:grid-cols-[1fr_15rem]">
            <div className="space-y-2">
              <dl className="grid grid-cols-[8rem_1fr] gap-x-2 gap-y-0.5 text-slate-700">
                <dt className="text-slate-500">Vendedor</dt>
                <dd>{sellerName}</dd>
                <dt className="text-slate-500">Operador</dt>
                <dd>{operatorName}</dd>
                {customerName && (
                  <>
                    <dt className="text-slate-500">Cliente</dt>
                    <dd>{customerName}</dd>
                  </>
                )}
              </dl>
              <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
                {quote.lines.map((l) => (
                  <li key={l.key} className="flex items-baseline justify-between gap-2 px-3 py-1.5">
                    <span className="min-w-0 truncate">
                      {l.quantity}× {l.name}
                      {l.variant ? <span className="text-slate-500"> — {l.variant.color} / {l.variant.size}</span> : null}
                    </span>
                    <span className="shrink-0 tabular-nums">{formatBRL(l.lineTotal)}</span>
                  </li>
                ))}
              </ul>
              <dl className="space-y-0.5">
                <Row label="Subtotal" value={formatBRL(quote.subtotal)} />
                {quote.discountTotal !== "0.00" && <Row label={`Desconto${quote.discount?.reason ? ` · ${quote.discount.reason}` : ""}`} value={`− ${formatBRL(quote.discountTotal)}`} />}
                {zero && <p className="text-xs font-medium text-amber-800">Venda com desconto total (100%) autorizado: sem pagamento e sem entrada no caixa.</p>}
              </dl>
              {!zero && (
                <ul className="space-y-0.5 text-slate-700">
                  {(attempt ? entriesFromBody(attempt.body) : entries).map((e) => (
                    <li key={e.method} className="flex justify-between">
                      <span>
                        {METHOD_LABEL[e.method]}
                        {e.method === "CREDIT" && e.installments > 1 ? ` · ${e.installments}x de ${formatBRL(splitInstallments(e.amount, e.installments)[0] ?? e.amount)}` : ""}
                        {e.method === "CASH" ? " (recebido)" : ""}
                      </span>
                      <span className="tabular-nums">{formatBRL(e.amount)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <Totals total={attempt ? attempt.body.expectedTotal : quote.total} s={shownSummary} />
          </div>
          {reconciliation && (
            <Alert tone="error">
              <strong>Conciliação manual necessária.</strong> {reconciliation.message}
            </Alert>
          )}
          {error && <Alert>{error}</Alert>}
        </div>
      )}
    </Dialog>
  );
}

function entriesFromBody(b: FinalizeBody): PaymentEntry[] {
  return b.payments.map((p) => ({
    method: p.method as PaymentMethod,
    amount: p.amount,
    installments: p.installments ?? 1,
    confirmed: p.confirmed ?? false,
    reference: p.reference ?? "",
  }));
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between text-slate-600">
      <dt className="min-w-0 truncate">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function Totals({ total, s }: { total: string; s: ReturnType<typeof summarize> }) {
  return (
    <aside className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3" aria-live="polite">
      <div className="flex items-baseline justify-between">
        <span className="text-sm font-semibold text-slate-900">Total</span>
        <span className="text-2xl font-bold tabular-nums text-slate-900">{formatBRL(total)}</span>
      </div>
      <div className="flex justify-between text-sm text-slate-600">
        <span>Pago</span>
        <span className="tabular-nums">{formatBRL(s.paid)}</span>
      </div>
      <div className={`flex justify-between text-sm ${s.remaining !== "0.00" ? "font-semibold text-red-700" : "text-slate-600"}`}>
        <span>Restante</span>
        <span className="tabular-nums">{formatBRL(s.remaining)}</span>
      </div>
      <div className={`rounded-md px-2 py-1.5 ${s.change !== "0.00" ? "bg-emerald-100 text-emerald-900" : "text-slate-500"}`}>
        <div className="flex items-baseline justify-between">
          <span className="text-sm font-semibold">Troco</span>
          <span className="text-xl font-bold tabular-nums">{formatBRL(s.change)}</span>
        </div>
      </div>
      {s.cashNet !== "0.00" && (
        <p className="flex items-center gap-1 text-xs text-slate-500">
          <Landmark className="size-3.5" aria-hidden /> Entra na gaveta: {formatBRL(s.cashNet)}
        </p>
      )}
    </aside>
  );
}

function PaymentRow({
  entry,
  text,
  onText,
  onPatch,
  onRemove,
}: {
  entry: PaymentEntry;
  text: string;
  onText: (t: string) => void;
  onPatch: (p: Partial<PaymentEntry>) => void;
  onRemove: () => void;
}) {
  const Icon = ICON[entry.method];
  const id = `pay-${entry.method}`;
  const electronic = ELECTRONIC.has(entry.method);
  const valid = /^\d+\.\d{2}$/.test(entry.amount);
  const pix = entry.method === "PIX";
  const refError = electronic ? referenceError(entry.method, entry.reference) : null;
  return (
    <li className="rounded-md border border-slate-200 bg-white p-2.5">
      <div className="flex items-center gap-2">
        <Icon className="size-4 shrink-0 text-slate-500" aria-hidden />
        <label htmlFor={id} className="w-28 shrink-0 text-sm font-medium text-slate-800">
          {entry.method === "CASH" ? "Dinheiro recebido" : METHOD_LABEL[entry.method]}
        </label>
        <input
          id={id}
          inputMode="decimal"
          value={text}
          onChange={(e) => onText(e.target.value.slice(0, 16))}
          placeholder="0,00"
          aria-invalid={(!!text && !valid) || undefined}
          className={`h-9 min-w-0 flex-1 rounded-md border px-2 text-right text-base tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-600/20 ${
            text && !valid ? "border-red-500" : "border-slate-300 focus:border-indigo-600"
          }`}
        />
        <button type="button" onClick={onRemove} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-700" aria-label={`Remover ${METHOD_LABEL[entry.method]}`}>
          <Trash2 className="size-4" aria-hidden />
        </button>
      </div>
      {entry.method === "CREDIT" && (
        <div className="mt-2 flex flex-wrap items-center gap-2 pl-6 text-sm">
          <label htmlFor={`${id}-inst`} className="text-slate-600">
            Parcelas
          </label>
          <select
            id={`${id}-inst`}
            value={entry.installments}
            onChange={(e) => onPatch({ installments: Number(e.target.value) })}
            className="h-8 rounded-md border border-slate-300 bg-white px-2 text-sm focus:border-indigo-600 focus:outline-none"
          >
            {Array.from({ length: MAX_INSTALLMENTS }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}x
              </option>
            ))}
          </select>
          {valid && entry.installments > 1 && (
            <span className="text-xs text-slate-500">
              {splitInstallments(entry.amount, entry.installments)
                .map((p) => formatBRL(p))
                .join(" + ")}{" "}
              (sem juros)
            </span>
          )}
        </div>
      )}
      {electronic && (
        <div className={`mt-2 grid gap-2 pl-6 ${pix ? "" : "sm:grid-cols-[1fr_12rem]"}`}>
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" className="mt-0.5 size-4" checked={entry.confirmed} onChange={(e) => onPatch({ confirmed: e.target.checked })} />
            <span>
              Recebimento <strong>confirmado</strong> no {pix ? "aplicativo do banco" : "terminal de cartão"}
            </span>
          </label>
          <div>
            <input
              value={entry.reference}
              onChange={(e) => onPatch({ reference: e.target.value.slice(0, REFERENCE_MAX) })}
              placeholder={pix ? "Identificador do Pix (E2E), opcional" : "NSU/autorização (opcional)"}
              aria-label={pix ? "Identificador do Pix, E2E (opcional)" : `Referência ${METHOD_LABEL[entry.method]} (opcional, nunca o número do cartão)`}
              aria-invalid={!!refError || undefined}
              aria-describedby={pix || refError ? `${id}-ref` : undefined}
              autoComplete="off"
              spellCheck={false}
              className={`h-8 w-full rounded-md border px-2 text-sm focus:outline-none ${refError ? "border-red-500" : "border-slate-300 focus:border-indigo-600"}`}
            />
            {(pix || refError) && (
              <p id={`${id}-ref`} className={`mt-1 text-xs ${refError ? "text-red-700" : "text-slate-500"}`}>
                {refError ?? "Código de 32 caracteres do comprovante, começando com E. Não substitui a confirmação do recebimento."}
              </p>
            )}
          </div>
        </div>
      )}
    </li>
  );
}
