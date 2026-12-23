"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, History, Search, X } from "lucide-react";
import { errorMessage } from "../../../lib/errors";
import { formatBRL } from "../../../lib/money";
import { MOVEMENT_LABEL, OUT_REASON_LABEL, stockApi, type MovementQuery, type MovementType, type StockMovement } from "../../../lib/stock";
import { Select } from "../ui/Fields";
import { EmptyState, PageHeader, Pagination } from "../ui/Misc";
import { Alert, ErrorState, Spinner } from "../ui/States";
import { MovementBadge, signed } from "./shared";

const TYPES = Object.keys(MOVEMENT_LABEL) as MovementType[];
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

/** Local calendar day → ISO instant (start or end of that day in the browser's time zone). */
function dayBoundary(day: string | undefined, end: boolean): string | undefined {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const d = new Date(`${day}T${end ? "23:59:59.999" : "00:00:00"}`);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

function Balance({ before, after }: { before: number | null; after: number }) {
  return (
    <span className="whitespace-nowrap tabular-nums">
      {before ?? "—"} → <strong>{after}</strong>
    </span>
  );
}

/** Read-only, paginated stock history (OWNER and MANAGER). */
export function StockHistory() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [searchText, setSearchText] = useState(params.get("busca") ?? "");
  const [options, setOptions] = useState<{ colors: string[]; sizes: string[]; users: { id: number; name: string }[] }>({ colors: [], sizes: [], users: [] });
  const [result, setResult] = useState<{ key: string; data?: Awaited<ReturnType<typeof stockApi.movements>>; error?: string } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const query = useMemo<MovementQuery>(() => {
    const p = (k: string) => params.get(k) ?? undefined;
    return {
      search: p("busca"),
      variantId: p("variante") ? Number(p("variante")) : undefined,
      orderId: p("pedido") ? Number(p("pedido")) : undefined,
      type: TYPES.includes(p("tipo") as MovementType) ? (p("tipo") as MovementType) : undefined,
      userId: p("responsavel") ? Number(p("responsavel")) : undefined,
      color: p("cor"),
      size: p("tamanho"),
      from: dayBoundary(p("de"), false),
      to: dayBoundary(p("ate"), true),
      page: p("pagina") ? Math.max(1, Number(p("pagina"))) : 1,
      pageSize: 30,
    };
  }, [params]);
  const requestKey = JSON.stringify([query, reloadKey]);

  function setParam(updates: Record<string, string | null>, resetPage = true) {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(updates)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (resetPage) next.delete("pagina");
    const s = next.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  }

  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get("busca") ?? "") !== searchText.trim()) setParam({ busca: searchText.trim() || null });
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the typed text triggers the debounce
  }, [searchText]);

  useEffect(() => {
    let alive = true;
    stockApi.options().then((o) => alive && setOptions(o), () => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    stockApi.movements(query).then(
      (page) => alive && setResult({ key: requestKey, data: page }),
      (err: unknown) => alive && setResult((prev) => ({ key: requestKey, data: prev?.data, error: errorMessage(err) })),
    );
    return () => {
      alive = false;
    };
  }, [query, requestKey]);

  const data = result?.data ?? null;
  const loading = result?.key !== requestKey;
  const loadError = !loading ? (result?.error ?? null) : null;
  const variantLabel = params.get("rotulo");

  return (
    <div>
      <Link href="/admin/estoque" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900">
        <ArrowLeft className="size-4" aria-hidden />
        Estoque
      </Link>
      <PageHeader title="Histórico de movimentações" description="Registro imutável: movimentações não podem ser editadas nem excluídas." />
      {query.variantId && (
        <div className="mb-3 flex items-center gap-2 text-sm">
          <span className="rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-indigo-800">Variação: {variantLabel ?? `#${query.variantId}`}</span>
          <button type="button" onClick={() => setParam({ variante: null, rotulo: null })} className="inline-flex items-center gap-1 rounded p-1 text-slate-600 hover:bg-slate-100" aria-label="Remover filtro de variação">
            <X className="size-4" aria-hidden />
          </button>
        </div>
      )}
      {query.orderId && (
        <div className="mb-3 flex items-center gap-2 text-sm">
          <span className="rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-indigo-800">Pedido #{query.orderId}</span>
          <button type="button" onClick={() => setParam({ pedido: null })} className="inline-flex items-center gap-1 rounded p-1 text-slate-600 hover:bg-slate-100" aria-label="Remover filtro de pedido">
            <X className="size-4" aria-hidden />
          </button>
        </div>
      )}
      <div className="mb-4 grid gap-2 rounded-lg border border-slate-200 bg-white p-3 shadow-sm sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-[minmax(0,2fr)_repeat(6,minmax(0,1fr))]">
        <div className="relative sm:col-span-2 lg:col-span-4 xl:col-span-1">
          <label htmlFor="history-search" className="sr-only">
            Pesquisar por produto, SKU ou código de barras
          </label>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input
            id="history-search"
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Produto, SKU ou código de barras"
            className="h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
          />
        </div>
        <Select label="Tipo" hideLabel value={params.get("tipo") ?? ""} onChange={(e) => setParam({ tipo: e.target.value || null })}>
          <option value="">Todos os tipos</option>
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {MOVEMENT_LABEL[t]}
            </option>
          ))}
        </Select>
        <Select label="Responsável" hideLabel value={params.get("responsavel") ?? ""} onChange={(e) => setParam({ responsavel: e.target.value || null })}>
          <option value="">Todos os responsáveis</option>
          {options.users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </Select>
        <Select label="Cor" hideLabel value={params.get("cor") ?? ""} onChange={(e) => setParam({ cor: e.target.value || null })}>
          <option value="">Todas as cores</option>
          {options.colors.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
        <Select label="Tamanho" hideLabel value={params.get("tamanho") ?? ""} onChange={(e) => setParam({ tamanho: e.target.value || null })}>
          <option value="">Todos os tamanhos</option>
          {options.sizes.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
        <div>
          <label htmlFor="history-from" className="sr-only">
            Data inicial
          </label>
          <input id="history-from" type="date" value={params.get("de") ?? ""} onChange={(e) => setParam({ de: e.target.value || null })} title="Data inicial" className="h-10 w-full rounded-md border border-slate-300 bg-white px-2 text-sm" />
        </div>
        <div>
          <label htmlFor="history-to" className="sr-only">
            Data final
          </label>
          <input id="history-to" type="date" value={params.get("ate") ?? ""} onChange={(e) => setParam({ ate: e.target.value || null })} title="Data final" className="h-10 w-full rounded-md border border-slate-300 bg-white px-2 text-sm" />
        </div>
      </div>

      {loadError && !data ? (
        <ErrorState title="Não foi possível carregar o histórico" description={loadError} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : !data ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : data.items.length === 0 ? (
        <EmptyState icon={History} title="Nenhuma movimentação encontrada" description="Ajuste os filtros ou o período." />
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm" aria-busy={loading}>
          {loadError && (
            <div className="p-3">
              <Alert>{loadError}</Alert>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1080px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                  <th className="px-3 py-2">Data e hora</th>
                  <th className="px-2 py-2">Produto / variação</th>
                  <th className="px-2 py-2">Tipo</th>
                  <th className="px-2 py-2 text-right">Quantidade</th>
                  <th className="px-2 py-2">Físico</th>
                  <th className="px-2 py-2">Reservado</th>
                  <th className="px-2 py-2">Custo</th>
                  <th className="px-2 py-2">Responsável</th>
                  <th className="px-3 py-2">Motivo / observação</th>
                </tr>
              </thead>
              <tbody className={`divide-y divide-slate-100 ${loading ? "opacity-60" : ""}`}>
                {data.items.map((m: StockMovement) => {
                  const positive = m.quantity > 0;
                  const accent = m.type === "RESERVE" || m.type === "RELEASE" ? "" : positive ? "border-l-4 border-l-emerald-400" : "border-l-4 border-l-red-400";
                  return (
                    <tr key={m.id} className={accent}>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-700">{dateTime.format(new Date(m.createdAt))}</td>
                      <td className="px-2 py-2">
                        <Link href={`/admin/produtos/${m.product.id}`} className="font-medium text-slate-800 hover:underline">
                          {m.product.name}
                        </Link>
                        <span className="block text-xs text-slate-500">
                          {m.variant.color} / {m.variant.size} · <span className="font-mono">{m.variant.sku}</span>
                        </span>
                      </td>
                      <td className="px-2 py-2">
                        <MovementBadge type={m.type} quantity={m.quantity} />
                        {m.outReason && <span className="mt-0.5 block text-xs text-slate-500">{OUT_REASON_LABEL[m.outReason]}</span>}
                      </td>
                      <td className={`px-2 py-2 text-right font-semibold tabular-nums ${positive ? "text-emerald-700" : "text-red-700"}`}>{signed(m.quantity)}</td>
                      <td className="px-2 py-2">
                        <Balance before={m.physicalStockBefore} after={m.physicalStockAfter} />
                      </td>
                      <td className="px-2 py-2">
                        <Balance before={m.reservedStockBefore} after={m.reservedStockAfter} />
                      </td>
                      <td className="px-2 py-2 text-xs tabular-nums text-slate-600">
                        {m.unitCost && m.type === "PURCHASE" && <span className="block">unit. {formatBRL(m.unitCost)}</span>}
                        {m.averageCostBefore && m.averageCostAfter ? (
                          m.averageCostBefore === m.averageCostAfter ? (
                            <span>médio {formatBRL(m.averageCostAfter)}</span>
                          ) : (
                            <span>
                              médio {formatBRL(m.averageCostBefore)} → {formatBRL(m.averageCostAfter)}
                            </span>
                          )
                        ) : (
                          <span className="text-slate-400" title="Movimentação anterior ao registro de custos">—</span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-slate-700">{m.user?.name ?? "Sistema"}</td>
                      <td className="max-w-72 px-3 py-2 text-slate-700">
                        <span className="block">{m.reason}</span>
                        {m.note && <span className="block text-xs text-slate-500">{m.note}</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="border-t border-slate-100 px-3 py-2">
            <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={(p) => setParam({ pagina: p > 1 ? String(p) : null }, false)} disabled={loading} />
          </div>
        </div>
      )}
    </div>
  );
}
