"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Receipt, ShieldCheck } from "lucide-react";
import { useAuth } from "../AuthProvider";
import { roleLabel } from "../../../lib/auth";
import { errorMessage } from "../../../lib/errors";
import { formatBRL } from "../../../lib/money";
import { posApi, type PosSale, type SalePage, type SaleQuery, type Seller } from "../../../lib/pos";
import { applySaleFilters, EMPTY_SALE_FILTERS, patchSearch, SALE_METHODS, saleFiltersFrom, saleQueryFrom, type SaleFilterForm } from "../../../lib/pos-sales-filters";
import { METHOD_LABEL, PIX_END_TO_END_ID, type PaymentMethod } from "../../../lib/pos-payments";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Badge, Card, EmptyState, PageHeader, Pagination } from "../ui/Misc";
import { Alert, Spinner } from "../ui/States";

const DATE_TIME = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Bahia" });
const dt = (iso: string) => DATE_TIME.format(new Date(iso));
const methodText = (m: string) => (m === "NONE" ? "Sem pagamento (100%)" : (METHOD_LABEL[m as PaymentMethod] ?? m));
const inputCls = "h-9 rounded-md border border-slate-300 bg-white px-2 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20";

/**
 * PDV sales history. OWNER/MANAGER: every sale, with filters and the total of
 * the filtered period. SELLER: only the sales they operated or that are
 * attributed to them, without global totals (the API applies the same scope).
 * No costs or margins are ever sent. Data is ready for a future receipt.
 */
