/**
 * PDV checkout: payment entries, live paid/remaining/change and installment
 * preview. No imports (tested with node --test). Early feedback only: the
 * server re-validates every amount and computes the change it records.
 * Money is handled as integer cents (bigint): never floating point.
 */

export type PaymentMethod = "CASH" | "PIX" | "DEBIT" | "CREDIT";
export const PAYMENT_METHODS: readonly PaymentMethod[] = ["CASH", "PIX", "DEBIT", "CREDIT"];
export const ELECTRONIC: ReadonlySet<PaymentMethod> = new Set(["PIX", "DEBIT", "CREDIT"]);
export const MAX_INSTALLMENTS = 12;
export const REFERENCE_MAX = 60;

export const METHOD_LABEL: Record<PaymentMethod, string> = { CASH: "Dinheiro", PIX: "Pix", DEBIT: "Débito", CREDIT: "Crédito" };

/** One entry of the checkout as the operator edits it (amount in "123.45" API format). */
export interface PaymentEntry {
  method: PaymentMethod;
  /** CASH: amount RECEIVED from the customer; others: amount charged. */
  amount: string;
  installments: number;
  /** Electronic only: the operator confirmed the receipt on the terminal/app. */
  confirmed: boolean;
  reference: string;
}

/**
 * Pix EndToEndId (Central Bank, SPI catalog, pacs.008): E + agent (8) + UTC date
 * and time (12) + 11 characters. Same expression as the server and the database.
 */
export const PIX_END_TO_END_ID =
  /^E[0-9A-Z]{8}(20[2-9][0-9]((0[13578]|1[02])(0[1-9]|[12][0-9]|3[01])|(0[469]|11)(0[1-9]|[12][0-9]|30)|02(0[1-9]|1[0-9]|2[0-8]))|20(2[048]|[468][048]|[3579][26])0229)([01][0-9]|2[0-3])[0-5][0-9][a-zA-Z0-9]{11}$/;
const LOOKS_LIKE_END_TO_END_ID = /^E([0-9A-Z]{8}\d{12}|\d{8}[0-9A-Z]{20,}$)/i;

