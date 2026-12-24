/**
 * Client-side PDV cart state: only the CHOICES (product, variant or kit
 * components, quantity). Prices, availability and totals are recomputed by
 * the server on every change. No imports: tested directly by `npm test`.
 */

export interface CartLineInput {
  productId: number;
  quantity: number;
  variantId?: number;
  components?: { kitComponentId: number; variantId: number }[];
}

export interface DiscountInput {
  type: "PERCENT" | "AMOUNT";
  value: string;
  /** Required above 20% (and for 100%, OWNER only). */
  reason?: string;
}

export const MAX_LINE_QUANTITY = 1000;

/** Same identity rule as the server: product + variant, or product + component choices (order-independent). */
export function lineKey(l: CartLineInput): string {
  const comps = [...(l.components ?? [])].sort((a, b) => a.kitComponentId - b.kitComponentId).map((c) => `${c.kitComponentId}:${c.variantId}`);
  return `p${l.productId}|v${l.variantId ?? "-"}|k${comps.join(",")}`;
}

/** Adds a line, grouping it with an identical one. */
export function addLine(items: readonly CartLineInput[], line: CartLineInput): CartLineInput[] {
  const key = lineKey(line);
  const idx = items.findIndex((i) => lineKey(i) === key);
  if (idx < 0) return [...items, { ...line }];
  return items.map((i, n) => (n === idx ? { ...i, quantity: i.quantity + line.quantity } : i));
}

/**
 * Parses a typed quantity: positive integer only (no fractions, signs or
 * separators). Returns null when invalid.
 */
export function parseQuantity(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,4}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= MAX_LINE_QUANTITY ? n : null;
}

/** Clamps a quantity to [1, max]; max 0 (nothing available) keeps 1 so the line can still be removed explicitly. */
export function clampQuantity(n: number, max: number): number {
  return Math.min(Math.max(1, Math.trunc(n)), Math.max(1, Math.min(max, MAX_LINE_QUANTITY)));
}

export function setQuantity(items: readonly CartLineInput[], key: string, quantity: number): CartLineInput[] {
  return items.map((i) => (lineKey(i) === key ? { ...i, quantity } : i));
}

export function removeLine(items: readonly CartLineInput[], key: string): CartLineInput[] {
  return items.filter((i) => lineKey(i) !== key);
}

/** Parses the discount typed by the operator ("5", "7,5", "12,50") into the API form. */
export function parseDiscountValue(text: string): string | null {
  const v = text.trim().replace(/^R\$\s*/i, "").replace(/%$/, "").trim().replace(",", ".");
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(v)) return null;
  if (Number(v) <= 0) return null;
  return v;
}

/**
 * Keyboard shortcuts act only outside text entry, except the function keys,
 * which never insert text (F2, F4, F6, F8 are not used by form controls).
 */
export type Shortcut = "search" | "hold" | "held" | "discount";
export const SHORTCUTS: Record<string, Shortcut> = { F2: "search", F4: "hold", F6: "held", F8: "discount" };

export function shortcutFor(e: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): Shortcut | null {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  return SHORTCUTS[e.key] ?? null;
}

/** Brazilian phone typed by the operator → digits (10 to 13), "" when blank, null when invalid. */
export function normalizePhoneInput(text: string): string | null {
  const digits = text.replace(/\D/g, "");
  if (digits === "") return text.trim() === "" ? "" : null;
  return /^\d{10,13}$/.test(digits) ? digits : null;
}

export function formatPhone(digits: string | null | undefined): string {
  if (!digits) return "";
  const d = digits.length > 11 && digits.startsWith("55") ? digits.slice(2) : digits;
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return digits;
}

/**
 * Recovery of a held sale in progress, as kept in this tab's sessionStorage
 * (no personal data: ids and the idempotency key only). "claiming": the
 * resume request may or may not have reached the server; "loaded": the cart
 * was loaded and only the confirmation is missing.
 */
export interface PendingRecovery {
  userId: number;
  heldSaleId: number;
  resumeKey: string;
  retake: boolean;
  phase: "claiming" | "loaded";
}

/** Only the same operator continues a pending recovery; anything else is dropped. */
export function pendingFor(value: unknown, userId: number): PendingRecovery | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Partial<PendingRecovery>;
  if (v.userId !== userId || typeof v.heldSaleId !== "number" || typeof v.resumeKey !== "string" || !/^[A-Za-z0-9_-]{16,100}$/.test(v.resumeKey)) return null;
  if (v.phase !== "claiming" && v.phase !== "loaded") return null;
  return { userId, heldSaleId: v.heldSaleId, resumeKey: v.resumeKey, retake: v.retake === true, phase: v.phase };
}

/** Errors worth retrying with the SAME request (the server may or may not have processed it). */
export function isTransient(kind: string | undefined): boolean {
  return kind === "network" || kind === "server" || kind === "rate_limited";
}
