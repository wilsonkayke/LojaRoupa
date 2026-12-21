/**
 * Price, cost and margin math for the product form. Money is kept in integer
 * cents (bigint) and converted from/to the API decimal strings ("129.90"), so
 * sums never suffer from floating point. Percentages are display-only numbers.
 * No imports: tested directly by `npm test` (node --test).
 */

const ZERO = BigInt(0);
const HUNDRED = BigInt(100);

/** API money string ("129.90") → cents. null for null/invalid input. */
export function toCents(value: string | null | undefined): bigint | null {
  if (!value || !/^-?\d{1,12}(\.\d{1,2})?$/.test(value)) return null;
  const negative = value.startsWith("-");
  const [int, frac = ""] = value.replace("-", "").split(".");
  const cents = BigInt(int!) * HUNDRED + BigInt((frac + "00").slice(0, 2));
  return negative ? -cents : cents;
}

/** Cents → API money string ("-12.50"), usable with formatBRL. */
export function fromCents(cents: bigint): string {
  const negative = cents < ZERO;
  const abs = negative ? -cents : cents;
  const frac = String(abs % HUNDRED).padStart(2, "0");
  return `${negative ? "-" : ""}${String(abs / HUNDRED)}.${frac}`;
}

/** The price actually charged: the promotional one when it is valid (> 0 and < sale). */
export function effectivePriceCents(sale: string | null, promotional: string | null): bigint | null {
  const s = toCents(sale);
  if (s === null) return null;
  const p = toCents(promotional);
  return p !== null && p > ZERO && p < s ? p : s;
}

export type MarginStatus = "profit" | "break_even" | "loss";

export interface Margin {
  /** Gross profit per unit = effective price − cost. */
  profitCents: bigint;
  /** Gross margin % = profit / price × 100, two decimals; null when the price is zero. */
  marginPct: number | null;
  status: MarginStatus;
}

export function margin(priceCents: bigint, costCents: bigint): Margin {
  const profitCents = priceCents - costCents;
  // Basis points with half-up rounding in integers, then to a 2-decimal number.
  let marginPct: number | null = null;
  if (priceCents > ZERO) {
    const scaled = profitCents * BigInt(20000);
    const bp = (scaled >= ZERO ? scaled + priceCents : scaled - priceCents) / (BigInt(2) * priceCents);
    marginPct = Number(bp) / 100;
  }
  return { profitCents, marginPct, status: profitCents > ZERO ? "profit" : profitCents === ZERO ? "break_even" : "loss" };
}

export interface MarginRange {
  min: Margin;
  max: Margin;
  /** True when every cost is the same (a single indicator is enough). */
  uniform: boolean;
  lossCount: number;
  breakEvenCount: number;
}

/** Margins of several variant costs at one price; null when there is no valid cost. */
export function marginRange(priceCents: bigint, costs: (bigint | null)[]): MarginRange | null {
  const valid = costs.filter((c): c is bigint => c !== null);
  if (!valid.length) return null;
  let lo = valid[0]!;
  let hi = valid[0]!;
  for (const c of valid) {
    if (c < lo) lo = c;
    if (c > hi) hi = c;
  }
  // Highest cost → lowest margin.
  return {
    min: margin(priceCents, hi),
    max: margin(priceCents, lo),
    uniform: lo === hi,
    lossCount: valid.filter((c) => c > priceCents).length,
    breakEvenCount: valid.filter((c) => c === priceCents).length,
  };
}

export interface StockLine {
  quantity: number;
  costCents: bigint | null;
}

export interface StockTotals {
  pieces: number;
  /** Σ quantity × individual cost (lines without a valid cost are left out and counted). */
  costCents: bigint;
  /** Σ quantity × effective price. */
  revenueCents: bigint | null;
  /** revenue − cost; null while any line with pieces has no valid cost. */
  profitCents: bigint | null;
  linesWithoutCost: number;
}

export function stockTotals(lines: StockLine[], priceCents: bigint | null): StockTotals {
  let pieces = 0;
  let cost = ZERO;
  let linesWithoutCost = 0;
  for (const l of lines) {
    const q = Math.max(0, Math.trunc(l.quantity));
    pieces += q;
    if (l.costCents === null) {
      if (q > 0) linesWithoutCost++;
      continue;
    }
    cost += BigInt(q) * l.costCents;
  }
  const revenueCents = priceCents === null ? null : BigInt(pieces) * priceCents;
  const profitCents = revenueCents === null || linesWithoutCost > 0 ? null : revenueCents - cost;
  return { pieces, costCents: cost, revenueCents, profitCents, linesWithoutCost };
}

/** "45,25%" (pt-BR). */
export function formatPct(value: number | null): string {
  if (value === null) return "—";
  return `${value.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 2 })}%`;
}
