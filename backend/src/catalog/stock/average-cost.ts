/**
 * Moving weighted average cost, in exact integer cents (bigint): no Float.
 *
 *   new = (physicalBefore × averageBefore + received × unitCost) / (physicalBefore + received)
 *
 * Precision: costs are stored as Numeric(12,2) (ProductVariant.costPrice), so
 * the result is rounded to the cent, half up (0,5 centavo → para cima). The
 * error per entry is at most half a cent; the acquisition cost of each purchase
 * is kept unrounded (as typed, 2 decimals) in StockMovement.unitCost.
 * physicalBefore includes reserved pieces (they are still owned by the store).
 * With physicalBefore = 0 the new average is the entry cost.
 */
const HUNDRED = BigInt(100);
const ZERO = BigInt(0);

const MONEY = /^\d{1,10}(\.\d{1,2})?$/;

export function moneyToCents(value: string): bigint {
  if (!MONEY.test(value)) throw new Error(`invalid money: ${value}`);
  const [int, frac = ''] = value.split('.');
  return BigInt(int!) * HUNDRED + BigInt((frac + '00').slice(0, 2));
}

export function centsToMoney(cents: bigint): string {
  if (cents < ZERO) throw new Error('negative money');
  return `${String(cents / HUNDRED)}.${String(cents % HUNDRED).padStart(2, '0')}`;
}

/** Half-up integer division for non-negative operands. */
function divHalfUp(n: bigint, d: bigint): bigint {
  return (n * BigInt(2) + d) / (BigInt(2) * d);
}

export function movingAverageCost(physicalBefore: number, averageBefore: string, received: number, unitCost: string): string {
  if (!Number.isSafeInteger(physicalBefore) || physicalBefore < 0) throw new Error('invalid physicalBefore');
  if (!Number.isSafeInteger(received) || received <= 0) throw new Error('invalid received');
  if (physicalBefore === 0) return centsToMoney(moneyToCents(unitCost));
  const before = BigInt(physicalBefore);
  const q = BigInt(received);
  const total = before * moneyToCents(averageBefore) + q * moneyToCents(unitCost);
  return centsToMoney(divHalfUp(total, before + q));
}

/** Entry value = quantity × unit cost, exact. */
export function lineValue(quantity: number, unitCost: string): string {
  return centsToMoney(BigInt(quantity) * moneyToCents(unitCost));
}
