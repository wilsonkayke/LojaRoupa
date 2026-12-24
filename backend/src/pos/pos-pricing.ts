/**
 * PDV money rules, in exact integer cents (bigint) — never Float.
 *
 * - Effective unit price: promotional price when valid (> 0 and < sale
 *   price), otherwise the sale price. Always read from the database.
 * - ONE discount per sale, on the effective subtotal, typed either as a
 *   percentage (up to 2 decimals) or as an amount in reais. Both forms are
 *   reduced to an amount in cents and the role limit is checked on that
 *   amount against the subtotal, so switching between % and R$ (or sending
 *   both) can never get past the limit. Percentage discounts are rounded
 *   DOWN to the cent: "5%" never yields more than 5%.
 * - The limit belongs to the AUTHENTICATED operator (session), never to the
 *   seller selected for the sale. Above it, a manager authorization in the
 *   PDV (pos-authorization.service) evaluates the same discount with the
 *   AUTHORIZER's limit: SELLER 5%, MANAGER 20%, OWNER 100%.
 * - Above 20% of the subtotal a justification is always required (whoever
 *   grants it), and only an OWNER may grant it.
 */
import type { Role } from '../auth/auth.types.js';
import { MAX_MONEY_LABEL, MONEY_PATTERN, withinMoneyRange } from '../catalog/shared/money.js';

export type DiscountType = 'PERCENT' | 'AMOUNT';

export interface DiscountInput {
  type: DiscountType;
  /** Decimal string: "5", "7.5", "12.30". */
  value: string;
  /** Justification (required above 20% of the subtotal). */
  reason?: string | null;
}

/** Largest discount (percent of the subtotal) each role may grant without authorization. */
export const DISCOUNT_LIMIT_PERCENT: Record<Role, number> = { OWNER: 100, MANAGER: 20, SELLER: 5 };
/** Above this share of the subtotal (percent) the discount needs a justification. */
export const DISCOUNT_REASON_PERCENT = 20;
export const DISCOUNT_REASON_MAX = 500;

/** Normalized justification: inner whitespace collapsed; null when blank. */
export function normalizeReason(value: string | null | undefined): string | null {
  return value ? value.replace(/\s+/g, ' ').trim() || null : null;
}

/** Smallest role whose limit covers `amount` of `subtotal` (exact, no rounding). */
export function minimumRoleFor(amountCents: bigint, subtotalCents: bigint): Role {
  for (const role of ['SELLER', 'MANAGER', 'OWNER'] as const) if (amountCents * 10_000n <= subtotalCents * limitBp(role)) return role;
  return 'OWNER';
}

/** Basis points (1% = 100) for exact comparisons. */
const limitBp = (role: Role) => BigInt(DISCOUNT_LIMIT_PERCENT[role] * 100);

export const PERCENT_PATTERN = /^\d{1,3}(\.\d{1,2})?$/;

export function moneyToCents(value: string): bigint {
  if (!MONEY_PATTERN.test(value)) throw new Error(`invalid money: ${value}`);
  const [int, frac = ''] = value.split('.');
  return BigInt(int!) * 100n + BigInt((frac + '00').slice(0, 2));
}

export function centsToMoney(cents: bigint): string {
  if (cents < 0n) throw new Error('negative money');
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}

/** "7.5" → 750 basis points. */
export function percentToBp(value: string): bigint {
  if (!PERCENT_PATTERN.test(value)) throw new Error(`invalid percent: ${value}`);
  const [int, frac = ''] = value.split('.');
  return BigInt(int!) * 100n + BigInt((frac + '00').slice(0, 2));
}

export function bpToPercent(bp: bigint): string {
  return `${bp / 100n}.${(bp % 100n).toString().padStart(2, '0')}`;
}

export function effectiveUnitCents(salePrice: string, promotionalPrice: string | null): bigint {
  const sale = moneyToCents(salePrice);
  if (promotionalPrice === null) return sale;
  const promo = moneyToCents(promotionalPrice);
  return promo > 0n && promo < sale ? promo : sale;
}

export type DiscountErrorCode =
  | 'DISCOUNT_INVALID'
  | 'DISCOUNT_EXCEEDS_SUBTOTAL'
  | 'DISCOUNT_REQUIRES_AUTHORIZATION'
  | 'DISCOUNT_REASON_REQUIRED'
  | 'DISCOUNT_WITHOUT_ITEMS';

export interface DiscountResult {
  type: DiscountType;
  value: string;
  reason: string | null;
  amountCents: bigint;
  /** Amount the discount would have, even when refused (0 when the input itself is invalid). */
  requestedCents: bigint;
  /** DISCOUNT_REQUIRES_AUTHORIZATION: smallest role able to authorize it. */
  requiredRole: Role | null;
  /** Effective share of the subtotal, in basis points, rounded up (conservative for the limit display). */
  percentBp: bigint;
  error: { code: DiscountErrorCode; message: string } | null;
}

export const ROLE_TEXT: Record<Role, string> = { OWNER: 'proprietário', MANAGER: 'gerente', SELLER: 'vendedor' };

/**
 * Applies the discount rules with the limit of `role` (the operator's, or the
 * authorizer's once an authorization was verified). With an error,
 * amountCents is 0 (nothing is discounted).
 */
