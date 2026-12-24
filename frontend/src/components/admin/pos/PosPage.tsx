"use client";

import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import Link from "next/link";
import { BadgePercent, CheckCircle2, CreditCard, PauseCircle, ListRestart, Minus, Plus, ScanBarcode, Search, ShieldCheck, ShoppingCart, Trash2, UserRound, X } from "lucide-react";
import { useAuth } from "../AuthProvider";
import { catalogApi, type Category } from "../../../lib/catalog";
import { ApiError } from "../../../lib/api";
import { errorMessage } from "../../../lib/errors";
import { formatBRL } from "../../../lib/money";
import {
  posApi,
  type AuthorizationGrant,
  type AuthorizationRef,
  type AuthorizationView,
  type CartQuote,
  type FinalizeResult,
  type PosProduct,
  type PosProductPage,
  type QuoteLine,
  type ResumeResult,
  type Seller,
} from "../../../lib/pos";
import { secondsLeft } from "../../../lib/pos-payments";
import {
  attemptStorageKey,
  closeGate,
  type CloseGate,
  otherOperatorsWithAttempts,
  parseStoredAttempt,
  notFoundMessage,
  storedAttemptFor,
  type AttemptLookup,
  type StoredAttempt,
} from "../../../lib/pos-sale-attempt";
import { newOperationKey } from "../../../lib/stock-math";
import {
  addLine,
  clampQuantity,
  formatPhone,
  isTransient,
  lineKey,
  normalizePhoneInput,
  parseQuantity,
  pendingFor,
  removeLine,
  setQuantity,
  shortcutFor,
  type CartLineInput,
  type Shortcut,
  type DiscountInput,
  type PendingRecovery,
} from "../../../lib/pos-cart";
import { Button } from "../ui/Button";
import { ConfirmDialog, Dialog } from "../ui/Dialog";
import { Badge, EmptyState } from "../ui/Misc";
import { Alert, Spinner } from "../ui/States";
import { AuthorizationDialog } from "./AuthorizationDialog";
import { CheckoutDialog, type SaleAttempt } from "./CheckoutDialog";
import { DiscountDialog } from "./DiscountDialog";
import { CashIndicator } from "../cash/CashIndicator";
import { useCurrentCash } from "../cash/useCurrentCash";
import { HeldSalesDialog } from "./HeldSalesDialog";
import { ProductPicker } from "./ProductPicker";

/**
 * What survives a page refresh in this tab (sessionStorage, never
 * localStorage), and only for the operator who wrote it:
 *  - pdv:cart     — cart composition (product/variant ids, quantities, discount, seller id);
 *  - pdv:recovery — a held-sale recovery in progress (sale id + idempotency key);
 *  - pdv:sale-attempt:<operator> — a finalization sent but not yet confirmed
 *    (key, cash session, total, electronic methods marked as received; see
 *    lib/pos-sale-attempt.ts). Written BEFORE the request leaves.
 * No customer name or phone is ever stored: after a refresh they come back
 * from the server through the (idempotent) recovery, or must be re-entered.
 */
const CART_KEY = "pdv:cart";
const RECOVERY_KEY = "pdv:recovery";

interface SavedCart {
  userId: number;
  items: CartLineInput[];
  discount: DiscountInput | null;
  sellerId: number | null;
}

function readStored(key: string): unknown {
  try {
    const raw = window.sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    window.sessionStorage.removeItem(key);
    return null;
  }
}

/** Another operator's cart or recovery (shared computer, switched login) is dropped, never restored. */
function readBoot(userId: number | undefined): {
  saved: SavedCart | null;
  pending: PendingRecovery | null;
} {
  if (typeof window === "undefined" || userId === undefined) return { saved: null, pending: null };
  const v = readStored(CART_KEY) as Partial<SavedCart> | null;
  let saved: SavedCart | null = null;
  if (v && v.userId === userId && Array.isArray(v.items)) {
    saved = {
      userId,
      items: v.items,
      discount: v.discount && typeof v.discount === "object" ? v.discount : null,
      sellerId: typeof v.sellerId === "number" ? v.sellerId : null,
    };
  } else if (v) window.sessionStorage.removeItem(CART_KEY);
  const raw = readStored(RECOVERY_KEY);
  const pending = pendingFor(raw, userId);
  if (raw && !pending) window.sessionStorage.removeItem(RECOVERY_KEY);
  return { saved, pending };
}

function writePending(p: PendingRecovery | null) {
  if (p) window.sessionStorage.setItem(RECOVERY_KEY, JSON.stringify(p));
  else window.sessionStorage.removeItem(RECOVERY_KEY);
}

/** This operator's unconfirmed finalization (malformed or foreign records are dropped, never trusted). */
function readAttempt(userId: number | undefined): StoredAttempt | null {
  if (typeof window === "undefined" || userId === undefined) return null;
  const k = attemptStorageKey(userId);
  const raw = window.sessionStorage.getItem(k);
  const a = parseStoredAttempt(raw, userId);
  if (raw && !a) window.sessionStorage.removeItem(k);
  return a;
}

function writeAttempt(userId: number, a: StoredAttempt | null) {
  if (a) window.sessionStorage.setItem(attemptStorageKey(userId), JSON.stringify(a));
  else window.sessionStorage.removeItem(attemptStorageKey(userId));
}

function storageKeys(): string[] {
  const out: string[] = [];
  for (let i = 0; i < window.sessionStorage.length; i++) {
    const k = window.sessionStorage.key(i);
    if (k) out.push(k);
  }
  return out;
}

/** Answers of GET /pos/sale-attempts/:key while a stored attempt is being verified. */
type PendingCheck =
  | { phase: "checking" }
  /** `gate`: for NOT_FOUND, whether the pending state may be closed yet (see closeGate). */
  | { phase: "answer"; lookup: Exclude<AttemptLookup, { status: "COMPLETED" }>; gate?: CloseGate }
  | { phase: "error"; message: string; forbidden: boolean }
  | null;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const transient = (e: unknown) => e instanceof ApiError && isTransient(e.kind);
const codeOf = (e: unknown) => (e instanceof ApiError ? e.code : undefined);

/** Repeats the SAME request (same idempotency key) on network/server failures. */
async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts || !transient(e)) throw e;
      await wait(700 * i);
    }
  }
}

const PAGE_SIZE = 24;
type DialogName = "discount" | "held" | "clear" | "finalize" | "authorize" | "sold" | "pending" | null;
type Notice = { tone: "error" | "warning" | "info"; text: string } | null;

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded border border-current/30 px-1 font-sans text-[10px] font-semibold opacity-80">{children}</kbd>;
}

