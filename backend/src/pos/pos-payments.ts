/**
 * PDV payment rules, in exact integer cents (bigint) — never Number/parseFloat.
 *
 * Methods: CASH, PIX, DEBIT, CREDIT; at most ONE entry per method per sale
 * (a mixed payment combines different methods).
 *  - Electronic (PIX, DEBIT, CREDIT): amount > 0, explicitly confirmed by the
 *    operator (manual registration — no gateway/TEF here), never change, and
 *    together never above the sale total.
 *  - CASH: `amount` is what the customer HANDED OVER. The cash applied to the
 *    sale is what the electronic payments leave open; the excess is change.
 *    Recorded: received, applied (net) and change; only the net enters the drawer.
 *  - CREDIT: 1 to 12 whole installments, no interest; cents distributed
 *    deterministically (the first installments get the extra cent), never a
 *    zero installment, and the installments always add up to the amount.
 *  - Total 0 (100% discount): no payment at all (never an artificial R$ 0,00).
 */
import { MONEY_PATTERN } from '../catalog/shared/money.js';

export type PaymentMethod = 'CASH' | 'PIX' | 'DEBIT' | 'CREDIT';
export const PAYMENT_METHODS: readonly PaymentMethod[] = ['CASH', 'PIX', 'DEBIT', 'CREDIT'];
export const ELECTRONIC: ReadonlySet<PaymentMethod> = new Set(['PIX', 'DEBIT', 'CREDIT']);
export const MAX_INSTALLMENTS = 12;
export const REFERENCE_MAX = 60;

export const METHOD_TEXT: Record<PaymentMethod, string> = { CASH: 'Dinheiro', PIX: 'Pix', DEBIT: 'Cartão de débito', CREDIT: 'Cartão de crédito' };

export interface PaymentInput {
  method: PaymentMethod;
  /** CASH: amount received from the customer. Others: amount charged. Decimal string. */
  amount: string;
  /** CREDIT only (1..12). */
  installments?: number;
  /** Electronic only: the operator confirmed it in the bank account / card machine. */
  confirmed?: boolean;
  /** Electronic only, optional: transaction id / NSU. Never a card number. */
  reference?: string | null;
}

export interface PaymentLine {
  method: PaymentMethod;
  /** Applied to the sale (CASH: net, without change). */
  amountCents: bigint;
  /** CASH: handed over by the customer. */
  receivedCents: bigint | null;
  changeCents: bigint;
  installments: number;
  /** CREDIT: value of each installment (sums to amountCents). */
  installmentCents: bigint[];
  reference: string | null;
}

export type PaymentErrorCode =
  | 'PAYMENT_INVALID'
  | 'PAYMENT_DUPLICATE_METHOD'
  | 'PAYMENT_NOT_CONFIRMED'
  | 'PAYMENT_REQUIRED'
  | 'PAYMENT_NOT_ALLOWED'
  | 'ELECTRONIC_EXCEEDS_TOTAL'
  | 'CASH_NOT_NEEDED'
  | 'INSUFFICIENT_PAYMENT'
  | 'INVALID_INSTALLMENTS'
  | 'INSTALLMENT_TOO_SMALL'
  | 'INVALID_REFERENCE';

