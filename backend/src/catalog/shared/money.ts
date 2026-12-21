/**
 * Money travels as decimal strings ("199.90") end to end and is stored as
 * Numeric(12, 2). It is never converted to a JS float; comparisons use integer
 * cents (bigint).
 */
export const MONEY_PATTERN = /^\d{1,10}(\.\d{1,2})?$/;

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
