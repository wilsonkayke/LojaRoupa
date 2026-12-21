/**
 * Money is handled as decimal strings ("1299.90"), exactly as the API sends
 * and stores it. Numbers are used only to format for display, never to compute
 * values that are sent back.
 */
const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export function formatBRL(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  return BRL.format(Number(value));
}

const API_MONEY = /^\d{1,10}(\.\d{1,2})?$/;

/**
 * Parses what the user typed ("1.299,90", "129,9", "129.90") into the API form
 * ("1299.90"). Returns null when the input is not a valid amount.
 */
export function parseMoneyInput(input: string): string | null {
  let v = input.trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  if (v === "") return null;
  if (v.includes(",")) v = v.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, "");
  if (!API_MONEY.test(v)) return null;
  const [int, frac = ""] = v.split(".");
  return `${String(Number(int))}.${(frac + "00").slice(0, 2)}`;
}

/** API value ("1299.90") → input text ("1299,90"). */
export function moneyToInput(value: string | null | undefined): string {
  return value ? value.replace(".", ",") : "";
}

/** Compares two API money strings exactly (integer cents). */
export function compareMoney(a: string, b: string): number {
  const cents = (v: string) => {
    const [i, f = ""] = v.split(".");
    return BigInt(i!) * BigInt(100) + BigInt((f + "00").slice(0, 2));
  };
  const d = cents(a) - cents(b);
  return d === BigInt(0) ? 0 : d < BigInt(0) ? -1 : 1;
}
