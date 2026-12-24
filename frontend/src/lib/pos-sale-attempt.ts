/**
 * Recovery of a PDV finalization whose answer was lost (page refresh while
 * finalizing, dropped connection). Pure helpers (no React, no fetch).
 *
 * BEFORE the finalization request leaves, the PDV writes a small record to
 * this tab's sessionStorage, one per operator:
 *   pdv:sale-attempt:<operatorId> = { v, key, operatorId, cashSessionId, total, electronic, startedAt }
 * Only non-sensitive identifiers: the attempt's idempotency key, the cash
 * session, the confirmed total and which electronic methods (and amounts) the
 * operator had marked as received. NEVER customer data, the cart, card data,
 * transaction references, passwords or authorization tokens.
 *
 * The record is a hint, not a fact: after a refresh the PDV only asks the
 * server (authenticated) what happened to that key — GET /pos/sale-attempts/:key
 * → IN_PROGRESS | COMPLETED | NOT_FOUND — and never resends, charges or
 * finalizes anything on its own. The record is removed only after a definitive
 * answer: the sale confirmed by the server, a definitive refusal, or the
 * operator acknowledging a NOT_FOUND (after checking external receipts).
 *
 * NOT_FOUND is NOT an absolute guarantee: the original request may still be
 * in transit (or queued) and finish later. So the pending state can only be
 * closed after `closeGate` allows it (two NOT_FOUND answers some seconds
 * apart, and the attempt old enough), and the wording never says "certainly".
 * sessionStorage belongs to the tab: closing the tab (or the browser) loses the
 * record and with it this recovery; the sale, if recorded, stays in the
 * server's sales list (Vendas).
 *
 * An expired session (401) is NOT a definitive answer: it is refused before the
 * sales service looks at the key, and an earlier send of the same attempt may
 * have been recorded. The record stays, and the same operator verifies it after
 * signing in again (see `isDefinitiveRefusal`).
 */
import type { ApiErrorKind } from "./api";
import type { FinalizeBody, FinalizeResult } from "./pos";

export const ATTEMPT_PREFIX = "pdv:sale-attempt:";
const KEY_PATTERN = /^[A-Za-z0-9_-]{16,100}$/;
const MONEY = /^\d{1,10}\.\d{2}$/;
const ELECTRONIC = new Set(["PIX", "DEBIT", "CREDIT"]);

export interface StoredAttempt {
  v: 1;
  key: string;
  operatorId: number;
  cashSessionId: number;
  /** Total the operator confirmed (display only). */
  total: string;
  /** Electronic payments the operator marked as received: must be checked if the sale is not found. */
  electronic: { method: "PIX" | "DEBIT" | "CREDIT"; amount: string }[];
  startedAt: string;
}

/**
 * Whether a failed finalization proves that the attempt was not recorded, so
 * its key can be dropped. Only the sales service can tell: it looks for the key
 * before anything else, and its refusals carry a `code`. Everything that stops
 * the request on the way (no answer, 5xx, expired session, rate limit, an
 * access guard) says nothing about an EARLIER send of the same attempt.
 * `resend`: the attempt was already sent once without an answer.
 */
export function isDefinitiveRefusal(error: { kind: ApiErrorKind; code?: string }, resend: boolean): boolean {
  if (error.kind === "network" || error.kind === "server" || error.kind === "unauthorized" || error.kind === "rate_limited") return false;
  // Input validation (no code) runs before the service: definitive only for a first send.
  return !!error.code || (error.kind === "validation" && !resend);
}

export type AttemptLookup =
  | { status: "IN_PROGRESS"; message: string }
  | { status: "NOT_FOUND"; message: string }
  | ({ status: "COMPLETED" } & Omit<FinalizeResult, "replayed">);

export const attemptStorageKey = (operatorId: number) => `${ATTEMPT_PREFIX}${operatorId}`;

/** The record written before sending `body` (only the fields listed above). */
export function storedAttemptFor(body: FinalizeBody, operatorId: number, now: Date = new Date()): StoredAttempt {
  return {
    v: 1,
    key: body.idempotencyKey,
    operatorId,
    cashSessionId: body.cashSessionId,
    total: body.expectedTotal,
    electronic: body.payments
      .filter((p) => ELECTRONIC.has(p.method) && p.confirmed === true)
      .map((p) => ({ method: p.method as StoredAttempt["electronic"][number]["method"], amount: p.amount })),
    startedAt: now.toISOString(),
  };
}

/**
 * Strict parse of a stored record for this operator; null for anything else
 * (malformed, tampered, another operator's). Unknown fields are dropped.
 */
export function parseStoredAttempt(raw: string | null, operatorId: number): StoredAttempt | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (r.v !== 1 || r.operatorId !== operatorId) return null;
  if (typeof r.key !== "string" || !KEY_PATTERN.test(r.key)) return null;
  if (!Number.isSafeInteger(r.cashSessionId) || (r.cashSessionId as number) <= 0) return null;
  if (typeof r.total !== "string" || !MONEY.test(r.total)) return null;
  if (typeof r.startedAt !== "string" || Number.isNaN(Date.parse(r.startedAt))) return null;
  if (!Array.isArray(r.electronic) || r.electronic.length > 3) return null;
  const electronic: StoredAttempt["electronic"] = [];
  for (const e of r.electronic as unknown[]) {
    const x = e as Record<string, unknown> | null;
    if (!x || typeof x.method !== "string" || !ELECTRONIC.has(x.method) || typeof x.amount !== "string" || !MONEY.test(x.amount)) return null;
    electronic.push({ method: x.method as StoredAttempt["electronic"][number]["method"], amount: x.amount });
  }
  return { v: 1, key: r.key, operatorId, cashSessionId: r.cashSessionId as number, total: r.total, electronic, startedAt: r.startedAt };
}

