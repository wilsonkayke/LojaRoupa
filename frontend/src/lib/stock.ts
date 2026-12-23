import { apiFetch } from "./api";

export type OutReason = "DAMAGE" | "LOSS" | "THEFT" | "INTERNAL_USE" | "GIFT" | "OTHER";
export type MovementType = "INITIAL" | "PURCHASE" | "MANUAL_OUT" | "SALE" | "RETURN" | "ADJUSTMENT" | "LOSS" | "RESERVE" | "RELEASE";

export interface StockVariant {
  variantId: number;
  productId: number;
  productName: string;
  productActive: boolean;
  variantActive: boolean;
  color: string;
  size: string;
  sku: string;
  barcode: string | null;
  imageUrl: string | null;
  availableStock: number;
  minimumStock: number;
  salePrice: string;
  promotionalPrice: string | null;
  status: "out" | "low" | "normal";
  /** Managers only. */
  physicalStock?: number;
  reservedStock?: number;
  costPrice?: string;
  stockVersion?: number;
}

export interface StockPage {
  items: StockVariant[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface StockSummary {
  productsWithStock: number;
  availablePieces: number;
  lowStockVariants: number;
  outOfStockVariants: number;
  /** Managers only. */
  physicalPieces?: number;
  reservedPieces?: number;
  inactiveVariants?: number;
  inactivePhysicalPieces?: number;
  physicalValueAtCost?: string;
  potentialRevenue?: string;
  potentialGrossProfit?: string;
}

export interface StockMovement {
  id: number;
  createdAt: string;
  type: MovementType;
  quantity: number;
  physicalStockBefore: number | null;
  physicalStockAfter: number;
  reservedStockBefore: number | null;
  reservedStockAfter: number;
  unitCost: string | null;
  averageCostBefore: string | null;
  averageCostAfter: string | null;
  outReason: OutReason | null;
  reason: string;
  note: string | null;
  operationId: number | null;
  orderId: number | null;
  user: { id: number; name: string } | null;
  variant: { id: number; sku: string; barcode: string | null; color: string; size: string };
  product: { id: number; name: string };
}

export interface StockOperationResult {
  id: number;
  kind: string;
  replayed: boolean;
  createdAt: string;
  movements: StockMovement[];
}

export interface StockQuery {
  search?: string;
  productId?: number;
  categoryId?: number;
  color?: string;
  size?: string;
  availability?: "available" | "low" | "out";
  status?: "active" | "inactive" | "all";
  page?: number;
  pageSize?: number;
}

export interface MovementQuery {
  productId?: number;
  variantId?: number;
  search?: string;
  color?: string;
  size?: string;
  type?: MovementType;
  userId?: number;
  orderId?: number;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export type ReservationStatus = "ACTIVE" | "CONSUMED" | "RELEASED" | "EXPIRED";

export const RESERVATION_LABEL: Record<ReservationStatus, string> = {
  ACTIVE: "Ativa",
  CONSUMED: "Consumida (venda)",
  RELEASED: "Liberada (cancelamento)",
  EXPIRED: "Expirada",
};

export interface StockReservation {
  id: number;
  orderId: number;
  orderStatus: string;
  channel: "SITE" | "WHATSAPP" | "PDV";
  status: ReservationStatus;
  quantity: number;
  createdAt: string;
  expiresAt: string;
  resolvedAt: string | null;
  /** ACTIVE and past its expiry, not yet processed by the server. */
  overdue: boolean;
  /** Seconds left by the database clock (ACTIVE only). */
  remainingSeconds: number | null;
  variant: { id: number; sku: string; color: string; size: string };
  product: { id: number; name: string; imageUrl: string | null };
}

export interface ReservationSummary {
  activeReservations: number;
  activeOrders: number;
  reservedPieces: number;
  expiringSoon: number;
  overdueAwaiting: number;
  expiredToday: number;
  expiringSoonMinutes: number;
}

export interface ReservationQuery {
  orderId?: number;
  search?: string;
  status?: ReservationStatus;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

export const OUT_REASON_LABEL: Record<OutReason, string> = {
  DAMAGE: "Avaria",
  LOSS: "Perda",
  THEFT: "Furto",
  INTERNAL_USE: "Uso interno",
  GIFT: "Brinde",
  OTHER: "Outros",
};

export const MOVEMENT_LABEL: Record<MovementType, string> = {
  INITIAL: "Estoque inicial",
  PURCHASE: "Entrada de mercadoria",
  MANUAL_OUT: "Saída manual",
  SALE: "Venda",
  RETURN: "Devolução",
  ADJUSTMENT: "Ajuste de inventário",
  LOSS: "Perda/avaria",
  RESERVE: "Reserva",
  RELEASE: "Liberação de reserva",
};

function query(q: object): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  const s = params.toString();
  return s ? `?${s}` : "";
}

export const stockApi = {
  summary: () => apiFetch<StockSummary>("/stock/summary"),
  variants: (q: StockQuery) => apiFetch<StockPage>(`/stock/variants${query(q)}`),
  options: () => apiFetch<{ colors: string[]; sizes: string[]; users: { id: number; name: string }[] }>("/stock/options"),
  movements: (q: MovementQuery) => apiFetch<{ items: StockMovement[]; page: number; pageSize: number; total: number; totalPages: number }>(`/stock/movements${query(q)}`),
  reservations: (q: ReservationQuery) =>
    apiFetch<{ items: StockReservation[]; page: number; pageSize: number; total: number; totalPages: number; serverTime: string }>(`/stock/reservations${query(q)}`),
  reservationSummary: () => apiFetch<ReservationSummary>("/stock/reservations/summary"),
  entry: (body: { idempotencyKey: string; note?: string; items: { variantId: number; quantity: number; unitCost: string }[] }) =>
    apiFetch<StockOperationResult>("/stock/entries", { method: "POST", body }),
  exit: (body: { idempotencyKey: string; outReason: OutReason; reason: string; note?: string; items: { variantId: number; quantity: number }[] }) =>
    apiFetch<StockOperationResult>("/stock/exits", { method: "POST", body }),
  adjust: (body: { idempotencyKey: string; reason: string; note?: string; items: { variantId: number; countedQuantity: number; stockVersion: number }[] }) =>
    apiFetch<StockOperationResult>("/stock/adjustments", { method: "POST", body }),
};