/** Problem of an optional reference (pt-BR), or null. The server applies the same rules. */
export function referenceError(method: PaymentMethod, reference: string): string | null {
  const v = reference.replace(/\s+/g, " ").trim();
  if (!v || method === "CASH") return null;
  const compact = v.replace(/ /g, "");
  if (PIX_END_TO_END_ID.test(compact)) return method === "PIX" ? null : "Esta referência é o identificador de um Pix: use-a somente no pagamento em Pix.";
  if (method === "PIX" && LOOKS_LIKE_END_TO_END_ID.test(compact))
    return compact.length === 32
      ? "Identificador do Pix incorreto: confira a data e as letras maiúsculas e minúsculas. Copie do comprovante ou deixe em branco."
      : `Identificador do Pix incompleto ou incorreto: são 32 caracteres, começando com E (há ${compact.length}). Copie do comprovante ou deixe em branco.`;
  if (v.length > REFERENCE_MAX) return `Referência com no máximo ${REFERENCE_MAX} caracteres.`;
  if (!/^[\p{L}\p{N} ._:/#-]+$/u.test(v)) return "Referência: use apenas letras, números, espaço e . _ : / # -";
  if (/\d{13,}/.test(v.replace(/[\s.\-/]/g, ""))) return "Não informe número de cartão na referência.";
  return null;
}

/** What is sent: the EndToEndId without the spaces of a copy/paste; anything else only trimmed. */
function cleanReference(e: PaymentEntry): string {
  const compact = e.reference.replace(/\s/g, "");
  return e.method === "PIX" && PIX_END_TO_END_ID.test(compact) ? compact : e.reference.trim();
}

const MONEY = /^\d{1,10}(\.\d{1,2})?$/;

export function toCents(value: string): bigint {
  const [i, f = ""] = value.split(".");
  return BigInt(i!) * BigInt(100) + BigInt((f + "00").slice(0, 2));
}

export function fromCents(c: bigint): string {
  const neg = c < BigInt(0);
  const abs = neg ? -c : c;
  return `${neg ? "-" : ""}${abs / BigInt(100)}.${(abs % BigInt(100)).toString().padStart(2, "0")}`;
}

/** "1.234,56" / "10,5" / "R$ 7" / "10.50" → "1234.56" / "10.50" / "7.00" / "10.50"; null when invalid. */
export function parseMoneyInput(input: string): string | null {
  let v = input.trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  if (v === "") return null;
  if (v.includes(",")) v = v.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, "");
  if (!MONEY.test(v)) return null;
  const [int, frac = ""] = v.split(".");
  return `${BigInt(int!).toString()}.${(frac + "00").slice(0, 2)}`;
}

/** Same rule as the server: the first `total % n` installments carry the extra cent. */
export function splitInstallments(amount: string, n: number): string[] {
  if (!Number.isInteger(n) || n < 1 || n > MAX_INSTALLMENTS) return [];
  const c = toCents(amount);
  const count = BigInt(n);
  const base = c / count;
  const extra = c % count;
  return Array.from({ length: n }, (_, i) => fromCents(base + (BigInt(i) < extra ? BigInt(1) : BigInt(0))));
}

export function newEntry(method: PaymentMethod, amount = ""): PaymentEntry {
  return { method, amount, installments: 1, confirmed: false, reference: "" };
}

export interface CheckoutSummary {
  total: string;
  /** Sum applied to the sale (cash counts only up to what was missing). */
  paid: string;
  remaining: string;
  change: string;
  /** Cash that stays in the drawer (received − change). */
  cashNet: string;
  electronic: string;
  /** Ready to finalize: valid entries, exact net sum, electronic receipts confirmed. */
  ready: boolean;
  errors: string[];
}

/**
 * Live view of the checkout. Electronic payments are applied first and can
 * never exceed the total; cash covers the rest and any excess is change.
 */
export function summarize(totalApi: string, entries: readonly PaymentEntry[]): CheckoutSummary {
  const total = toCents(totalApi);
  const errors: string[] = [];
  const seen = new Set<PaymentMethod>();
  let electronic = BigInt(0);
  let cash: bigint | null = null;
  let unconfirmed = false;

  for (const e of entries) {
    const label = METHOD_LABEL[e.method];
    if (seen.has(e.method)) errors.push(`Use ${label} uma única vez.`);
    seen.add(e.method);
    if (!MONEY.test(e.amount) || toCents(e.amount) <= BigInt(0)) {
      errors.push(`Informe um valor válido para ${label}.`);
      continue;
    }
    const c = toCents(e.amount);
    if (e.method === "CASH") cash = c;
    else {
      electronic += c;
      if (!e.confirmed) unconfirmed = true;
      if (e.method === "CREDIT" && (!Number.isInteger(e.installments) || e.installments < 1 || e.installments > MAX_INSTALLMENTS))
        errors.push(`Parcelas do crédito: de 1 a ${MAX_INSTALLMENTS}.`);
      if (e.method === "CREDIT" && e.installments > 1 && c < BigInt(e.installments)) errors.push("Valor insuficiente para o número de parcelas.");
      const invalid = referenceError(e.method, e.reference);
      if (invalid) errors.push(invalid);
    }
  }

  if (electronic > total) errors.push("Pagamentos eletrônicos acima do total: reduza o valor (eletrônico não gera troco).");
  const missingAfterElectronic = total > electronic ? total - electronic : BigInt(0);
  if (cash !== null && missingAfterElectronic === BigInt(0)) errors.push("O dinheiro não é necessário: o restante já está pago.");
  const cashApplied = cash === null ? BigInt(0) : cash < missingAfterElectronic ? cash : missingAfterElectronic;
  const change = cash === null ? BigInt(0) : cash > missingAfterElectronic ? cash - missingAfterElectronic : BigInt(0);
  const paid = (electronic > total ? total : electronic) + cashApplied;
  const remaining = total > paid ? total - paid : BigInt(0);
  if (unconfirmed) errors.push("Confirme o recebimento eletrônico no terminal/aplicativo antes de finalizar.");
  if (total > BigInt(0) && !entries.length) errors.push("Adicione uma forma de pagamento.");
  if (total === BigInt(0) && entries.length) errors.push("Venda com total zero não recebe pagamento.");

  return {
    total: fromCents(total),
    paid: fromCents(paid),
    remaining: fromCents(remaining),
    change: fromCents(change),
    cashNet: fromCents(cashApplied),
    electronic: fromCents(electronic),
    ready: errors.length === 0 && remaining === BigInt(0),
    errors,
  };
}

/** Changing the amount/installments of an electronic entry, or the sale total, invalidates its confirmation. */
export function updateEntry(entry: PaymentEntry, patch: Partial<PaymentEntry>): PaymentEntry {
  const next = { ...entry, ...patch };
  const touched = (patch.amount !== undefined && patch.amount !== entry.amount) || (patch.installments !== undefined && patch.installments !== entry.installments);
  if (touched && !("confirmed" in patch)) next.confirmed = false;
  if (next.method !== "CREDIT") next.installments = 1;
  return next;
}

export function resetConfirmations(entries: readonly PaymentEntry[]): PaymentEntry[] {
  return entries.map((e) => ({ ...e, confirmed: false }));
}

/** Amount suggested when adding a method: what is still missing. */
export function suggestedAmount(totalApi: string, entries: readonly PaymentEntry[]): string {
  const s = summarize(totalApi, entries.filter((e) => MONEY.test(e.amount)));
  return s.remaining === "0.00" ? "" : s.remaining;
}

/** Payload for POST /pos/sales (never card data: only method, amount, installments, confirmation, reference). */
export function toApiPayments(entries: readonly PaymentEntry[]) {
  return entries.map((e) => ({
    method: e.method,
    amount: e.amount,
    ...(e.method === "CREDIT" ? { installments: e.installments } : {}),
    ...(ELECTRONIC.has(e.method) ? { confirmed: e.confirmed } : {}),
    ...(ELECTRONIC.has(e.method) && e.reference.trim() ? { reference: cleanReference(e) } : {}),
  }));
}

/** Idempotency key of ONE finalization attempt (kept until a definitive answer). */
export function newSaleKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `pdv_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The authorization countdown (2 minutes from the server). */
export function secondsLeft(expiresAt: string, now: number = Date.now()): number {
  return Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
}
