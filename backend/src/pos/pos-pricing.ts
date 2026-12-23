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
 *   seller selected for the sale.
 */
import type { Role } from '../auth/auth.types.js';
import { MONEY_PATTERN } from '../catalog/shared/money.js';

export type DiscountType = 'PERCENT' | 'AMOUNT';

export interface DiscountInput {
  type: DiscountType;
  /** Decimal string: "5", "7.5", "12.30". */
  value: string;
}

/** Largest discount (percent of the subtotal) each role may grant without authorization. */
export const DISCOUNT_LIMIT_PERCENT: Record<Role, number> = { OWNER: 100, MANAGER: 100, SELLER: 5 };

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
  | 'DISCOUNT_WITHOUT_ITEMS';

export interface DiscountResult {
  type: DiscountType;
  value: string;
  amountCents: bigint;
  /** Effective share of the subtotal, in basis points, rounded up (conservative for the limit display). */
  percentBp: bigint;
  error: { code: DiscountErrorCode; message: string } | null;
}

/** Applies the discount rules. With an error, amountCents is 0 (nothing is discounted). */
export function evaluateDiscount(subtotalCents: bigint, input: DiscountInput, role: Role): DiscountResult {
  const fail = (code: DiscountErrorCode, message: string): DiscountResult => ({
    type: input.type,
    value: input.value,
    amountCents: 0n,
    percentBp: 0n,
    error: { code, message },
  });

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
  // amount / subtotal <= limit  ⇔  amount × 10000 <= subtotal × limitBp (exact, no rounding).
  if (amount * 10_000n > subtotalCents * limitBp(role)) {
    return fail(
      'DISCOUNT_REQUIRES_AUTHORIZATION',
      `Descontos acima de ${DISCOUNT_LIMIT_PERCENT[role]}% exigem autorização gerencial. A autorização no PDV será disponibilizada em uma próxima etapa.`,
    );
  }
  if (amount === 0n) return fail('DISCOUNT_INVALID', 'O desconto resulta em menos de um centavo.');

  const percentBp = (amount * 10_000n + subtotalCents - 1n) / subtotalCents; // ceil
  return { type: input.type, value: input.value, amountCents: amount, percentBp, error: null };
}

/** Sums SKU needs (variantId → quantity) across cart lines; kits contribute their components. */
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
