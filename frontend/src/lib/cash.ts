import { apiFetch } from "./api";

export interface CashUser {
  id: number;
  name: string;
  active?: boolean;
}

/** What every operator sees (SELLER gets only this: no amounts at all). */
export interface CashSessionBasic {
  id: number;
  status: "OPEN" | "CLOSED";
  openedBy: CashUser;
  openedAt: string;
  /** Business day of the opening, YYYY-MM-DD (America/Bahia). */
  businessDate: string;
  /** Still open since a previous business day. */
  fromPreviousDay: boolean;
  closedAt: string | null;
  closedBy?: CashUser | null;
}

/** OWNER/MANAGER view. */
export interface CashSession extends CashSessionBasic {
  openingAmount: string;
  openingNote: string | null;
  closedBy: CashUser | null;
  suppliesTotal: string;
  withdrawalsTotal: string;
  /** Net cash of PDV sales (received − change): the only sales money in the drawer. */
  cashSalesTotal: string;
  /** Confirmed electronic receipts: shown separately, never in the drawer. */
  pixTotal: string;
  debitTotal: string;
  creditTotal: string;
  /** Total of the PDV sales of the session (all methods) and their count. */
  salesTotal: string;
  salesCount: number;
  /** opening + supplies + net cash sales − withdrawals. */
  expectedAmount: string;
  countedAmount: string | null;
  /** counted − expected (negative: shortage). */
  difference: string | null;
  closingNote: string | null;
  blindClose: boolean | null;
  movementCount: number;
}

export interface CashMovement {
  id: number;
  sessionId: number;
  type: "SUPPLY" | "WITHDRAWAL";
  amount: string;
  reason: string;
  user: CashUser;
  createdAt: string;
}

export type CurrentCash = { open: false; session: null } | { open: true; session: CashSessionBasic | CashSession; movements?: CashMovement[] };

export interface CashSessionPage {
  items: CashSession[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface CashSessionQuery {
  status?: "OPEN" | "CLOSED" | "all";
  result?: "all" | "divergent" | "exact";
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

/** Full view only when the API sent the financial fields (OWNER/MANAGER). */
export function isFullSession(s: CashSessionBasic | CashSession | null | undefined): s is CashSession {
  return !!s && "expectedAmount" in s;
}

function query(q: object): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  const s = params.toString();
  return s ? `?${s}` : "";
}

/**
 * Cash drawer API. Every write carries an idempotency key generated once per
 * form: retrying after a network failure repeats the same operation instead
 * of doing it twice. The operator is the logged-in user (never sent).
 */
export const cashApi = {
  current: () => apiFetch<CurrentCash>("/cash/current"),
  open: (body: { idempotencyKey: string; openingAmount: string; note?: string }) =>
    apiFetch<{ session: CashSessionBasic | CashSession; replayed: boolean }>("/cash/sessions", { method: "POST", body }),
  supply: (sessionId: number, body: { idempotencyKey: string; amount: string; reason: string }) =>
    apiFetch<{ movement: CashMovement; session: CashSession; replayed: boolean }>(`/cash/sessions/${sessionId}/supplies`, { method: "POST", body }),
  withdraw: (sessionId: number, body: { idempotencyKey: string; amount: string; reason: string }) =>
    apiFetch<{ movement: CashMovement; session: CashSession; replayed: boolean }>(`/cash/sessions/${sessionId}/withdrawals`, { method: "POST", body }),
  close: (sessionId: number, body: { idempotencyKey: string; countedAmount: string; note?: string }) =>
    apiFetch<{ session: CashSessionBasic | CashSession; replayed: boolean }>(`/cash/sessions/${sessionId}/close`, { method: "POST", body }),
  sessions: (q: CashSessionQuery) => apiFetch<CashSessionPage>(`/cash/sessions${query(q)}`),
  session: (id: number) => apiFetch<{ session: CashSession; movements: CashMovement[] }>(`/cash/sessions/${id}`),
};