export class PaymentRuleError extends Error {
  constructor(
    readonly code: PaymentErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface PaymentPlan {
  lines: PaymentLine[];
  totalCents: bigint;
  electronicCents: bigint;
  /** Net cash applied to the sale: what enters the drawer. */
  cashNetCents: bigint;
  changeCents: bigint;
  /** Applied total (= totalCents when valid). */
  paidCents: bigint;
}

const fail = (code: PaymentErrorCode, message: string): never => {
  throw new PaymentRuleError(code, message);
};

export function cents(value: string): bigint {
  if (typeof value !== 'string' || !MONEY_PATTERN.test(value)) fail('PAYMENT_INVALID', 'Valor de pagamento inválido: use até 2 casas decimais, por exemplo 79.90.');
  const [int, frac = ''] = value.split('.');
  return BigInt(int!) * 100n + BigInt((frac + '00').slice(0, 2));
}

export function money(c: bigint): string {
  const neg = c < 0n;
  const abs = neg ? -c : c;
  return `${neg ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** Splits `amount` into `n` installments: equal parts, the first `amount % n` get one more cent. */
export function splitInstallments(amountCents: bigint, n: number): bigint[] {
  if (!Number.isInteger(n) || n < 1 || n > MAX_INSTALLMENTS) fail('INVALID_INSTALLMENTS', `O crédito aceita de 1 a ${MAX_INSTALLMENTS} parcelas inteiras.`);
  const count = BigInt(n);
  if (amountCents < count) fail('INSTALLMENT_TOO_SMALL', 'Nenhuma parcela pode ficar com valor zero: reduza o número de parcelas.');
  const base = amountCents / count;
  const extra = Number(amountCents % count);
  return Array.from({ length: n }, (_, i) => base + (i < extra ? 1n : 0n));
}

/** Transaction reference: short, printable, never a card number (13+ digits). null when blank. */
export function normalizeReference(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const v = String(value).replace(/\s+/g, ' ').trim();
  if (!v) return null;
  if (v.length > REFERENCE_MAX || !/^[\p{L}\p{N} ._:/#-]+$/u.test(v)) {
    fail('INVALID_REFERENCE', `Referência da transação inválida: até ${REFERENCE_MAX} caracteres (letras, números, espaço, . _ : / # -).`);
  }
  if (/\d{13,}/.test(v.replace(/[\s.\-/]/g, ''))) fail('INVALID_REFERENCE', 'Não informe número de cartão na referência: use apenas o código da transação (NSU/autorização).');
  return v;
}

/**
 * Validates the payments of a sale of `totalCents` and returns what is
 * recorded. Throws PaymentRuleError with a pt-BR message on any rule break.
 */
export function planPayments(totalCents: bigint, inputs: readonly PaymentInput[]): PaymentPlan {
  if (totalCents < 0n) fail('PAYMENT_INVALID', 'Total da venda inválido.');
  if (totalCents === 0n) {
    if (inputs.length) fail('PAYMENT_NOT_ALLOWED', 'Venda com total zero (desconto integral) não recebe pagamento.');
    return { lines: [], totalCents, electronicCents: 0n, cashNetCents: 0n, changeCents: 0n, paidCents: 0n };
  }
  if (!inputs.length) fail('PAYMENT_REQUIRED', 'Informe a forma de pagamento.');

  const seen = new Set<PaymentMethod>();
  for (const p of inputs) {
    if (!PAYMENT_METHODS.includes(p.method)) fail('PAYMENT_INVALID', 'Forma de pagamento inválida.');
    if (seen.has(p.method)) fail('PAYMENT_DUPLICATE_METHOD', `${METHOD_TEXT[p.method]}: informe um único lançamento por forma de pagamento.`);
    seen.add(p.method);
  }

  const electronic: PaymentLine[] = [];
  let electronicCents = 0n;
  for (const p of inputs.filter((x) => ELECTRONIC.has(x.method))) {
    const amount = cents(p.amount);
    if (amount <= 0n) fail('PAYMENT_INVALID', `${METHOD_TEXT[p.method]}: o valor deve ser maior que zero.`);
    if (p.confirmed !== true) {
      fail('PAYMENT_NOT_CONFIRMED', p.method === 'PIX' ? 'Confirme o recebimento do Pix na conta da loja antes de concluir.' : `${METHOD_TEXT[p.method]}: confirme a aprovação na maquininha antes de concluir.`);
    }
    if (p.method !== 'CREDIT' && p.installments !== undefined && p.installments !== 1) {
      fail('INVALID_INSTALLMENTS', `${METHOD_TEXT[p.method]} não permite parcelamento.`);
    }
    const n = p.method === 'CREDIT' ? (p.installments ?? 1) : 1;
    const installmentCents = p.method === 'CREDIT' ? splitInstallments(amount, n) : [amount];
    electronicCents += amount;
    electronic.push({ method: p.method, amountCents: amount, receivedCents: null, changeCents: 0n, installments: n, installmentCents, reference: normalizeReference(p.reference) });
  }
  if (electronicCents > totalCents) {
    fail('ELECTRONIC_EXCEEDS_TOTAL', `Pix e cartões somam R$ ${money(electronicCents)}, acima do total da venda (R$ ${money(totalCents)}). Pagamentos eletrônicos não geram troco.`);
  }

  const remaining = totalCents - electronicCents;
  const cashInput = inputs.find((x) => x.method === 'CASH');
  const lines: PaymentLine[] = [];
  let cashNetCents = 0n;
  let changeCents = 0n;
  if (cashInput) {
    if (cashInput.installments !== undefined && cashInput.installments !== 1) fail('INVALID_INSTALLMENTS', 'Dinheiro não permite parcelamento.');
    if (cashInput.reference) fail('INVALID_REFERENCE', 'Pagamento em dinheiro não tem referência de transação.');
    const received = cents(cashInput.amount);
    if (received <= 0n) fail('PAYMENT_INVALID', 'Dinheiro: o valor recebido deve ser maior que zero.');
    if (remaining === 0n) fail('CASH_NOT_NEEDED', 'Pix e cartões já cobrem o total: remova o dinheiro (ele viraria apenas troco).');
    if (received < remaining) fail('INSUFFICIENT_PAYMENT', `Dinheiro insuficiente: faltam R$ ${money(remaining - received)} para concluir.`);
    cashNetCents = remaining;
    changeCents = received - remaining;
    lines.push({ method: 'CASH', amountCents: remaining, receivedCents: received, changeCents, installments: 1, installmentCents: [remaining], reference: null });
  } else if (remaining > 0n) {
    fail('INSUFFICIENT_PAYMENT', `Pagamento incompleto: faltam R$ ${money(remaining)}.`);
  }
  lines.push(...electronic);
  lines.sort((a, b) => PAYMENT_METHODS.indexOf(a.method) - PAYMENT_METHODS.indexOf(b.method));
  return { lines, totalCents, electronicCents, cashNetCents, changeCents, paidCents: electronicCents + cashNetCents };
}