function ProductCard({ p, onPick }: { p: PosProduct; onPick: (p: PosProduct) => void }) {
  const out = p.availableStock <= 0;
  return (
    <button
      type="button"
      onClick={() => onPick(p)}
      className={`group flex flex-col overflow-hidden rounded-lg border bg-white text-left shadow-sm transition hover:border-indigo-400 hover:shadow focus-visible:outline-2 focus-visible:outline-indigo-600 ${
        out ? "border-slate-200 opacity-70" : "border-slate-200"
      }`}
    >
      <div className="flex h-24 w-full items-center justify-center overflow-hidden bg-slate-50 xl:h-28">
        {p.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- admin-provided URLs on arbitrary hosts
          <img src={p.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
        ) : (
          <ShoppingCart className="size-6 text-slate-300" aria-hidden />
        )}
      </div>
      <div className="flex flex-1 flex-col gap-0.5 p-2">
        <p className="line-clamp-2 text-[13px] font-medium leading-tight text-slate-900">{p.name}</p>
        <div className="mt-auto flex items-end justify-between gap-1 pt-1">
          <span className="leading-tight">
            <span
              className={`block text-sm font-semibold tabular-nums ${p.promotionalPrice && p.price !== p.salePrice ? "text-emerald-700" : "text-slate-900"}`}
            >
              {formatBRL(p.price)}
            </span>
            {p.promotionalPrice && p.price !== p.salePrice && <span className="block text-[11px] text-slate-400 line-through">{formatBRL(p.salePrice)}</span>}
          </span>
          {out ? (
            <Badge tone="red">Esgotado</Badge>
          ) : p.stockStatus === "low_stock" ? (
            <Badge tone="amber">{p.availableStock} un.</Badge>
          ) : (
            <Badge tone="green">{p.availableStock} un.</Badge>
          )}
        </div>
        {p.type === "KIT" && <span className="text-[11px] font-medium text-indigo-700">Conjunto</span>}
      </div>
    </button>
  );
}

function CartLine({
  line,
  onQuantity,
  onRemove,
  disabled,
}: {
  line: QuoteLine;
  onQuantity: (key: string, q: number) => void;
  onRemove: (key: string) => void;
  disabled: boolean;
}) {
  const [text, setText] = useState<string | null>(null);
  const max = Math.max(1, line.maxQuantity);
  const commit = () => {
    if (text === null) return;
    const q = parseQuantity(text);
    setText(null);
    if (q !== null && q !== line.quantity) onQuantity(line.key, clampQuantity(q, max));
  };
  const detail = line.variant
    ? `${line.variant.color} / ${line.variant.size}`
    : line.components.map((c) => (c.variant ? `${c.name}: ${c.variant.color} / ${c.variant.size}` : c.name)).join(" · ");
  return (
    <li className={`px-3 py-2 ${line.issues.length ? "bg-red-50/60" : ""}`}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-slate-900" title={line.name}>
            {line.name}
          </p>
          <p className="truncate text-xs text-slate-500" title={detail}>
            {detail}
          </p>
        </div>
        <button
          type="button"
          onClick={() => onRemove(line.key)}
          className="-mr-1 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-700"
          aria-label={`Remover ${line.name}`}
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <div className="mt-1 flex items-center gap-2">
        <div className="flex items-center rounded-md border border-slate-300">
          <button
            type="button"
            disabled={disabled || line.quantity <= 1}
            onClick={() => onQuantity(line.key, line.quantity - 1)}
            className="flex size-7 items-center justify-center text-slate-600 hover:bg-slate-100 disabled:opacity-40"
            aria-label="Diminuir quantidade"
          >
            <Minus className="size-3.5" aria-hidden />
          </button>
          <input
            value={text ?? String(line.quantity)}
            inputMode="numeric"
            aria-label={`Quantidade de ${line.name}`}
            onChange={(e) => setText(e.target.value.replace(/[^\d]/g, "").slice(0, 4))}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commit();
              }
              if (e.key === "Escape") setText(null);
            }}
            className="h-7 w-10 border-x border-slate-300 text-center text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-inset focus:ring-indigo-600/30"
          />
          <button
            type="button"
            disabled={disabled || line.quantity >= line.maxQuantity}
            onClick={() => onQuantity(line.key, line.quantity + 1)}
            className="flex size-7 items-center justify-center text-slate-600 hover:bg-slate-100 disabled:opacity-40"
            aria-label="Aumentar quantidade"
            title={line.quantity >= line.maxQuantity ? "Limite do estoque disponível" : undefined}
          >
            <Plus className="size-3.5" aria-hidden />
          </button>
        </div>
        <span className="text-xs text-slate-500 tabular-nums">
          {line.unitPrice ? formatBRL(line.unitPrice) : "—"}
          {line.onPromotion && line.salePrice && <span className="ml-1 text-slate-400 line-through">{formatBRL(line.salePrice)}</span>}
        </span>
        <span className="ml-auto text-sm font-semibold tabular-nums text-slate-900">{formatBRL(line.lineTotal)}</span>
      </div>
      {line.issues.length > 0 && <p className="mt-1 text-xs text-red-700">{line.issues.map((i) => i.message).join(" ")}</p>}
    </li>
  );
}

/**
 * PDV: product search (name, SKU, barcode, category), server priced cart,
 * seller, optional customer, one discount (with in-PDV manager authorization
 * above the operator's limit), held sales and sale finalization (payments,
 * direct stock exit and drawer cash, all in one server transaction).
 * The cart is cleared only after the server confirmed the sale.
 */
