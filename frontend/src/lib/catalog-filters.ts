import type { ProductQuery } from "./catalog";
import type { MovementQuery, MovementType, ReservationQuery, ReservationStatus, StockQuery } from "./stock";
import { calendarDay, dayBoundary, positiveInt } from "./url-filters";

/**
 * Filters of the product, stock, movement and reservation lists. The URL is their only source. Unusable values are ignored here,
 * so what the fields show is always what is requested.
 */
type Params = Pick<URLSearchParams, "get">;

const oneOf = (v: string | null, allowed: readonly string[]) => (v && allowed.includes(v) ? v : "");
const pageOf = (params: Params) => Math.min(Number(positiveInt(params.get("pagina"))) || 1, 10_000);

// --------------------------------------------------------------- products

export const PRODUCT_PAGE_SIZE = 20;
export const DEFAULT_PRODUCT_SORT = "name-asc";
export const PRODUCT_SORTS: Record<string, { label: string; sort: NonNullable<ProductQuery["sort"]>; order: "asc" | "desc" }> = {
  "name-asc": { label: "Nome (A–Z)", sort: "name", order: "asc" },
  "name-desc": { label: "Nome (Z–A)", sort: "name", order: "desc" },
  "updatedAt-desc": { label: "Atualizados recentemente", sort: "updatedAt", order: "desc" },
  "createdAt-desc": { label: "Cadastrados recentemente", sort: "createdAt", order: "desc" },
  "salePrice-asc": { label: "Menor preço", sort: "salePrice", order: "asc" },
  "salePrice-desc": { label: "Maior preço", sort: "salePrice", order: "desc" },
  "stock-asc": { label: "Menor estoque", sort: "stock", order: "asc" },
  "stock-desc": { label: "Maior estoque", sort: "stock", order: "desc" },
};

/** `canManage` false (SELLER): only active products, so the status filter does not apply. */
export function productFiltersFrom(params: Params, canManage: boolean) {
  return {
    search: (params.get("busca") ?? "").trim(),
    categoryId: positiveInt(params.get("categoria")),
    status: (canManage && oneOf(params.get("situacao"), ["active", "inactive"])) || "all",
    availability: oneOf(params.get("estoque"), ["in_stock", "low_stock", "out_of_stock"]),
    visibility: oneOf(params.get("visibilidade"), ["site", "store_only"]),
    type: oneOf(params.get("tipo"), ["SIMPLE", "KIT"]),
    sort: oneOf(params.get("ordem"), Object.keys(PRODUCT_SORTS)) || DEFAULT_PRODUCT_SORT,
    page: pageOf(params),
  };
}

export function productQueryFrom(params: Params, canManage: boolean): ProductQuery {
  const f = productFiltersFrom(params, canManage);
  const sort = PRODUCT_SORTS[f.sort]!;
  return {
    search: f.search || undefined,
    categoryId: Number(f.categoryId) || undefined,
    status: canManage ? (f.status as ProductQuery["status"]) : undefined,
    availability: (f.availability || undefined) as ProductQuery["availability"],
    visibility: (f.visibility || undefined) as ProductQuery["visibility"],
    type: (f.type || undefined) as ProductQuery["type"],
    sort: sort.sort,
    order: sort.order,
    page: f.page,
    pageSize: PRODUCT_PAGE_SIZE,
  };
}

// ------------------------------------------------------------------ stock

export const STOCK_PAGE_SIZE = 25;
const AVAILABILITY: Record<string, StockQuery["availability"]> = { disponiveis: "available", baixo: "low", esgotados: "out" };
/** Absent (or "ativos"): active items, the API default. */
const STATUS: Record<string, StockQuery["status"]> = { inativos: "inactive", todos: "all" };

export function stockFiltersFrom(params: Params, canManage: boolean) {
  return {
    search: (params.get("busca") ?? "").trim(),
    categoryId: positiveInt(params.get("categoria")),
    color: params.get("cor") ?? "",
    size: params.get("tamanho") ?? "",
    availability: oneOf(params.get("estoque"), Object.keys(AVAILABILITY)),
    status: canManage ? oneOf(params.get("situacao"), Object.keys(STATUS)) : "",
    page: pageOf(params),
  };
}

export function stockQueryFrom(params: Params, canManage: boolean): StockQuery {
  const f = stockFiltersFrom(params, canManage);
  return {
    search: f.search || undefined,
    categoryId: Number(f.categoryId) || undefined,
    color: f.color || undefined,
    size: f.size || undefined,
    availability: AVAILABILITY[f.availability],
    status: STATUS[f.status],
    page: f.page,
    pageSize: STOCK_PAGE_SIZE,
  };
}

// -------------------------------------------------------------- movements

export const HISTORY_PAGE_SIZE = 30;
/** Records, not arrays: the compiler requires every type to be listed. */
const MOVEMENT_TYPES: Record<MovementType, true> = {
  INITIAL: true, PURCHASE: true, MANUAL_OUT: true, SALE: true, RETURN: true, ADJUSTMENT: true, LOSS: true, RESERVE: true, RELEASE: true,
};
const RESERVATION_STATES: Record<ReservationStatus, true> = { ACTIVE: true, CONSUMED: true, RELEASED: true, EXPIRED: true };

export function movementFiltersFrom(params: Params) {
  return {
    search: (params.get("busca") ?? "").trim(),
    variantId: positiveInt(params.get("variante")),
    orderId: positiveInt(params.get("pedido")),
    type: oneOf(params.get("tipo"), Object.keys(MOVEMENT_TYPES)),
    userId: positiveInt(params.get("responsavel")),
    color: params.get("cor") ?? "",
    size: params.get("tamanho") ?? "",
    from: calendarDay(params.get("de")),
    to: calendarDay(params.get("ate")),
    page: pageOf(params),
  };
}

export function movementQueryFrom(params: Params): MovementQuery {
  const f = movementFiltersFrom(params);
  return {
    search: f.search || undefined,
    variantId: Number(f.variantId) || undefined,
    orderId: Number(f.orderId) || undefined,
    type: (f.type || undefined) as MovementQuery["type"],
    userId: Number(f.userId) || undefined,
    color: f.color || undefined,
    size: f.size || undefined,
    from: dayBoundary(f.from, false),
    to: dayBoundary(f.to, true),
    page: f.page,
    pageSize: HISTORY_PAGE_SIZE,
  };
}

// ----------------------------------------------------------- reservations

export function reservationFiltersFrom(params: Params) {
  return {
    orderId: positiveInt(params.get("pedido")),
    search: (params.get("busca") ?? "").trim(),
    status: oneOf(params.get("situacao"), Object.keys(RESERVATION_STATES)),
    from: calendarDay(params.get("de")),
    to: calendarDay(params.get("ate")),
    page: pageOf(params),
  };
}

export function reservationQueryFrom(params: Params): ReservationQuery {
  const f = reservationFiltersFrom(params);
  return {
    orderId: Number(f.orderId) || undefined,
    search: f.search || undefined,
    status: (f.status || undefined) as ReservationQuery["status"],
    from: dayBoundary(f.from, false),
    to: dayBoundary(f.to, true),
    page: f.page,
    pageSize: HISTORY_PAGE_SIZE,
  };
}