export function evaluateDiscount(subtotalCents: bigint, input: DiscountInput, role: Role): DiscountResult {
  const reason = normalizeReason(input.reason);
  let requestedCents = 0n;
  let requiredRole: Role | null = null;
  const fail = (code: DiscountErrorCode, message: string): DiscountResult => ({
    type: input.type,
    value: input.value,
    reason,
    amountCents: 0n,
    requestedCents,
    requiredRole,
    percentBp: 0n,
    error: { code, message },
  });
  if (reason && reason.length > DISCOUNT_REASON_MAX) return fail('DISCOUNT_INVALID', `A justificativa do desconto deve ter no máximo ${DISCOUNT_REASON_MAX} caracteres.`);

  let amount: bigint;
  if (input.type === 'PERCENT') {
    if (!PERCENT_PATTERN.test(input.value)) return fail('DISCOUNT_INVALID', 'Informe um percentual com até 2 casas decimais.');
    const bp = percentToBp(input.value);
    if (bp <= 0n) return fail('DISCOUNT_INVALID', 'O desconto deve ser maior que zero.');
    if (bp > 10_000n) return fail('DISCOUNT_EXCEEDS_SUBTOTAL', 'O desconto não pode ser maior que 100%.');
    amount = (subtotalCents * bp) / 10_000n; // floor
  } else {
    if (!MONEY_PATTERN.test(input.value)) return fail('DISCOUNT_INVALID', 'Informe um valor em reais com até 2 casas decimais.');
    amount = moneyToCents(input.value);
    if (amount <= 0n) return fail('DISCOUNT_INVALID', 'O desconto deve ser maior que zero.');
  }

  if (subtotalCents <= 0n) return fail('DISCOUNT_WITHOUT_ITEMS', 'Adicione itens antes de aplicar desconto.');
  if (amount > subtotalCents) return fail('DISCOUNT_EXCEEDS_SUBTOTAL', 'O desconto não pode ser maior que o subtotal da venda.');
  if (amount === 0n) return fail('DISCOUNT_INVALID', 'O desconto resulta em menos de um centavo.');
  requestedCents = amount;
  // amount / subtotal <= limit  ⇔  amount × 10000 <= subtotal × limitBp (exact, no rounding).
  if (amount * 10_000n > subtotalCents * limitBp(role)) {
    requiredRole = minimumRoleFor(amount, subtotalCents);
    return fail(
      'DISCOUNT_REQUIRES_AUTHORIZATION',
      requiredRole === 'OWNER'
        ? `Descontos acima de ${DISCOUNT_LIMIT_PERCENT.MANAGER}% exigem autorização do proprietário.`
        : `Descontos acima de ${DISCOUNT_LIMIT_PERCENT[role]}% exigem autorização de um gerente ou do proprietário.`,
    );
  }

  // amount / subtotal > 20%  ⇔  amount × 5 > subtotal (exact).
  if (amount * 5n > subtotalCents && !reason) {
    return fail('DISCOUNT_REASON_REQUIRED', `Descontos acima de ${DISCOUNT_REASON_PERCENT}% exigem justificativa.`);
  }

  const percentBp = (amount * 10_000n + subtotalCents - 1n) / subtotalCents; // ceil
  return { type: input.type, value: input.value, reason, amountCents: amount, requestedCents, requiredRole: null, percentBp, error: null };
}

/** Sums SKU needs (variantId → quantity) across cart lines; kits contribute their components. */
/**
 * Money limits of a cart (Numeric(12, 2), quantity × price already in cents):
 * one message per line — the line total itself out of range, or the running
 * cart total out of range from that line on — or null when it fits.
 */
export function moneyLimitIssues(lineTotalsCents: readonly bigint[]): (string | null)[] {
  let running = 0n;
  return lineTotalsCents.map((t) => {
    running += t;
    if (!withinMoneyRange(t)) return `O valor deste item ultrapassa o limite de ${MAX_MONEY_LABEL} por venda. Reduza a quantidade.`;
    if (!withinMoneyRange(running)) return `O total da venda ultrapassa o limite de ${MAX_MONEY_LABEL}. Divida a venda ou reduza as quantidades.`;
    return null;
  });
}

export function aggregateNeeds(parts: readonly { variantId: number; quantity: number }[]): Map<number, number> {
  const needs = new Map<number, number>();
  for (const p of parts) needs.set(p.variantId, (needs.get(p.variantId) ?? 0) + p.quantity);
  return needs;
}

/** Brazilian phone, digits only (DDD + number, optional 55): 10 to 13 digits. null when blank; undefined when invalid. */
export function normalizePhone(value: string | null | undefined): string | null | undefined {
  if (value === null || value === undefined) return null;
  const digits = value.replace(/\D/g, '');
  if (digits === '') return value.trim() === '' ? null : undefined;
  return /^[0-9]{10,13}$/.test(digits) ? digits : undefined;
}

/**
 * Masked phone for lists and summaries: DDD and the last 4 digits only.
 * "75999994321" → "(75) *****-4321"; "7533334321" → "(75) ****-4321".
 */
export function maskPhone(digits: string | null | undefined): string | null {
  if (!digits) return null;
  const d = digits.length > 11 && digits.startsWith('55') ? digits.slice(2) : digits;
  if (d.length === 11) return `(${d.slice(0, 2)}) *****-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ****-${d.slice(6)}`;
  return `****${d.slice(-4)}`;
}