export function PosPage() {
  const { state } = useAuth();
  const user = state.status === "authenticated" ? state.user : null;
  // Cash drawer status (display only here: the PDV works with the cash closed).
  const cash = useCurrentCash();

  // ------------------------------------------------------------ catalog
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState({
    search: "",
    categoryId: null as number | null,
    page: 1,
  });
  const [result, setResult] = useState<{
    key: string;
    data?: PosProductPage;
    error?: string;
  } | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  const requestKey = JSON.stringify(query);

  useEffect(() => {
    const t = setTimeout(() => setQuery((q) => (q.search === search.trim() ? q : { ...q, search: search.trim(), page: 1 })), 250);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    let alive = true;
    posApi
      .products({
        search: query.search || undefined,
        categoryId: query.categoryId ?? undefined,
        page: query.page,
        pageSize: PAGE_SIZE,
      })
      .then(
        (data) => alive && setResult({ key: requestKey, data }),
        (err: unknown) =>
          alive &&
          setResult((prev) => ({
            key: requestKey,
            data: prev?.data,
            error: errorMessage(err),
          })),
      );
    return () => {
      alive = false;
    };
  }, [query, requestKey]);

  useEffect(() => {
    catalogApi.listCategories({ status: "active" }).then(
      (list) => setCategories(list.filter((c) => c.active)),
      () => setCategories([]),
    );
  }, []);

  // --------------------------------------------------------------- cart
  const [boot] = useState(() => readBoot(user?.id));
  const saved = boot.saved;
  /** Recovery loaded in the cart whose confirmation has not reached the server yet. */
  const [recovery, setRecovery] = useState<PendingRecovery | null>(null);
  const [items, setItems] = useState<CartLineInput[]>(saved?.items ?? []);
  const [discount, setDiscount] = useState<DiscountInput | null>(saved?.discount ?? null);
  const [quote, setQuote] = useState<CartQuote | null>(null);
  const [quoting, setQuoting] = useState(!!saved?.items.length || !!boot.pending);
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [sellerId, setSellerId] = useState<number | null>(saved?.sellerId ?? null);
  const [customerOpen, setCustomerOpen] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  /** This operator's finalization left unconfirmed by a refresh (read once, at mount). */
  const [bootAttempt] = useState(() => readAttempt(user?.id));
  const [notice, setNotice] = useState<Notice>(() =>
    !bootAttempt && user && typeof window !== "undefined" && otherOperatorsWithAttempts(storageKeys(), user.id).length
      ? {
          tone: "warning",
          text: "Há uma finalização de outro operador sem confirmação neste navegador. Somente quem a enviou pode conferi-la (ao entrar novamente); confira antes de cobrar de novo o mesmo cliente.",
        }
      : null,
  );
  const [dialog, setDialog] = useState<DialogName>(bootAttempt ? "pending" : null);
  const [pickerId, setPickerId] = useState<number | null>(null);
  const [holding, setHolding] = useState(false);
  /** Manager authorization of the current discount: memory only, single use, 2 minutes. */
  const [authorization, setAuthorization] = useState<{ ref: AuthorizationRef; view: AuthorizationView } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  /** Finalization attempt whose answer is pending/unknown: its key is reused until a definitive answer. */
  const [attempt, setAttempt] = useState<SaleAttempt | null>(null);
  const [sold, setSold] = useState<FinalizeResult | null>(null);
  /** The sold dialog shows a sale recovered after a refresh (it had been recorded before). */
  const [soldRecovered, setSoldRecovered] = useState(false);
  /** Finalization sent before a refresh whose result is not confirmed yet (sessionStorage): blocks a new checkout. */
  const [pendingSale, setPendingSale] = useState<StoredAttempt | null>(bootAttempt);
  const [pendingCheck, setPendingCheck] = useState<PendingCheck>(bootAttempt ? { phase: "checking" } : null);
  const [pendingAck, setPendingAck] = useState(false);
  /** Times (ms) of the NOT_FOUND answers for the current pending attempt. */
  const pendingMisses = useRef<number[]>([]);
  const seq = useRef(0);

  /**
   * Sends the cart to the server and adopts its answer (grouped lines,
   * prices, availability). When `guard` is set and the change creates a stock
   * shortage, the previous cart is kept and the reason shown instead.
   */
  const requote = useCallback(
    async (
      next: CartLineInput[],
      nextDiscount: DiscountInput | null,
      guard?: {
        prevItems: CartLineInput[];
        prevQuote: CartQuote | null;
        label?: string;
      },
    ): Promise<boolean> => {
      const my = ++seq.current;
      const d = next.length ? nextDiscount : null;
      setItems(next);
      setDiscount(d);
      setAuthorization(null);
      if (!next.length) {
        setQuote(null);
        setQuoting(false);
        return true;
      }
      setQuoting(true);
      try {
        const q = await posApi.quote(next, d);
        if (my !== seq.current) return true;
        if (guard) {
          const hadShortage = new Set((guard.prevQuote?.lines ?? []).filter((l) => l.issues.some((i) => i.code === "INSUFFICIENT_STOCK")).map((l) => l.key));
          const created = q.lines.filter((l) => !hadShortage.has(l.key) && l.issues.some((i) => i.code === "INSUFFICIENT_STOCK"));
          if (created.length) {
            setItems(guard.prevItems);
            setQuote(guard.prevQuote);
            const issue = created[0]!.issues.find((i) => i.code === "INSUFFICIENT_STOCK")!;
            setNotice({
              tone: "warning",
              text: `${guard.label ?? created[0]!.name}: ${issue.message}`,
            });
            return false;
          }
        }
        setItems(q.lines.map((l) => l.input));
        setQuote(q);
        return true;
      } catch (err) {
        if (my === seq.current) {
          setNotice({ tone: "error", text: errorMessage(err) });
          if (guard) {
            setItems(guard.prevItems);
            setQuote(guard.prevQuote);
          }
        }
        return false;
      } finally {
        if (my === seq.current) setQuoting(false);
      }
    },
    [],
  );

  // Sellers + cart restored from this tab's session (no personal data is stored).
  useEffect(() => {
    if (!user) return;
    posApi.sellers().then(
      (list) => {
        setSellers(list);
        setSellerId((cur) => (cur !== null && list.some((s) => s.id === cur) ? cur : list.some((s) => s.id === user.id) ? user.id : null));
      },
      (err: unknown) => setNotice({ tone: "error", text: `Vendedores: ${errorMessage(err)}` }),
    );
  }, [user]);

  // Cart restored after a refresh: prices and availability are recomputed by the server.
  // A recovery interrupted by the refresh is replayed first (same key: idempotent).
  const onBoot = useEffectEvent((alive: () => boolean) => {
    const restoreSaved = (note?: Notice) => {
      if (!saved?.items.length) {
        setQuoting(false);
        if (note) setNotice(note);
        return;
      }
      posApi.quote(saved.items, saved.discount).then(
        (q) => {
          if (!alive() || seq.current !== 0) return;
          setItems(q.lines.map((l) => l.input));
          setQuote(q);
          setQuoting(false);
          if (note) setNotice(note);
        },
        (err: unknown) => {
          if (!alive()) return;
          setQuoting(false);
          setNotice({ tone: "error", text: errorMessage(err) });
        },
      );
    };
    const p = boot.pending;
    if (!p) return restoreSaved();
    claim(p).then(
      (r) => {
        if (!alive() || seq.current !== 0) return;
        loadRecovered(p, r, "reaberta");
      },
      async (err: unknown) => {
        if (!alive()) return;
        if (transient(err)) {
          // Server unreachable: keep the pending recovery; the cart (if any) stays as it was.
          if (p.phase === "loaded") setRecovery(p);
          return restoreSaved({
            tone: "warning",
            text: `Sem conexão para confirmar a recuperação da venda #${p.heldSaleId}. Ela será concluída ao colocar em espera ou em "Tentar novamente".`,
          });
        }
        if (p.phase === "loaded" && codeOf(err) === "HELD_SALE_ALREADY_RESOLVED") {
          // Phase 2 had reached the server before the refresh: this tab owns the recovery.
          const ok = await posApi.confirmHeld(p.heldSaleId, p.resumeKey).then(
            (c) => c.status === "RESUMED",
            () => false,
          );
          if (!alive()) return;
          writePending(null);
          if (ok)
            return restoreSaved({
              tone: "info",
              text: `Venda #${p.heldSaleId} recuperada. Informe novamente os dados do cliente, se houver.`,
            });
        }
        writePending(null);
        if (p.phase === "loaded") window.sessionStorage.removeItem(CART_KEY);
        setQuoting(false);
        setNotice({
          tone: "warning",
          text: `Recuperação da venda #${p.heldSaleId} não retomada: ${errorMessage(err)}`,
        });
      },
    );
  });
  useEffect(() => {
    let alive = true;
    onBoot(() => alive);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!items.length) window.sessionStorage.removeItem(CART_KEY);
    else if (user)
      window.sessionStorage.setItem(
        CART_KEY,
        JSON.stringify({
          userId: user.id,
          items,
          discount,
          sellerId,
        } satisfies SavedCart),
      );
  }, [items, discount, sellerId, user]);

  const addToCart = useCallback(
    (line: CartLineInput, label: string) => {
      setNotice(null);
      return requote(addLine(items, line), discount, {
        prevItems: items,
        prevQuote: quote,
        label,
      });
    },
    [items, discount, quote, requote],
  );

  function changeQuantity(key: string, q: number) {
    const current = items.find((i) => lineKey(i) === key);
    if (!current || q < 1) return;
    setNotice(null);
    void requote(setQuantity(items, key, q), discount, q > current.quantity ? { prevItems: items, prevQuote: quote } : undefined);
  }

  function resetSale(opts: { releaseRecovery?: boolean } = {}) {
    // Abandoning a recovered cart whose confirmation is still pending: give the
    // sale back to the waiting list instead of leaving it stuck (best effort).
    if (recovery && opts.releaseRecovery !== false) {
      const r = recovery;
      writePending(null);
      setRecovery(null);
      void withRetry(() => posApi.releaseHeld(r.heldSaleId)).catch(() => undefined);
    }
    setAttempt(null);
    void requote([], null);
    setCustomerName("");
    setCustomerPhone("");
    setCustomerOpen(false);
  }

  // ------------------------------------------------------------- search
  async function onSearchEnter() {
    const code = search.trim();
    if (!code) return;
    if (code.length <= 64) {
      try {
        const r = await posApi.lookup(code);
        if (r.status === "match") {
          if (r.availableStock <= 0) {
            setNotice({
              tone: "warning",
              text: `${r.name} — ${r.color} / ${r.size}: sem estoque disponível.`,
            });
          } else if (await addToCart({ productId: r.productId, variantId: r.variantId, quantity: 1 }, `${r.name} — ${r.color} / ${r.size}`)) {
            setNotice({
              tone: "info",
              text: `Adicionado: ${r.name} — ${r.color} / ${r.size}.`,
            });
          }
          setSearch("");
          searchRef.current?.focus();
          return;
        }
        if (r.status !== "not_found") {
          setNotice({ tone: "warning", text: r.message });
          return;
        }
      } catch (err) {
        setNotice({ tone: "error", text: errorMessage(err) });
        return;
      }
    }
    const list = result?.key === requestKey && query.search === code ? result.data?.items : undefined;
    if (list?.length === 1) setPickerId(list[0]!.id);
  }

  // ---------------------------------------------------------- held sales
  const sellerName = sellers.find((s) => s.id === sellerId)?.name;
  const phoneDigits = normalizePhoneInput(customerPhone);

  async function hold() {
    if (holding) return;
    if (!items.length)
      return setNotice({
        tone: "warning",
        text: "O carrinho está vazio: não há venda para colocar em espera.",
      });
    if (!sellerId)
      return setNotice({
        tone: "warning",
        text: "Selecione o vendedor responsável antes de colocar a venda em espera.",
      });
    if (phoneDigits === null) {
      setCustomerOpen(true);
      return setNotice({
        tone: "warning",
        text: "Telefone do cliente inválido: informe DDD e número.",
      });
    }
    setHolding(true);
    try {
      const h = await posApi.hold({
        items,
        discount,
        sellerId,
        // Consumed by the hold: the recovery will require a new authorization.
        authorization: authorization?.ref ?? null,
        ...(customerName.trim() ? { customerName: customerName.trim() } : {}),
        ...(phoneDigits ? { customerPhone: phoneDigits } : {}),
        // Unconfirmed recovery: closed by the server in the same transaction (no duplicate).
        ...(recovery
          ? {
              resumedFrom: {
                heldSaleId: recovery.heldSaleId,
                resumeKey: recovery.resumeKey,
              },
            }
          : {}),
      });
      if (recovery) {
        writePending(null);
        setRecovery(null);
      }
      resetSale({ releaseRecovery: false });
      setNotice({
        tone: "info",
        text: `Venda #${h.id} colocada em espera (${formatBRL(h.total)}). Novo atendimento iniciado.`,
      });
      searchRef.current?.focus();
    } catch (err) {
      setNotice({ tone: "error", text: errorMessage(err) });
    } finally {
      setHolding(false);
    }
  }

  // Recovery of a held sale, in two phases (see PosHeldSalesService):
  // the key is written to sessionStorage BEFORE the request, so a dropped
  // connection or a refresh replays the very same recovery instead of
  // starting a second one; the confirmation closes it on the server.
  function claim(p: PendingRecovery): Promise<ResumeResult> {
    return withRetry(() => posApi.resumeHeld(p.heldSaleId, p.resumeKey, p.retake));
  }

  function loadRecovered(p: PendingRecovery, r: ResumeResult, how: string) {
    const loaded: PendingRecovery = { ...p, phase: "loaded" };
    writePending(loaded);
    setRecovery(loaded);
    ++seq.current;
    setAuthorization(null);
    setItems(r.items);
    setDiscount(r.discount);
    setQuote(r.quote);
    setQuoting(false);
    setSellerId(r.seller?.id ?? null);
    // A held discount above this operator's limit comes back pending a NEW authorization.
    if (r.pendingDiscount) {
      const p = r.pendingDiscount;
      void requote(r.items, { type: p.type, value: p.value, ...(p.reason ? { reason: p.reason } : {}) });
    }
    // Full customer data lives only in memory (it came from the authorized recovery).
    setCustomerName(r.customerName ?? "");
    setCustomerPhone(r.customerPhone ? formatPhone(r.customerPhone) : "");
    setCustomerOpen(!!(r.customerName || r.customerPhone));
    setNotice(
      r.divergences.length
        ? {
            tone: "warning",
            text: `Venda #${p.heldSaleId} ${how} com ${r.divergences.length} divergência(s): os itens com problema estão destacados no carrinho.`,
          }
        : { tone: "info", text: `Venda #${p.heldSaleId} ${how}.` },
    );
    void confirmRecovery(loaded);
  }

  async function confirmRecovery(p: PendingRecovery) {
    try {
      await withRetry(() => posApi.confirmHeld(p.heldSaleId, p.resumeKey));
      writePending(null);
      setRecovery((cur) => (cur?.resumeKey === p.resumeKey ? null : cur));
    } catch (err) {
      if (transient(err)) {
        setNotice({
          tone: "warning",
          text: `Venda #${p.heldSaleId} carregada, mas a confirmação não chegou ao servidor. Use "Tentar novamente"; ao colocar em espera ela também é concluída.`,
        });
        return;
      }
      // The recovery is no longer this tab's (taken back elsewhere or released by a manager):
      // the cart is emptied so the same attendance never exists twice.
      writePending(null);
      setRecovery(null);
      void requote([], null);
      setCustomerName("");
      setCustomerPhone("");
      setCustomerOpen(false);
      setNotice({
        tone: "error",
        text: `${errorMessage(err)} O carrinho foi esvaziado para não duplicar o atendimento.`,
      });
    }
  }

  async function resumeHeld(id: number, retake = false): Promise<string | null> {
    if (items.length) return "Esvazie o carrinho atual antes de recuperar outra venda.";
    if (!user) return null;
    const stored = pendingFor(readStored(RECOVERY_KEY), user.id);
    // Retrying the same sale reuses its key: the server answers with the same recovery.
    const p: PendingRecovery =
      stored && stored.heldSaleId === id && !retake
        ? stored
        : {
            userId: user.id,
            heldSaleId: id,
            resumeKey: newOperationKey(),
            retake,
            phase: "claiming",
          };
    writePending(p);
    try {
      loadRecovered(p, await claim(p), retake ? "retomada" : "recuperada");
      return null;
    } catch (err) {
      if (transient(err)) return "Sem conexão com o servidor. Tente novamente: a mesma recuperação será repetida com segurança, sem duplicar o atendimento.";
      writePending(null);
      return errorMessage(err);
    }
  }

  async function releaseHeld(id: number): Promise<string | null> {
    try {
      await withRetry(() => posApi.releaseHeld(id));
      if (recovery?.heldSaleId === id) {
        writePending(null);
        setRecovery(null);
      }
      return null;
    } catch (err) {
      return errorMessage(err);
    }
  }

  async function applyDiscount(d: DiscountInput): Promise<string | null> {
    if (!items.length) return "Adicione itens antes de aplicar desconto.";
    try {
      const q = await posApi.quote(items, d);
      const needsAuthorization = q.discount?.error?.code === "DISCOUNT_REQUIRES_AUTHORIZATION";
      if (q.discount?.error && !needsAuthorization) return q.discount.error.message;
      ++seq.current;
      setAuthorization(null);
      setDiscount(d);
      setQuote(q);
      setItems(q.lines.map((l) => l.input));
      if (needsAuthorization) {
        if (!sellerId) setNotice({ tone: "warning", text: "Selecione o vendedor e depois solicite a autorização do desconto." });
        // Opened after the discount dialog closes.
        else setTimeout(() => setDialog("authorize"), 0);
      }
      return null;
    } catch (err) {
      return errorMessage(err);
    }
  }

  function onAuthorized(g: AuthorizationGrant) {
    ++seq.current;
    setAuthorization({ ref: { id: g.authorization.id, token: g.token }, view: g.authorization });
    setQuote(g.quote);
    setNow(Date.now());
    setDialog(null);
    setNotice({ tone: "info", text: `Desconto autorizado por ${g.authorization.authorizer.name}. Finalize em até 2 minutos.` });
  }

  // Authorization countdown; expired → dropped (the discount returns to "pending authorization").
  const authExpires = authorization?.view.expiresAt;
  const onAuthExpired = useEffectEvent(() => {
    if (attempt) return; // an attempt in flight keeps its own copy (the server decides)
    void requote(items, discount);
    setNotice({ tone: "warning", text: "A autorização do desconto expirou. Solicite uma nova autorização para manter o desconto." });
  });
  useEffect(() => {
    if (!authExpires) return;
    const t = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (secondsLeft(authExpires, at) === 0) {
        clearInterval(t);
        onAuthExpired();
      }
    }, 1000);
    return () => clearInterval(t);
  }, [authExpires]);
  const authSeconds = authExpires ? secondsLeft(authExpires, now) : 0;

  // ----------------------------------------------------------- finalize
  const cashSessionId = cash.data?.open ? cash.data.session.id : null;
  const pendingAuthorization = !!quote?.discount?.error && quote.discount.error.code === "DISCOUNT_REQUIRES_AUTHORIZATION";

  function openCheckout() {
    if (!items.length && !pendingSale) return;
    setNotice(null);
    if (attempt) {
      // Unknown result: only the SAME sale can be resent — while its cash session is still the open one.
      if (quote && sellerId && cashSessionId === attempt.body.cashSessionId) return setDialog("finalize");
      // Cash closed (or changed) since: never a resend; ask the server what happened, read only.
      if (user) {
        const kept = readAttempt(user.id);
        const stored = kept?.key === attempt.body.idempotencyKey ? kept : storedAttemptFor(attempt.body, user.id);
        writeAttempt(user.id, stored);
        setAttempt(null);
        pendingMisses.current = [];
        setPendingSale(stored);
        setDialog("pending");
        recheckPending(stored);
      }
      return;
    }
    if (pendingSale) {
      // A finalization sent before the refresh is still unconfirmed: never a second charge before checking it.
      setDialog("pending");
      if (pendingCheck?.phase !== "checking") recheckPending(pendingSale);
      return;
    }
    if (recovery) return setNotice({ tone: "warning", text: `Aguarde a confirmação da recuperação da venda #${recovery.heldSaleId} (use "Tentar novamente") antes de finalizar.` });
    if (quoting || !quote) return setNotice({ tone: "info", text: "Aguarde o cálculo do carrinho." });
    if (!cash.data) return setNotice({ tone: "warning", text: "Verificando o caixa… tente novamente em instantes." });
    if (!cashSessionId) {
      cash.reload();
      return setNotice({ tone: "warning", text: "O caixa está fechado. Abra o caixa (indicador no topo do PDV) para finalizar: o carrinho é mantido." });
    }
    if (!sellerId) return setNotice({ tone: "warning", text: "Selecione o vendedor responsável pela venda." });
    if (phoneDigits === null) {
      setCustomerOpen(true);
      return setNotice({ tone: "warning", text: "Telefone do cliente inválido: informe DDD e número, ou remova a identificação." });
    }
    if (pendingAuthorization) return setDialog("authorize");
    if (quote.discount?.error) return setNotice({ tone: "warning", text: `Desconto não aplicado: ${quote.discount.error.message} Ajuste ou remova o desconto.` });
    if (!quote.valid) return setNotice({ tone: "warning", text: "Resolva as pendências destacadas no carrinho antes de finalizar." });
    setDialog("finalize");
  }

  /**
   * Every change of the in-flight attempt goes through here, synchronously:
   * the record is written to sessionStorage BEFORE the request leaves and
   * removed only on a definitive answer (sale confirmed, or refused with
   * nothing recorded). "unknown" keeps it, for the recovery after a refresh
   * or a new sign-in (expired session).
   */
  function trackAttempt(a: SaleAttempt | null) {
    if (user) writeAttempt(user.id, a ? storedAttemptFor(a.body, user.id) : null);
    setAttempt(a);
  }

  /**
   * Asks the server what happened to the stored attempt (read only; never
   * resends or charges). State changes only after the answer arrives.
   */
  function verifyPending(p: StoredAttempt, alive: () => boolean = () => true, tries = 0) {
    posApi.saleAttempt(p.key).then(
      (lookup) => {
        if (!alive()) return;
        if (lookup.status === "IN_PROGRESS" && tries < 4) {
          // Still running on the server: never read as "not recorded"; ask again shortly.
          setTimeout(() => alive() && verifyPending(p, alive, tries + 1), 2000);
          return;
        }
        if (lookup.status === "COMPLETED") {
          if (user) writeAttempt(user.id, null);
          pendingMisses.current = [];
          setPendingSale(null);
          setPendingCheck(null);
          setPendingAck(false);
          onSold({ sale: lookup.sale, change: lookup.change, replayed: true }, true);
          return;
        }
        if (lookup.status === "NOT_FOUND") {
          // Not an absolute guarantee (a request may still be in transit): confirm again later before allowing to close.
          const t = Date.now();
          pendingMisses.current = [...pendingMisses.current, t];
          const gate = closeGate(p, pendingMisses.current, t);
          setPendingCheck({ phase: "answer", lookup, gate });
          if (!gate.allowed) setTimeout(() => alive() && verifyPending(p, alive), gate.waitMs);
          return;
        }
        setPendingCheck({ phase: "answer", lookup });
      },
      (err: unknown) => {
        // No definitive answer: the record and the block stay.
        if (alive()) setPendingCheck({ phase: "error", message: errorMessage(err), forbidden: codeOf(err) === "SALE_ATTEMPT_FORBIDDEN" });
      },
    );
  }
  function recheckPending(p: StoredAttempt) {
    setPendingCheck({ phase: "checking" });
    verifyPending(p);
  }

  /** NOT_FOUND acknowledged by the operator (external receipts checked): the pending state ends; the cart stays. */
  function closePending() {
    if (pendingCheck?.phase === "answer" && pendingCheck.gate && !pendingCheck.gate.allowed) return;
    if (user) writeAttempt(user.id, null);
    pendingMisses.current = [];
    setPendingSale(null);
    setPendingCheck(null);
    setPendingAck(false);
    setDialog(null);
    setNotice({ tone: "info", text: "Pendência encerrada. O carrinho foi mantido: revise os itens e os pagamentos antes de finalizar novamente." });
  }

  // After a refresh: this operator's unconfirmed finalization is verified first
  // (dialog already open, see `bootAttempt`); other operators' are only reported.
  const onAttemptBoot = useEffectEvent((alive: () => boolean) => {
    if (bootAttempt) verifyPending(bootAttempt, alive);
  });
  useEffect(() => {
    let alive = true;
    onAttemptBoot(() => alive);
    return () => {
      alive = false;
    };
  }, []);

  function onSold(r: FinalizeResult, recovered = false) {
    if (recovery) {
      writePending(null);
      setRecovery(null);
    }
    setSoldRecovered(recovered);
    setSold(r);
    setDialog("sold");
    resetSale({ releaseRecovery: false });
    setNotice(null);
    cash.reload();
    setQuery((q) => ({ ...q })); // refresh availability
  }

  // ------------------------------------------------------------ shortcuts
  function openDiscount() {
    if (!items.length)
      return setNotice({
        tone: "warning",
        text: "Adicione itens antes de aplicar desconto.",
      });
    setDialog("discount");
  }

  const onShortcut = useEffectEvent((s: Shortcut) => {
    if (s === "search") {
      searchRef.current?.focus();
      searchRef.current?.select();
    } else if (s === "hold") void hold();
    else if (s === "held") setDialog("held");
    else openDiscount();
    // (F2/F4/F6/F8 unchanged; finalization stays on its button, with an explicit confirmation.)
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = shortcutFor(e);
      if (!s) return;
      e.preventDefault();
      // Shortcuts are inactive while a modal is open (Esc closes it first).
      if (document.querySelector("dialog[open]")) return;
      onShortcut(s);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  if (!user) return null;

  const data = result?.data;
  const loadingProducts = !result || result.key !== requestKey;
  const lines = quote?.lines ?? [];
  const hasItems = items.length > 0;

  return (
    <div className="-mx-4 -my-5 flex flex-col lg:-mx-6 lg:-my-6 lg:h-[calc(100dvh-3.5rem)] lg:flex-row">
      {/* ------------------------------------------------ products */}
      <section aria-label="Produtos" className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="shrink-0 space-y-2 border-b border-slate-200 bg-white px-4 py-3">
          <div className="flex items-center gap-2">
            <h1 className="shrink-0 text-base font-semibold text-slate-900">PDV</h1>
            <CashIndicator cash={cash.data} error={cash.error} onChanged={cash.reload} />
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
              <input
                ref={searchRef}
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value.slice(0, 120))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void onSearchEnter();
                  }
                  if (e.key === "Escape" && search) {
                    e.preventDefault();
                    setSearch("");
                  }
                }}
                placeholder="Nome, SKU ou código de barras — Enter adiciona pelo código"
                aria-label="Pesquisar produto (F2)"
                autoComplete="off"
                className="h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-16 text-sm shadow-sm placeholder:text-slate-400 focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
              />
              <span className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1 text-slate-400">
                <ScanBarcode className="size-4" aria-hidden />
                <Kbd>F2</Kbd>
              </span>
            </div>
          </div>
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5" role="group" aria-label="Categorias">
            {[{ id: null as number | null, name: "Todas" }, ...categories].map((c) => (
              <button
                key={c.id ?? "all"}
                type="button"
                aria-pressed={query.categoryId === c.id}
                onClick={() => setQuery((q) => ({ ...q, categoryId: c.id, page: 1 }))}
                className={`h-7 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors ${
                  query.categoryId === c.id ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                {c.name}
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-64 flex-1 overflow-y-auto p-3 lg:min-h-0" aria-busy={loadingProducts}>
          {result?.error && (
            <div className="mb-3">
              <Alert>{result.error}</Alert>
            </div>
          )}
          {!data && loadingProducts ? (
            <Spinner label="Carregando produtos…" />
          ) : data && !data.items.length ? (
            <EmptyState icon={Search} title="Nenhum produto encontrado" description="Confira o nome, SKU ou código de barras, ou escolha outra categoria." />
          ) : (
            <div className={`grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-6 ${loadingProducts ? "opacity-60" : ""}`}>
              {data?.items.map((p) => (
                <ProductCard key={p.id} p={p} onPick={(x) => setPickerId(x.id)} />
              ))}
            </div>
          )}
        </div>
        {data && data.totalPages > 1 && (
          <div className="flex shrink-0 items-center justify-between border-t border-slate-200 bg-white px-4 py-1.5 text-xs text-slate-600">
            <span>{data.total} produtos</span>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                className="h-7 px-2 text-xs"
                disabled={query.page <= 1 || loadingProducts}
                onClick={() => setQuery((q) => ({ ...q, page: q.page - 1 }))}
              >
                Anterior
              </Button>
              <span>
                {data.page} / {data.totalPages}
              </span>
              <Button
                variant="secondary"
                className="h-7 px-2 text-xs"
                disabled={query.page >= data.totalPages || loadingProducts}
                onClick={() => setQuery((q) => ({ ...q, page: q.page + 1 }))}
              >
                Próxima
              </Button>
            </div>
          </div>
        )}
      </section>

      {/* ---------------------------------------------------- cart */}
      <aside
        aria-label="Carrinho"
        className="flex min-h-0 w-full shrink-0 flex-col border-t border-slate-200 bg-white lg:w-[360px] lg:border-l lg:border-t-0 xl:w-[400px] 2xl:w-[440px]"
      >
        <div className="shrink-0 space-y-2 border-b border-slate-200 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <label htmlFor="pos-seller" className="shrink-0 text-xs font-medium text-slate-600">
              Vendedor
            </label>
            <select
              id="pos-seller"
              value={sellerId ?? ""}
              onChange={(e) => {
                setSellerId(e.target.value ? Number(e.target.value) : null);
                // The authorization is bound to the seller: a new one is needed.
                if (authorization) void requote(items, discount);
              }}
              className="h-8 min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
            >
              <option value="">Selecione…</option>
              {sellers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.id === user.id ? " (você)" : ""}
                </option>
              ))}
            </select>
          </div>
          <p className="text-[11px] text-slate-500">
            Operador do caixa: <strong className="font-medium text-slate-700">{user.name}</strong>
            {sellerName && sellerId !== user.id ? ` · atendimento de ${sellerName}` : ""}
          </p>
          {customerOpen ? (
            <div className="grid grid-cols-[1fr_9.5rem_auto] items-center gap-1.5">
              <input
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value.slice(0, 120))}
                placeholder="Nome do cliente"
                aria-label="Nome do cliente (opcional)"
                className="h-8 min-w-0 rounded-md border border-slate-300 px-2 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
              />
              <input
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value.slice(0, 20))}
                placeholder="Telefone"
                inputMode="tel"
                aria-label="Telefone do cliente (opcional)"
                aria-invalid={phoneDigits === null || undefined}
                className={`h-8 min-w-0 rounded-md border px-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-600/20 ${phoneDigits === null ? "border-red-500" : "border-slate-300 focus:border-indigo-600"}`}
              />
              <button
                type="button"
                onClick={() => {
                  setCustomerOpen(false);
                  setCustomerName("");
                  setCustomerPhone("");
                }}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Remover identificação do cliente"
              >
                <X className="size-4" aria-hidden />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setCustomerOpen(true)}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-700 hover:underline"
            >
              <UserRound className="size-3.5" aria-hidden /> Identificar cliente (opcional)
            </button>
          )}
        </div>

        <div className="min-h-40 flex-1 overflow-y-auto lg:min-h-0" aria-live="polite" aria-busy={quoting}>
          {!hasItems ? (
            <EmptyState icon={ShoppingCart} title="Carrinho vazio" description="Pesquise ou leia o código de barras para adicionar produtos." />
          ) : (
            <ul className="divide-y divide-slate-100">
              {lines.map((l) => (
                <CartLine key={l.key} line={l} disabled={quoting} onQuantity={changeQuantity} onRemove={(k) => void requote(removeLine(items, k), discount)} />
              ))}
              {!lines.length && (
                <li className="p-3">
                  <Spinner label="Calculando…" />
                </li>
              )}
            </ul>
          )}
        </div>

        <div className="shrink-0 border-t border-slate-200 bg-slate-50 px-3 py-2">
          {recovery && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-900">
              <span>Recuperação da venda #{recovery.heldSaleId} aguardando confirmação do servidor.</span>
              <button type="button" className="shrink-0 font-semibold underline" onClick={() => void confirmRecovery(recovery)}>
                Tentar novamente
              </button>
            </div>
          )}
          {notice && (
            <div className="mb-2 flex items-start gap-1">
              <div className="min-w-0 flex-1">
                <Alert tone={notice.tone}>{notice.text}</Alert>
              </div>
              <button type="button" onClick={() => setNotice(null)} className="rounded p-1 text-slate-400 hover:text-slate-700" aria-label="Fechar aviso">
                <X className="size-3.5" aria-hidden />
              </button>
            </div>
          )}
          <dl className="space-y-0.5 text-sm">
            <div className="flex justify-between text-slate-600">
              <dt>Subtotal · {quote?.pieceCount ?? 0} peça(s)</dt>
              <dd className="tabular-nums">{formatBRL(quote?.subtotal ?? "0.00")}</dd>
            </div>
            {discount && quote?.discount && !quote.discount.error && (
              <div className="flex justify-between text-emerald-700">
                <dt>Desconto {discount.type === "PERCENT" ? `(${discount.value.replace(".", ",")}%)` : `(${quote.discount.percent.replace(".", ",")}%)`}</dt>
                <dd className="tabular-nums">− {formatBRL(quote.discount.amount)}</dd>
              </div>
            )}
            {authorization && authSeconds > 0 && (
              <p className="flex items-center gap-1 text-xs text-emerald-800">
                <ShieldCheck className="size-3.5" aria-hidden /> Autorizado por {authorization.view.authorizer.name} · expira em {Math.floor(authSeconds / 60)}:
                {String(authSeconds % 60).padStart(2, "0")}
              </p>
            )}
            {pendingAuthorization ? (
              <p className="flex items-center justify-between gap-2 text-xs text-amber-800">
                <span>Desconto de {formatBRL(quote!.discount!.requestedAmount)} aguardando autorização.</span>
                <button type="button" className="shrink-0 font-semibold underline" onClick={() => (sellerId ? setDialog("authorize") : setNotice({ tone: "warning", text: "Selecione o vendedor antes." }))}>
                  Autorizar
                </button>
              </p>
            ) : (
              quote?.discount?.error && <p className="text-xs text-red-700">Desconto não aplicado: {quote.discount.error.message}</p>
            )}
            <div className="flex items-baseline justify-between pt-0.5">
              <dt className="text-sm font-semibold text-slate-900">Total</dt>
              <dd className="text-2xl font-bold tabular-nums text-slate-900">{formatBRL(quote?.total ?? "0.00")}</dd>
            </div>
          </dl>

          <div className="mt-2 grid grid-cols-3 gap-1.5">
            <Button
              variant="secondary"
              className="h-9 px-2 text-xs"
              onClick={() => void hold()}
              loading={holding}
              disabled={!hasItems}
              title="Colocar venda em espera (F4)"
            >
              <PauseCircle className="size-4" aria-hidden /> Espera <Kbd>F4</Kbd>
            </Button>
            <Button variant="secondary" className="h-9 px-2 text-xs" onClick={() => setDialog("held")} title="Vendas em espera (F6)">
              <ListRestart className="size-4" aria-hidden /> Em espera <Kbd>F6</Kbd>
            </Button>
            <Button variant="secondary" className="h-9 px-2 text-xs" onClick={openDiscount} disabled={!hasItems} title="Desconto (F8)">
              <BadgePercent className="size-4" aria-hidden /> Desconto <Kbd>F8</Kbd>
            </Button>
          </div>
          <div className="mt-1.5 flex gap-1.5">
            <Button variant="ghost" className="h-11 px-3 text-red-700" onClick={() => setDialog("clear")} disabled={!hasItems || !!attempt} aria-label="Limpar carrinho" title={attempt ? "Há uma venda com resultado pendente: verifique-a antes" : undefined}>
              <Trash2 className="size-4" aria-hidden />
            </Button>
            <Button className="h-11 flex-1 text-base" onClick={openCheckout} disabled={(!hasItems && !pendingSale) || holding}>
              <CreditCard className="size-5" aria-hidden /> {attempt || pendingSale ? "Venda pendente: verificar" : "Finalizar venda"}
            </Button>
          </div>
        </div>
      </aside>

      <ProductPicker productId={pickerId} onClose={() => setPickerId(null)} onAdd={addToCart} />
      {dialog === "discount" && quote && (
        <DiscountDialog
          open
          current={discount}
          subtotal={quote.subtotal}
          limitPercent={quote.discountLimitPercent}
          onClose={() => setDialog(null)}
          onApply={applyDiscount}
          onRemove={() => void requote(items, null)}
        />
      )}
      <HeldSalesDialog
        open={dialog === "held"}
        cartHasItems={hasItems}
        userId={user.id}
        canRelease={user.role === "OWNER" || user.role === "MANAGER"}
        onClose={() => setDialog(null)}
        onResume={resumeHeld}
        onRelease={releaseHeld}
      />
      <ConfirmDialog
        open={dialog === "clear"}
        title="Limpar carrinho?"
        description="Todos os itens, o desconto e a identificação do cliente deste atendimento serão removidos. O estoque não é alterado."
        confirmLabel="Limpar carrinho"
        onConfirm={() => {
          resetSale();
          setDialog(null);
          setNotice(null);
        }}
        onClose={() => setDialog(null)}
      />
      {dialog === "authorize" && quote?.discount && discount && (
        <AuthorizationDialog
          open
          items={items}
          discount={discount}
          sellerId={sellerId}
          requestedAmount={quote.discount.requestedAmount}
          requiredRole={quote.discount.requiredRole}
          onClose={() => setDialog(null)}
          onGranted={onAuthorized}
        />
      )}
      {dialog === "finalize" && quote && cashSessionId && sellerId && (
        <CheckoutDialog
          key={quote.fingerprint}
          open
          quote={quote}
          items={items}
          discount={discount}
          authorization={authorization?.ref ?? null}
          sellerId={sellerId}
          sellerName={sellerName ?? ""}
          operatorName={user.name}
          customerName={customerOpen && customerName.trim() ? customerName.trim() : undefined}
          customerPhone={customerOpen && phoneDigits ? phoneDigits : undefined}
          cashSessionId={attempt?.body.cashSessionId ?? cashSessionId}
          attempt={attempt}
          onAttempt={trackAttempt}
          onClose={() => setDialog(null)}
          onSuccess={onSold}
          onCashChanged={cash.reload}
          onReview={(q, message, rec) => {
            setDialog(null);
            if (q) {
              ++seq.current;
              setAuthorization(null);
              setQuote(q);
              setItems(q.lines.map((l) => l.input));
            } else void requote(items, discount);
            setNotice({
              tone: rec ? "error" : "warning",
              text: `${message}${rec ? ` ${rec.message}` : ""} Revise o carrinho antes de finalizar novamente.`,
            });
          }}
        />
      )}
      <Dialog
        open={dialog === "pending" && !!pendingSale}
        onClose={() => setDialog(null)}
        size="sm"
        title="Venda pendente de confirmação"
        footer={
          <>
            <Button variant="secondary" onClick={() => setDialog(null)}>
              Fechar
            </Button>
            {pendingSale && pendingCheck?.phase !== "checking" && !(pendingCheck?.phase === "answer" && pendingCheck.lookup.status === "NOT_FOUND") && !(pendingCheck?.phase === "error" && pendingCheck.forbidden) && (
              <Button onClick={() => recheckPending(pendingSale)}>Consultar novamente</Button>
            )}
            {pendingSale && ((pendingCheck?.phase === "answer" && pendingCheck.lookup.status === "NOT_FOUND") || (pendingCheck?.phase === "error" && pendingCheck.forbidden)) && (
              <Button
                onClick={closePending}
                disabled={(pendingSale.electronic.length > 0 && !pendingAck) || (pendingCheck.phase === "answer" && !!pendingCheck.gate && !pendingCheck.gate.allowed)}
              >
                Encerrar pendência
              </Button>
            )}
          </>
        }
      >
        {pendingSale && (
          <div className="space-y-3 text-sm text-slate-700">
            <p>
              Uma finalização de {formatBRL(pendingSale.total)} foi enviada e o resultado não foi confirmado. <strong>Não cobre novamente</strong>{" "}
              antes desta conferência.
            </p>
            {(!pendingCheck || pendingCheck.phase === "checking") && (
              <p className="flex items-center gap-2 text-slate-600">
                <Spinner /> Consultando o servidor…
              </p>
            )}
            {pendingCheck?.phase === "answer" && pendingCheck.lookup.status === "IN_PROGRESS" && <Alert tone="warning">{pendingCheck.lookup.message} Não cobre novamente enquanto isso.</Alert>}
            {pendingCheck?.phase === "answer" && pendingCheck.lookup.status === "NOT_FOUND" && (
              <Alert tone={pendingSale.electronic.length ? "error" : "warning"}>{notFoundMessage(pendingSale, cashSessionId)}</Alert>
            )}
            {pendingCheck?.phase === "answer" && pendingCheck.gate && !pendingCheck.gate.allowed && (
              <p className="flex items-center gap-2 text-slate-600">
                <Spinner /> {pendingCheck.gate.message}
              </p>
            )}
            <p className="text-xs text-slate-500">
              Este registro fica apenas nesta aba: fechar a aba ou o navegador o apaga. Se isso acontecer, confira a venda em Vendas antes de cobrar novamente.
            </p>
            {pendingCheck?.phase === "error" && (
              <Alert tone="error">
                {pendingCheck.forbidden ? pendingCheck.message : `Não foi possível confirmar o resultado: ${pendingCheck.message} A venda pode ter sido registrada — confira de novo antes de cobrar.`}
              </Alert>
            )}
            {pendingSale.electronic.length > 0 && ((pendingCheck?.phase === "answer" && pendingCheck.lookup.status === "NOT_FOUND") || (pendingCheck?.phase === "error" && pendingCheck.forbidden)) && (
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5 size-4" checked={pendingAck} onChange={(e) => setPendingAck(e.target.checked)} />
                <span>Conferi no aplicativo do banco ou na maquininha os recebimentos eletrônicos desta tentativa.</span>
              </label>
            )}
          </div>
        )}
      </Dialog>
      <Dialog
        open={dialog === "sold" && !!sold}
        onClose={() => {
          setDialog(null);
          setSold(null);
          searchRef.current?.focus();
        }}
        size="sm"
        title={sold ? `Venda #${sold.sale.number} concluída` : "Venda concluída"}
        footer={
          <>
            {sold && (
              <Link href={`/admin/vendas?venda=${sold.sale.id}`} className="mr-auto text-sm font-medium text-indigo-700 hover:underline">
                Ver detalhes
              </Link>
            )}
            <Button
              autoFocus
              onClick={() => {
                setDialog(null);
                setSold(null);
                searchRef.current?.focus();
              }}
            >
              Nova venda
            </Button>
          </>
        }
      >
        {sold && (
          <div className="space-y-3 text-sm text-slate-700">
            <p className="flex items-center gap-2 text-emerald-800">
              <CheckCircle2 className="size-5" aria-hidden />{" "}
              {soldRecovered
                ? "Venda recuperada: ela já estava registrada. Não cobre novamente."
                : sold.replayed
                  ? "Esta venda já estava registrada (reenvio seguro)."
                  : "Pagamento, estoque e caixa registrados."}
            </p>
            {soldRecovered && sold.sale.cashSessionId !== cashSessionId && <p className="text-xs text-slate-500">Registrada no caixa #{sold.sale.cashSessionId}.</p>}
            <dl className="space-y-1">
              <div className="flex justify-between">
                <dt>Total</dt>
                <dd className="font-semibold tabular-nums">{formatBRL(sold.sale.total)}</dd>
              </div>
              <div className={`flex items-baseline justify-between rounded-md px-2 py-2 ${sold.change !== "0.00" ? "bg-emerald-100 text-emerald-900" : "bg-slate-50"}`}>
                <dt className="font-semibold">Troco</dt>
                <dd className="text-2xl font-bold tabular-nums">{formatBRL(sold.change)}</dd>
              </div>
            </dl>
          </div>
        )}
      </Dialog>
    </div>
  );
}
