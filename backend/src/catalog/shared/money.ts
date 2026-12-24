/**
 * Money travels as decimal strings ("199.90") end to end and is stored as
 * Numeric(12, 2). It is never converted to a JS float; comparisons use integer
 * cents (bigint).
 */
export const MONEY_PATTERN = /^\d{1,10}(\.\d{1,2})?$/;

/**
 * Largest value a Numeric(12, 2) column holds, in cents (9,999,999,999.99).
 * Every money column of the contract is Numeric(12, 2): products of
 * quantity × price, sums (subtotal, payments, session totals) are checked
 * against it BEFORE writing, so an out-of-range value is a business error
 * (400/409), never a database overflow (500).
 */
export const MAX_MONEY_CENTS = 999_999_999_999n;
export const MAX_MONEY_LABEL = 'R$ 9.999.999.999,99';

export const withinMoneyRange = (cents: bigint) => cents >= 0n && cents <= MAX_MONEY_CENTS;

export function toCents(value: string): bigint {
  if (!MONEY_PATTERN.test(value)) throw new Error(`invalid money value: ${value}`);
  const [int, frac = ''] = value.split('.');
  return BigInt(int!) * 100n + BigInt((frac + '00').slice(0, 2));
}

/** Canonical 2-decimal string. */
export function normalizeMoney(value: string): string {
  const cents = toCents(value);
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}
