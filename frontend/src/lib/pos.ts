import { apiFetch } from "./api";
import type { StockStatus } from "./catalog";
import type { CartLineInput, DiscountInput } from "./pos-cart";

/**
 * PDV API. Prices, availability and totals always come from the server
 * (POST /pos/cart/quote): the client only says WHAT was chosen. No PDV
 * payload carries costs, margins or profit, for any role.
 */

export interface PosProduct {
  id: number;
  type: "SIMPLE" | "KIT";
  name: string;
  salePrice: string;
  promotionalPrice: string | null;
  /** Effective unit price (promotion included). */
  price: string;
  availableStock: number;
  stockStatus: StockStatus;
  imageUrl: string | null;
  variantCount: number;
  categories: { id: number; name: string }[];
}

export interface PosProductPage {
  items: PosProduct[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface PosVariant {
  id: number;
  sku: string;
  color: string;
  size: string;
  availableStock: number;
  barcode?: string | null;
}

export interface PosProductDetail {
  id: number;
  type: "SIMPLE" | "KIT";
  name: string;
  salePrice: string;
  promotionalPrice: string | null;
  price: string;
  images: { url: string; altText: string | null; color: string | null; isMain: boolean }[];
  variants: PosVariant[];
  components: { kitComponentId: number; productId: number; name: string; quantity: number; active: boolean; variants: PosVariant[] }[];
}

export type LookupResult =
  | { status: "match"; productId: number; variantId: number; name: string; sku: string; barcode: string | null; color: string; size: string; availableStock: number }
  | { status: "not_found" | "ambiguous" | "inactive"; message: string };

export interface QuoteLine {
  key: string;
  productId: number;
  type: "SIMPLE" | "KIT" | null;
  name: string;
  imageUrl: string | null;
  quantity: number;
  salePrice: string | null;
  promotionalPrice: string | null;
  unitPrice: string | null;
  lineTotal: string;
  onPromotion: boolean;
  maxQuantity: number;
  pieces: number;
  variant: PosVariant | null;
  components: { kitComponentId: number; productId: number; name: string; quantityPerKit: number; variant: PosVariant | null }[];
  issues: { code: string; message: string }[];
  input: CartLineInput;
}

export interface CartQuote {
  lines: QuoteLine[];
  itemCount: number;
  pieceCount: number;
  subtotal: string;
  discount: { type: "PERCENT" | "AMOUNT"; value: string; amount: string; percent: string; error: { code: string; message: string } | null } | null;
  discountTotal: string;
  total: string;
  discountLimitPercent: string;
  valid: boolean;
}

export interface Seller {
  id: number;
  name: string;
}

export interface HeldSaleSummary {
  id: number;
  status: "HELD" | "RESUMING" | "RESUMED" | "DISCARDED";
  seller: Seller;
  createdBy: Seller;
  /** Operator recovering it (RESUMING) or who recovered it (RESUMED). */
  claimedBy: Seller | null;
  claimedAt: string | null;
  customerName: string | null;
  /** Lists never carry the full phone: "(75) *****-4321". */
  customerPhoneMasked: string | null;
  discountType: "PERCENT" | "AMOUNT" | null;
  discountValue: string | null;
  itemCount: number;
  pieceCount: number;
  subtotal: string;
  total: string;
  createdAt: string;
  preview: { name: string; quantity: number }[];
}

export type Divergence =
  | { kind: "PRICE_CHANGED"; name: string; before: string; after: string }
  | { kind: "ITEM_UNAVAILABLE"; name: string; message: string }
  | { kind: "DISCOUNT_REMOVED"; message: string }
  | { kind: "SELLER_UNAVAILABLE"; message: string }
  | { kind: "TOTAL_CHANGED"; before: string; after: string };

export interface HeldSaleRevalidation {
  heldSale: HeldSaleSummary;
  seller: Seller | null;
  customerName: string | null;
  /** Full phone: only in the authorized recovery (resume); null in previews. */
  customerPhone: string | null;
  customerPhoneMasked: string | null;
  items: CartLineInput[];
  discount: DiscountInput | null;
  quote: CartQuote;
  divergences: Divergence[];
}

export interface ResumeResult extends HeldSaleRevalidation {
  resumeKey: string;
  status: "RESUMING";
  /** true: this exact recovery (same key) had already been claimed — nothing new happened. */
  replayed: boolean;
}

function query(q: Record<string, string | number | undefined>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

export const posApi = {
  products: (q: { search?: string; categoryId?: number; page?: number; pageSize?: number }) => apiFetch<PosProductPage>(`/pos/products${query(q)}`),
  product: (id: number) => apiFetch<PosProductDetail>(`/pos/products/${id}`),
  lookup: (code: string) => apiFetch<LookupResult>(`/pos/lookup${query({ code })}`),
  sellers: () => apiFetch<Seller[]>("/pos/sellers"),
  quote: (items: CartLineInput[], discount: DiscountInput | null) =>
    apiFetch<CartQuote>("/pos/cart/quote", { method: "POST", body: { items, ...(discount ? { discount } : {}) } }),
  heldSales: () => apiFetch<{ items: HeldSaleSummary[] }>("/pos/held-sales"),
  hold: (body: {
    items: CartLineInput[];
    discount: DiscountInput | null;
    sellerId: number;
    customerName?: string;
    customerPhone?: string;
    /** The cart came from this recovery: the server closes it in the same transaction. */
    resumedFrom?: { heldSaleId: number; resumeKey: string };
  }) => {
    const { discount, ...rest } = body;
    return apiFetch<HeldSaleSummary>("/pos/held-sales", { method: "POST", body: { ...rest, ...(discount ? { discount } : {}) } });
  },
  previewHeld: (id: number) => apiFetch<HeldSaleRevalidation>(`/pos/held-sales/${id}`),
  resumeHeld: (id: number, resumeKey: string, retake = false) =>
    apiFetch<ResumeResult>(`/pos/held-sales/${id}/resume`, { method: "POST", body: { resumeKey, ...(retake ? { retake: true } : {}) } }),
  confirmHeld: (id: number, resumeKey: string) =>
    apiFetch<{ id: number; status: "RESUMED"; replayed: boolean }>(`/pos/held-sales/${id}/confirm`, { method: "POST", body: { resumeKey } }),
  releaseHeld: (id: number) => apiFetch<{ id: number; status: "HELD"; replayed: boolean }>(`/pos/held-sales/${id}/release`, { method: "POST" }),
  discardHeld: (id: number) => apiFetch<{ id: number; status: "DISCARDED" }>(`/pos/held-sales/${id}`, { method: "DELETE" }),
};
