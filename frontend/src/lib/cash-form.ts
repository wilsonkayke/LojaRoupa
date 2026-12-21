/**
 * Client-side helpers for the cash forms (no imports: tested with node --test).
 * Early feedback only: the server validates and computes every amount.
 */

const API_MONEY = /^\d{1,10}(\.\d{1,2})?$/;
export const CASH_TEXT_MAX = 500;

/** "1.234,56" / "10,5" / "10.50" / "R$ 7" → "1234.56" / "10.50" / "10.50" / "7.00"; null when invalid. */
export function parseCashInput(input: string): string | null {
  let v = input.trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  if (v === "") return null;
  if (v.includes(",")) v = v.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, "");
  if (!API_MONEY.test(v)) return null;
  const [int, frac = ""] = v.split(".");
  return `${String(Number(int))}.${(frac + "00").slice(0, 2)}`;
}

export function toCents(value: string): bigint {
  const neg = value.startsWith("-");
  const [i, f = ""] = (neg ? value.slice(1) : value).split(".");
  const c = BigInt(i!) * BigInt(100) + BigInt((f + "00").slice(0, 2));
  return neg ? -c : c;
}

export function fromCents(c: bigint): string {
  const neg = c < BigInt(0);
  const abs = neg ? -c : c;
  return `${neg ? "-" : ""}${abs / BigInt(100)}.${(abs % BigInt(100)).toString().padStart(2, "0")}`;
}

/** Amount that may be zero (opening balance, counted cash). */
export function amountError(input: string, { positive = false }: { positive?: boolean } = {}): string | undefined {
  if (!input.trim()) return positive ? "Informe o valor." : "Informe o valor (pode ser 0).";
  const v = parseCashInput(input);
  if (v === null) return "Valor inválido. Use o formato 150,00.";
  if (positive && toCents(v) <= BigInt(0)) return "O valor deve ser maior que zero.";
  return undefined;
}

export function textError(input: string, label: string, required: boolean): string | undefined {
  const t = input.trim();
  if (required && !t) return `Informe ${label}.`;
  if (t.length > CASH_TEXT_MAX) return `Use no máximo ${CASH_TEXT_MAX} caracteres.`;
  return undefined;
}

/** Live preview for OWNER/MANAGER only (they already see the expected amount). */
export function differencePreview(counted: string | null, expected: string): { difference: string; kind: "exact" | "shortage" | "surplus" } | null {
  if (counted === null) return null;
  const d = toCents(counted) - toCents(expected);
  return { difference: fromCents(d), kind: d === BigInt(0) ? "exact" : d < BigInt(0) ? "shortage" : "surplus" };
}

/** Withdrawal never above the expected drawer cash (the server re-checks under lock). */
export function exceedsBalance(amount: string | null, expected: string): boolean {
  return amount !== null && toCents(amount) > toCents(expected);
}

export const DAY_FORMAT = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Bahia" });
export const DATETIME_FORMAT = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Bahia" });
export const TIME_FORMAT = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Bahia" });

/** "2026-12-21" → "21/12/2026" (business days are plain dates: no time zone shift). */
export function formatBusinessDate(d: string): string {
  const [y, m, day] = d.split("-");
  return `${day}/${m}/${y}`;
}