export function SalesPage() {
  const { state } = useAuth();
  const user = state.status === "authenticated" ? state.user : null;
  const managers = user?.role === "OWNER" || user?.role === "MANAGER";
  const params = useSearchParams();
  const saleId = Number(params.get("venda")) || null;
  const key = JSON.stringify(saleQueryFrom(params));
  const filters = saleFiltersFrom(params);
  const filtersKey = JSON.stringify(filters);

  // What is being typed. It follows the URL whenever the filters in effect change (reload, link, back button).
  const [draft, setDraft] = useState({ from: filtersKey, form: filters });
  if (draft.from !== filtersKey) setDraft({ from: filtersKey, form: filters });
  const form = draft.form;
  const setField = (name: keyof SaleFilterForm, value: string) => setDraft((d) => ({ ...d, form: { ...d.form, [name]: value } }));

  const [reload, setReload] = useState(0);
  const [clears, setClears] = useState(0);
  const [result, setResult] = useState<{ key: string; reload: number; data?: SalePage; error?: string } | null>(null);
  const [sellers, setSellers] = useState<Seller[]>([]);

  /**
   * Only the query string changes, so the native History API is used (Next keeps useSearchParams in sync).
   * Not router.replace: after opening or reloading the page with filters, Next 16.2 could take that address as
   * the canonical one of the route and silently send every later replace back to it (see the route's page.tsx).
   * Reads location, not `params`, so that quick consecutive clicks never start from an old address.
   */
  function goTo(search: string) {
    if (search === window.location.search) return false;
    window.history.replaceState(null, "", `${window.location.pathname}${search}`);
    return true;
  }
  const navigate = (patch: Record<string, string | number | null>) => goTo(patchSearch(window.location.search, patch));

  function search(next: SaleFilterForm) {
    // Same filters: the address does not change, but the user asked for a fresh list.
    if (!goTo(applySaleFilters(window.location.search, next))) setReload((n) => n + 1);
  }

  function clearFilters() {
    setDraft((d) => ({ ...d, form: EMPTY_SALE_FILTERS }));
    setClears((n) => n + 1);
    search(EMPTY_SALE_FILTERS);
  }

  useEffect(() => {
    let alive = true; // answers of earlier searches are discarded
    posApi.sales(JSON.parse(key) as SaleQuery).then(
      (data) => alive && setResult({ key, reload, data }),
      // On failure, never leave the list and total of other filters on screen.
      (err: unknown) => alive && setResult((prev) => ({ key, reload, data: prev?.key === key ? prev.data : undefined, error: errorMessage(err) })),
    );
    return () => {
      alive = false;
    };
  }, [key, reload]);

  useEffect(() => {
    if (!managers) return;
    posApi.sellers().then(setSellers, () => setSellers([]));
  }, [managers]);

  if (!user) return null;
  const data = result?.data;
  const loading = !result || result.key !== key || result.reload !== reload;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Vendas do PDV"
        description={managers ? "Todas as vendas presenciais, com pagamentos, descontos e autorizações." : "Vendas que você operou ou que foram atribuídas a você."}
      />
      <Card>
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            search(form);
          }}
        >
          <label className="text-xs font-medium text-slate-600">
            De
            <input key={clears} type="date" name="de" value={form.de} onChange={(e) => setField("de", e.target.value)} className={`${inputCls} mt-1 block`} />
          </label>
          <label className="text-xs font-medium text-slate-600">
            Até
            <input key={clears} type="date" name="ate" value={form.ate} onChange={(e) => setField("ate", e.target.value)} className={`${inputCls} mt-1 block`} />
          </label>
          <label className="text-xs font-medium text-slate-600">
            Forma de pagamento
            <select name="forma" value={form.forma} onChange={(e) => setField("forma", e.target.value)} className={`${inputCls} mt-1 block`}>
              <option value="">Todas</option>
              {SALE_METHODS.map((m) => (
                <option key={m} value={m}>
                  {methodText(m)}
                </option>
              ))}
            </select>
          </label>
          {managers && (
            <>
              <label className="text-xs font-medium text-slate-600">
                Vendedor
                <select name="vendedor" value={form.vendedor} onChange={(e) => setField("vendedor", e.target.value)} className={`${inputCls} mt-1 block`}>
                  <option value="">Todos</option>
                  <MissingSeller id={form.vendedor} sellers={sellers} />
                  {sellers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs font-medium text-slate-600">
                Operador
                <select name="operador" value={form.operador} onChange={(e) => setField("operador", e.target.value)} className={`${inputCls} mt-1 block`}>
                  <option value="">Todos</option>
                  <MissingSeller id={form.operador} sellers={sellers} />
                  {sellers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
          <div className="flex gap-2">
            <Button type="submit" variant="secondary" className="h-9">
              Filtrar
            </Button>
            <Button variant="ghost" className="h-9" onClick={clearFilters}>
              Limpar filtros
            </Button>
          </div>
        </form>
      </Card>

      {result?.error && <Alert>{result.error}</Alert>}
      {!data && loading ? (
        <Spinner label="Carregando vendas…" />
      ) : data && !data.items.length ? (
        <EmptyState icon={Receipt} title="Nenhuma venda encontrada" description="Ajuste o período ou os filtros." />
      ) : data ? (
        <Card>
          {data.totalSold !== undefined && (
            <p className="mb-3 text-sm text-slate-600">
              {data.total} venda(s) · total vendido <strong className="tabular-nums text-slate-900">{formatBRL(data.totalSold)}</strong>
            </p>
          )}
          <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
            <table className="w-full min-w-[720px] text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-2">Nº</th>
                  <th className="px-3 py-2">Data</th>
                  <th className="px-3 py-2">Vendedor</th>
                  <th className="px-3 py-2">Operador</th>
                  <th className="px-3 py-2">Cliente</th>
                  <th className="px-3 py-2">Pagamento</th>
                  <th className="px-3 py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((s) => (
                  <tr key={s.id} className="cursor-pointer hover:bg-slate-50" onClick={() => navigate({ venda: s.id })}>
                    <td className="px-3 py-2 font-medium">
                      <button type="button" className="text-indigo-700 hover:underline" onClick={() => navigate({ venda: s.id })}>
                        #{s.number}
                      </button>
                    </td>
                    <td className="px-3 py-2 tabular-nums">{dt(s.completedAt)}</td>
                    <td className="px-3 py-2">{s.seller.name}</td>
                    <td className="px-3 py-2">{s.operator.name}</td>
                    <td className="px-3 py-2">{s.customerName ?? <span className="text-slate-400">Não identificado</span>}</td>
                    <td className="px-3 py-2">
                      {s.fullyDiscounted ? <Badge tone="amber">Desconto 100%</Badge> : s.methods.map(methodText).join(" + ")}
                    </td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums">{formatBRL(s.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3">
            <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={(p) => navigate({ pagina: p })} disabled={loading} />
          </div>
        </Card>
      ) : null}

      {saleId && <SaleDetailDialog id={saleId} managers={managers} onClose={() => navigate({ venda: null })} />}
    </div>
  );
}

/** Keeps an active filter visible while the names load, or when that person is not in the list. */
function MissingSeller({ id, sellers }: { id: string; sellers: Seller[] }) {
  if (!id || sellers.some((s) => String(s.id) === id)) return null;
  return <option value={id}>Funcionário #{id}</option>;
}

function SaleDetailDialog({ id, managers, onClose }: { id: number; managers: boolean; onClose: () => void }) {
  const [res, setRes] = useState<{ id: number; sale?: PosSale; error?: string } | null>(null);
  useEffect(() => {
    let alive = true;
    posApi.sale(id).then(
      (sale) => alive && setRes({ id, sale }),
      (err: unknown) => alive && setRes({ id, error: errorMessage(err) }),
    );
    return () => {
      alive = false;
    };
  }, [id]);
  const sale = res?.id === id ? res.sale : undefined;

  return (
    <Dialog open onClose={onClose} size="lg" title={sale ? `Venda #${sale.number}` : `Venda #${id}`} description={sale ? `${dt(sale.completedAt)} · PDV · caixa #${sale.cashSessionId}` : undefined}>
      {res?.error ? (
        <Alert>{res.error}</Alert>
      ) : !sale ? (
        <Spinner />
      ) : (
        <div className="space-y-4 text-sm text-slate-700">
          <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1">
            <dt className="text-slate-500">Vendedor</dt>
            <dd>{sale.seller.name}</dd>
            <dt className="text-slate-500">Operador</dt>
            <dd>{sale.operator.name}</dd>
            <dt className="text-slate-500">Cliente</dt>
            <dd>
              {sale.customerName ?? "Não identificado"}
              {(managers ? sale.customerPhone : sale.customerPhoneMasked) ? ` · ${managers ? sale.customerPhone : sale.customerPhoneMasked}` : ""}
            </dd>
          </dl>
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="py-1">Produto</th>
                <th className="py-1 text-right">Qtd.</th>
                <th className="py-1 text-right">Unitário</th>
                <th className="py-1 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sale.items.map((i) => (
                <tr key={i.id}>
                  <td className="py-1.5">
                    <span className="font-medium text-slate-900">{i.productName}</span>
                    <span className="block text-xs text-slate-500">
                      {i.variants.map((v) => `${i.type === "KIT" ? `${v.productName}: ` : ""}${v.color} / ${v.size} · ${v.sku}${i.type === "KIT" ? ` ×${v.quantity}` : ""}`).join(" · ")}
                    </span>
                    {i.promotionalPrice && i.listPrice && (
                      <span className="block text-xs text-emerald-700">
                        Promoção: de {formatBRL(i.listPrice)} por {formatBRL(i.promotionalPrice)}
                      </span>
                    )}
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{i.quantity}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBRL(i.unitPrice)}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatBRL(i.lineTotal)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="ml-auto max-w-xs space-y-0.5">
            <div className="flex justify-between">
              <dt>Subtotal</dt>
              <dd className="tabular-nums">{formatBRL(sale.subtotal)}</dd>
            </div>
            {sale.discount && (
              <div className="flex justify-between text-emerald-700">
                <dt>Desconto {sale.discount.type === "PERCENT" ? `(${sale.discount.value.replace(".", ",")}%)` : ""}</dt>
                <dd className="tabular-nums">− {formatBRL(sale.discount.amount)}</dd>
              </div>
            )}
            <div className="flex justify-between text-base font-semibold text-slate-900">
              <dt>Total</dt>
              <dd className="tabular-nums">{formatBRL(sale.total)}</dd>
            </div>
          </dl>
          {sale.discount && (sale.discount.reason || sale.discount.authorization) && (
            <p className="flex items-start gap-1 rounded-md bg-slate-50 p-2 text-xs text-slate-600">
              <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                {sale.discount.reason ? `Justificativa: “${sale.discount.reason}”. ` : ""}
                {sale.discount.authorization
                  ? `Autorizado por ${sale.discount.authorization.authorizer.name} (${roleLabel(sale.discount.authorization.authorizer.role)}) em ${dt(sale.discount.authorization.createdAt)}.`
                  : "Dentro do limite do operador."}
              </span>
            </p>
          )}
          <div>
            <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Pagamentos</h3>
            {sale.fullyDiscounted ? (
              <p className="text-amber-800">Desconto total autorizado: sem pagamento e sem entrada no caixa.</p>
            ) : (
              <ul className="space-y-0.5">
                {sale.payments.map((p) => (
                  <li key={p.id} className="flex justify-between gap-2">
                    <span>
                      {METHOD_LABEL[p.method]}
                      {p.method === "CREDIT" && p.installments > 1 ? ` · ${p.installments}x (${p.installmentAmounts.map((a) => formatBRL(a)).join(" + ")})` : ""}
                      {p.method === "CASH" && p.receivedAmount ? ` · recebido ${formatBRL(p.receivedAmount)}, troco ${formatBRL(p.changeAmount)}` : ""}
                      {p.reference && (
                        <span className="break-all">
                          {p.method === "PIX" && PIX_END_TO_END_ID.test(p.reference) ? " · E2E " : " · ref. "}
                          {p.reference}
                        </span>
                      )}
                    </span>
                    <span className="tabular-nums">{formatBRL(p.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
