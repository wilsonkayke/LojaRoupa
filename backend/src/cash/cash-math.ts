import { MAX_MONEY_LABEL, MONEY_PATTERN, toCents, withinMoneyRange } from '../catalog/shared/money.js';

/**
 * Cash-drawer arithmetic, in integer cents (bigint) end to end: never floats.
 *
 * expected = opening + Σ(direction(type) × amount) over the session movements.
 * The opening amount is a column of the session, never a movement, so it is
 * counted exactly once. Movement types: SUPPLY (+), WITHDRAWAL (−) and SALE
 * (+: the NET cash of a PDV sale — received minus change, so change is never
 * counted). Cancellations and refunds enter later as new types with their own
 * direction. Pix and cards are not drawer cash and never get a type here.
 *
 *   expected = opening + supplies + cash sales (net) − withdrawals
 */
export const CASH_DIRECTION = { SUPPLY: 1n, SALE: 1n, WITHDRAWAL: -1n } as const;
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

export function closingSummary(opening: string, supplies: string, withdrawals: string, counted: string, cashSales = '0.00'): ClosingSummary {
  const exp = expectedCents(toCents(opening), { SUPPLY: toCents(supplies), WITHDRAWAL: toCents(withdrawals), SALE: toCents(cashSales) });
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

/**
 * Every session total is a Numeric(12, 2) column (suppliesTotal,
 * withdrawalsTotal, cashSalesTotal, expectedAmount): a new movement is refused
 * (business error) when, with it, any of them would leave the range — instead
 * of a database overflow at the closing. null when it fits.
 */
export function cashLimitError(openingCents: bigint, totals: Record<CashMovementType, bigint>, add: { type: CashMovementType; cents: bigint }): string | null {
  const next = { ...totals, [add.type]: totals[add.type] + add.cents };
  const expected = expectedCents(openingCents, next);
  if (!withinMoneyRange(next.SUPPLY) || !withinMoneyRange(next.WITHDRAWAL) || !withinMoneyRange(next.SALE) || !withinMoneyRange(expected)) {
    return `Este lançamento faria um total do caixa ultrapassar o limite de ${MAX_MONEY_LABEL}. Faça uma sangria ou feche o caixa antes de continuar.`;
  }
  return null;
}

/** A withdrawal can never take more than the drawer is expected to hold. */
export function canWithdraw(expected: bigint, amount: bigint): boolean {
  return amount > 0n && amount <= expected;
}