/** Operator ids (other than `operatorId`) with a pending attempt in this tab. */
export function otherOperatorsWithAttempts(storageKeys: readonly string[], operatorId: number): number[] {
  return storageKeys
    .filter((k) => k.startsWith(ATTEMPT_PREFIX))
    .map((k) => Number(k.slice(ATTEMPT_PREFIX.length)))
    .filter((id) => Number.isSafeInteger(id) && id > 0 && id !== operatorId);
}

/** What the PDV does with the server's answer. */
export type RecoveryStep =
  /** The sale exists: show it, refresh stock and cash, then drop the record. */
  | { kind: "completed"; result: FinalizeResult }
  /** Still running on the server: ask again shortly (never "not found"). */
  | { kind: "wait"; message: string }
  /** Nothing was recorded. The record stays until the operator acknowledges (`needsCheck`: external receipts to verify). */
  | { kind: "not_found"; message: string; needsCheck: boolean; otherSession: boolean }
  /** No definitive answer (offline, server error, refused): keep the record, keep checkout blocked. */
  | { kind: "unknown"; message: string };

export function recoveryStep(lookup: AttemptLookup, stored: StoredAttempt, currentSessionId: number | null): RecoveryStep {
  if (lookup.status === "COMPLETED") return { kind: "completed", result: { sale: lookup.sale, change: lookup.change, replayed: true } };
  if (lookup.status === "IN_PROGRESS") return { kind: "wait", message: lookup.message };
  return { kind: "not_found", message: notFoundMessage(stored, currentSessionId), needsCheck: stored.electronic.length > 0, otherSession: currentSessionId !== stored.cashSessionId };
}

/** Guidance when the server confirms that nothing was recorded for the stored attempt. */
export function notFoundMessage(stored: StoredAttempt, currentSessionId: number | null): string {
  const parts = [
    `O servidor não encontrou registro da tentativa de finalização de R$ ${stored.total.replace(".", ",")}: até esta consulta, nenhuma venda, baixa de estoque ou entrada de caixa foi gravada com ela.`,
    currentSessionId !== stored.cashSessionId ? `Ela pertencia ao caixa #${stored.cashSessionId}, que não é o caixa aberto agora.` : "",
    stored.electronic.length
      ? `Antes de cobrar novamente, confira no aplicativo do banco ou na maquininha se ${stored.electronic.map((e) => `${METHOD[e.method]} de R$ ${e.amount.replace(".", ",")}`).join(" e ")} foi recebido: se foi, não cobre de novo — registre a venda aproveitando o recebimento ou faça o estorno manual.`
      : "",
  ];
  return parts.filter(Boolean).join(" ");
}

const METHOD: Record<StoredAttempt["electronic"][number]["method"], string> = { PIX: "o Pix", DEBIT: "o débito", CREDIT: "o crédito" };

/** Minimum age of the attempt (client clock: a UX safeguard, not a guarantee) before its pending state can be closed. */
export const CLOSE_MIN_AGE_MS = 30_000;
/** Minimum interval between the first and the last NOT_FOUND answer. */
export const CLOSE_MIN_GAP_MS = 5_000;

export type CloseGate = { allowed: true } | { allowed: false; waitMs: number; message: string };

/**
 * Whether the operator may close a NOT_FOUND pending attempt: at least two
 * NOT_FOUND answers (`notFoundAt`, ms) CLOSE_MIN_GAP_MS apart, and the
 * attempt at least CLOSE_MIN_AGE_MS old. Otherwise how long to wait before
 * asking the server again (a later answer is better evidence).
 */
export function closeGate(stored: StoredAttempt, notFoundAt: readonly number[], now: number): CloseGate {
  const started = Date.parse(stored.startedAt);
  // A start "in the future" (clock change) counts as just now: never shortens the wait.
  const ageLeft = Math.min(CLOSE_MIN_AGE_MS, Math.max(0, Math.min(started, now) + CLOSE_MIN_AGE_MS - now));
  const first = notFoundAt[0];
  const last = notFoundAt[notFoundAt.length - 1];
  const gapOk = first !== undefined && last !== undefined && notFoundAt.length >= 2 && last - first >= CLOSE_MIN_GAP_MS;
  if (gapOk && ageLeft === 0) return { allowed: true };
  const gapLeft = gapOk ? 0 : first === undefined ? CLOSE_MIN_GAP_MS : Math.max(0, first + CLOSE_MIN_GAP_MS - now);
  return {
    allowed: false,
    waitMs: Math.max(1_000, ageLeft, gapLeft),
    message: "Confirmando com uma nova consulta antes de liberar o encerramento: uma requisição ainda em trânsito pode concluir a venda. Não cobre novamente enquanto isso.",
  };
}
