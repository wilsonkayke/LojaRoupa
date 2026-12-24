import type { AttemptLookup } from "./pos-sale-attempt";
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
  discount: {
    type: "PERCENT" | "AMOUNT";
    value: string;
    reason: string | null;
    amount: string;
    /** Amount asked for, even when it is not applied (above the limit). */
    requestedAmount: string;
    percent: string;
    /** Minimum profile able to authorize this discount when it is above the operator's limit. */
    requiredRole: "OWNER" | "MANAGER" | null;
    error: { code: string; message: string } | null;
  } | null;
  discountTotal: string;
  total: string;
  discountLimitPercent: string;
  valid: boolean;
  /** Server fingerprint of the reviewed cart (prices, quantities, discount, total), echoed at finalization. */
  fingerprint: string;
  /** Present when a manager authorization was sent with the quote. */
  authorization?: AuthorizationStatus | null;
}

export interface AuthorizationView {
  id: number;
  expiresAt: string;
  authorizer: { id: number; name: string; role: "OWNER" | "MANAGER" };
}

export type AuthorizationStatus = ({ status: "VALID" } & AuthorizationView) | { status: "INVALID"; code: string; message: string };

/** A granted authorization, kept ONLY in memory (never storage): single use, 2 minutes. */
export interface AuthorizationRef {
  id: number;
  token: string;
}

export interface AuthorizationGrant {
  authorization: AuthorizationView;
  token: string;
  quote: CartQuote;
}

export interface SalePayment {
  id: number;
  method: "CASH" | "PIX" | "DEBIT" | "CREDIT";
  amount: string;
  receivedAmount: string | null;
  changeAmount: string;
  installments: number;
  installmentAmounts: string[];
  reference: string | null;
  paidAt: string;
}

export interface SaleItem {
  id: number;
  productId: number;
  productName: string;
  type: "SIMPLE" | "KIT";
  quantity: number;
  unitPrice: string;
  listPrice: string | null;
  promotionalPrice: string | null;
  lineTotal: string;
  variants: { variantId: number; kitComponentId: number | null; productName: string; sku: string; color: string; size: string; quantity: number; allocatedTotal: string }[];
}

export interface PosSale {
  id: number;
  number: number;
  channel: "PDV";
  status: string;
  completedAt: string;
  businessDate: string;
  cashSessionId: number;
  itemCount: number;
  pieceCount: number;
  methods: string[];
  seller: Seller;
  operator: Seller;
  customerName: string | null;
  customerPhone: string | null;
  customerPhoneMasked: string | null;
  subtotal: string;
  discountTotal: string;
  total: string;
  fullyDiscounted: boolean;
  discount: {
    type: "PERCENT" | "AMOUNT";
    value: string;
    amount: string;
    reason: string | null;
    authorization: { id: number; authorizer: { id: number; name: string; role: string }; createdAt: string } | null;
  } | null;
  items: SaleItem[];
  payments: SalePayment[];
  cashReceived: string;
  change: string;
}

export interface FinalizeResult {
  sale: PosSale;
  change: string;
  /** true: this attempt had already been recorded (lost response / resend): nothing new happened. */
  replayed: boolean;
}

export interface SaleSummary {
  id: number;
  number: number;
  completedAt: string;
  businessDate: string;
  seller: Seller;
  operator: Seller;
  customerName: string | null;
  customerPhoneMasked: string | null;
  itemCount: number;
  pieceCount: number;
  subtotal: string;
  total: string;
  discountTotal: string;
  methods: string[];
  status: string;
  fullyDiscounted: boolean;
}

export interface SalePage {
  items: SaleSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  /** OWNER/MANAGER only. */
  totalSold?: string;
}

export interface SaleQuery {
  from?: string;
  to?: string;
  sellerId?: number;
  operatorId?: number;
  method?: "CASH" | "PIX" | "DEBIT" | "CREDIT" | "NONE";
  page?: number;
  pageSize?: number;
}

