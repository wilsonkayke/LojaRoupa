import type { SaleQuery } from "./pos";
import { calendarDay, patchSearch, positiveInt } from "./url-filters";

export { patchSearch };

/** Filters of the sales history. The URL is their only source, so a reload or a shared link keeps them. */
export const SALE_METHODS = ["CASH", "PIX", "DEBIT", "CREDIT", "NONE"] as const;
export const SALES_PAGE_SIZE = 20;

/** Form fields, named after the URL parameters ("" = no restriction). */
export interface SaleFilterForm {
  de: string;
  ate: string;
  forma: string;
  vendedor: string;
  operador: string;
}

export const EMPTY_SALE_FILTERS: SaleFilterForm = { de: "", ate: "", forma: "", vendedor: "", operador: "" };

type Params = Pick<URLSearchParams, "get">;

/** Filters in effect, with unusable values ignored: what the form shows is always what is requested. */
export function saleFiltersFrom(params: Params): SaleFilterForm {
  const method = params.get("forma") ?? "";
  return {
    de: calendarDay(params.get("de")),
    ate: calendarDay(params.get("ate")),
    forma: (SALE_METHODS as readonly string[]).includes(method) ? method : "",
    vendedor: positiveInt(params.get("vendedor")),
    operador: positiveInt(params.get("operador")),
  };
}

export function saleQueryFrom(params: Params): SaleQuery {
  const f = saleFiltersFrom(params);
  return {
    from: f.de || undefined,
    to: f.ate || undefined,
    method: (f.forma || undefined) as SaleQuery["method"],
    sellerId: Number(f.vendedor) || undefined,
    operatorId: Number(f.operador) || undefined,
    page: Number(positiveInt(params.get("pagina"))) || 1,
    pageSize: SALES_PAGE_SIZE,
  };
}

/** New search: replaces every filter and goes back to the first page. */
export const applySaleFilters = (search: string, form: SaleFilterForm) => patchSearch(search, { ...form, pagina: null });
