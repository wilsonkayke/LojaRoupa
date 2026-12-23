/**
 * Display-only previews for the stock forms (estimates). The server computes
 * and stores the real balances and costs; nothing here is sent back as truth.
 * Same rule as the API: moving weighted average, cents, half up.
 */
import { fromCents, toCents } from "./pricing";

export function previewAverageCost(physicalBefore: number, averageBefore: string, received: number, unitCost: string): string | null {
  const avg = toCents(averageBefore);
  const unit = toCents(unitCost);
  if (avg === null || unit === null || !Number.isSafeInteger(received) || received <= 0 || physicalBefore < 0) return null;
  if (physicalBefore === 0) return fromCents(unit);
  const before = BigInt(physicalBefore);
  const q = BigInt(received);
  const total = before * avg + q * unit;
  const d = before + q;
  return fromCents((total * BigInt(2) + d) / (BigInt(2) * d));
}

export function lineTotal(quantity: number, unitCost: string): string | null {
  const unit = toCents(unitCost);
  if (unit === null || !Number.isSafeInteger(quantity) || quantity < 0) return null;
  return fromCents(BigInt(quantity) * unit);
}

/** Client key for one form submission (idempotency on the server). */
export function newOperationKey(): string {
  const c: Crypto = globalThis.crypto;
  // randomUUID needs a secure context (https or localhost); getRandomValues works everywhere.
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export type StockLevel = "out" | "low" | "normal";

/** Esgotado: disponível ≤ 0; baixo: 0 < disponível ≤ mínimo; normal: acima do mínimo. */
export function stockLevel(available: number, minimum: number): StockLevel {
  if (available <= 0) return "out";
  return available <= minimum ? "low" : "normal";
}

/**
 * Remaining time of a reservation for display only (the server decides
 * validity). serverOffsetMs = server clock − browser clock at fetch time, so
 * a wrong browser clock does not distort the countdown.
 */
export function remainingMs(expiresAt: string, serverOffsetMs: number, nowMs: number): number {
  return Math.max(0, new Date(expiresAt).getTime() - (nowMs + serverOffsetMs));
}

/** "29:59", "4:05", "0:00"; hours as "1:02:03". */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const min = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(min).padStart(2, "0")}:${s}` : `${min}:${s}`;
}
