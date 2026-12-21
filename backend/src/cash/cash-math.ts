import { MONEY_PATTERN, toCents } from '../catalog/shared/money.js';

/**
 * Cash-drawer arithmetic, in integer cents (bigint) end to end: never floats.
 *
 * expected = opening + Σ(direction(type) × amount) over the session movements.
 * The opening amount is a column of the session, never a movement, so it is
 * counted exactly once. Today the movement types are SUPPLY (+) and
 * WITHDRAWAL (−); cash receipts, change given back, cancellations and refunds
 * of the future payment flow enter as new types with their own direction —
 * Pix and cards are not drawer cash and never get a type here.
 */
export const CASH_DIRECTION = { SUPPLY: 1n, WITHDRAWAL: -1n } as const;
export type CashMovementType = keyof typeof CASH_DIRECTION;

export type ClosingResult = 'EXACT' | 'SHORTAGE' | 'SURPLUS';

export { toCents };

/** Signed canonical decimal string ("-10.50"). */
export function centsToMoney(cents: bigint): string {
  const sign = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** Positive or zero money input ("0", "10", "10.5", "10.50"); null when invalid. */
export function parseMoney(value: string): bigint | null {
  return MONEY_PATTERN.test(value) ? toCents(value) : null;
}

export function expectedCents(openingCents: bigint, totals: Partial<Record<CashMovementType, bigint>>): bigint {
  let total = openingCents;
  for (const type of Object.keys(CASH_DIRECTION) as CashMovementType[]) total += CASH_DIRECTION[type] * (totals[type] ?? 0n);
  return total;
}

export function closingResult(differenceCents: bigint): ClosingResult {
  return differenceCents === 0n ? 'EXACT' : differenceCents < 0n ? 'SHORTAGE' : 'SURPLUS';
}

export interface ClosingSummary {
  suppliesTotal: string;
  withdrawalsTotal: string;
  expectedAmount: string;
  countedAmount: string;
  /** counted − expected: negative = shortage, positive = surplus. */
  difference: string;
  result: ClosingResult;
}

export function closingSummary(opening: string, supplies: string, withdrawals: string, counted: string): ClosingSummary {
  const exp = expectedCents(toCents(opening), { SUPPLY: toCents(supplies), WITHDRAWAL: toCents(withdrawals) });
  const diff = toCents(counted) - exp;
  return {
    suppliesTotal: centsToMoney(toCents(supplies)),
    withdrawalsTotal: centsToMoney(toCents(withdrawals)),
    expectedAmount: centsToMoney(exp),
    countedAmount: centsToMoney(toCents(counted)),
    difference: centsToMoney(diff),
    result: closingResult(diff),
  };
}

/** A withdrawal can never take more than the drawer is expected to hold. */
export function canWithdraw(expected: bigint, amount: bigint): boolean {
  return amount > 0n && amount <= expected;
}