export interface FinalizeBody {
  idempotencyKey: string;
  cashSessionId: number;
  sellerId: number;
  items: CartLineInput[];
  discount: DiscountInput | null;
  authorization: AuthorizationRef | null;
  customerName?: string;
  customerPhone?: string;
  payments: { method: string; amount: string; installments?: number; confirmed?: boolean; reference?: string }[];
  expectedFingerprint: string;
  expectedTotal: string;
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
  | { kind: "DISCOUNT_NEEDS_AUTHORIZATION"; message: string; requiredRole: string | null }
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
  /** Held discount above this operator's limit: offered back, pending a NEW authorization. */
  pendingDiscount?: (DiscountInput & { requiredRole: string | null }) | null;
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
  quote: (items: CartLineInput[], discount: DiscountInput | null, opts: { sellerId?: number | null; authorization?: AuthorizationRef | null } = {}) =>
    apiFetch<CartQuote>("/pos/cart/quote", {
      method: "POST",
      body: { items, ...(discount ? { discount } : {}), ...(opts.sellerId ? { sellerId: opts.sellerId } : {}), ...(opts.authorization && opts.sellerId ? { authorization: opts.authorization } : {}) },
    }),
  /** Manager credentials are sent once and never kept: the answer is a single-use token. */
  authorize: (body: { items: CartLineInput[]; discount: DiscountInput; sellerId: number; login: string; password: string }) =>
    apiFetch<AuthorizationGrant>("/pos/discount-authorizations", { method: "POST", body }),
  finalize: (body: FinalizeBody) => {
    const { discount, authorization, ...rest } = body;
    return apiFetch<FinalizeResult>("/pos/sales", { method: "POST", body: { ...rest, ...(discount ? { discount } : {}), ...(authorization ? { authorization } : {}) } });
  },
  sales: (q: SaleQuery) => apiFetch<SalePage>(`/pos/sales${query(q as Record<string, string | number | undefined>)}`),
  sale: (id: number) => apiFetch<PosSale>(`/pos/sales/${id}`),
  /** What happened to a finalization attempt whose answer was lost (read only; see pos-sale-attempt.ts). */
  saleAttempt: (key: string) => apiFetch<AttemptLookup>(`/pos/sale-attempts/${encodeURIComponent(key)}`),
  heldSales: () => apiFetch<{ items: HeldSaleSummary[] }>("/pos/held-sales"),
  hold: (body: {
    items: CartLineInput[];
    discount: DiscountInput | null;
    sellerId: number;
    customerName?: string;
    customerPhone?: string;
    /** The cart came from this recovery: the server closes it in the same transaction. */
    resumedFrom?: { heldSaleId: number; resumeKey: string };
    /** Consumed by the hold: the recovery will need a new authorization. */
    authorization?: AuthorizationRef | null;
  }) => {
    const { discount, authorization, ...rest } = body;
    return apiFetch<HeldSaleSummary>("/pos/held-sales", { method: "POST", body: { ...rest, ...(discount ? { discount } : {}), ...(authorization ? { authorization } : {}) } });
  },
  previewHeld: (id: number) => apiFetch<HeldSaleRevalidation>(`/pos/held-sales/${id}`),
  resumeHeld: (id: number, resumeKey: string, retake = false) =>
    apiFetch<ResumeResult>(`/pos/held-sales/${id}/resume`, { method: "POST", body: { resumeKey, ...(retake ? { retake: true } : {}) } }),
  confirmHeld: (id: number, resumeKey: string) =>
    apiFetch<{ id: number; status: "RESUMED"; replayed: boolean }>(`/pos/held-sales/${id}/confirm`, { method: "POST", body: { resumeKey } }),
  releaseHeld: (id: number) => apiFetch<{ id: number; status: "HELD"; replayed: boolean }>(`/pos/held-sales/${id}/release`, { method: "POST" }),
  discardHeld: (id: number) => apiFetch<{ id: number; status: "DISCARDED" }>(`/pos/held-sales/${id}`, { method: "DELETE" }),
};
