"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, History, Search, X } from "lucide-react";
import { movementFiltersFrom, movementQueryFrom } from "../../../lib/catalog-filters";
import { errorMessage } from "../../../lib/errors";
import { formatBRL } from "../../../lib/money";
import { MOVEMENT_LABEL, OUT_REASON_LABEL, stockApi, type MovementType, type StockMovement } from "../../../lib/stock";
import { useSearchText, useUrlFilters } from "../useUrlFilters";
import { Button } from "../ui/Button";
import { Select } from "../ui/Fields";
import { EmptyState, PageHeader, Pagination } from "../ui/Misc";
import { Alert, ErrorState, Spinner } from "../ui/States";
import { MovementBadge, signed } from "./shared";

const TYPES = Object.keys(MOVEMENT_LABEL) as MovementType[];
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

function Balance({ before, after }: { before: number | null; after: number }) {
  return (
    <span className="whitespace-nowrap tabular-nums">
      {before ?? "—"} → <strong>{after}</strong>
    </span>
  );
}

/** Read-only, paginated stock history (OWNER and MANAGER). */
export function StockHistory() {
  const params = useSearchParams();
  const { update, clear } = useUrlFilters();
  const filters = useMemo(() => movementFiltersFrom(params), [params]);
  const query = useMemo(() => movementQueryFrom(params), [params]);
  const [searchText, setSearchText] = useSearchText(filters.search, useCallback((busca: string) => void update({ busca }), [update]), 350);
  const [fromText, setFromText] = useSearchText(filters.from, useCallback((de: string) => void update({ de }), [update]), 350);
  const [toText, setToText] = useSearchText(filters.to, useCallback((ate: string) => void update({ ate }), [update]), 350);
  const [options, setOptions] = useState<{ colors: string[]; sizes: string[]; users: { id: number; name: string }[] }>({ colors: [], sizes: [], users: [] });
  const [result, setResult] = useState<{ key: string; query: typeof query; data?: Awaited<ReturnType<typeof stockApi.movements>>; error?: string } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [clears, setClears] = useState(0);

  const requestKey = JSON.stringify([query, reloadKey]);

  function clearFilters() {
    setSearchText("");
    setFromText("");
    setToText("");
    setClears((n) => n + 1);
    if (!clear()) setReloadKey((k) => k + 1); // nothing to clear: still a fresh list
  }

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
      (page) => alive && setResult({ key: requestKey, query, data: page }),
      // A failed refresh keeps the list; a failed search never leaves the rows of other filters on screen.
      (err: unknown) => alive && setResult((prev) => ({ key: requestKey, query, data: prev?.query === query ? prev.data : undefined, error: errorMessage(err) })),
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
      {filters.variantId && (
        <div className="mb-3 flex items-center gap-2 text-sm">
          <span className="rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-indigo-800">Variação: {variantLabel ?? `#${filters.variantId}`}</span>
          <button type="button" onClick={() => update({ variante: null, rotulo: null })} className="inline-flex items-center gap-1 rounded p-1 text-slate-600 hover:bg-slate-100" aria-label="Remover filtro de variação">
            <X className="size-4" aria-hidden />
          </button>
        </div>
      )}
      {filters.orderId && (
        <div className="mb-3 flex items-center gap-2 text-sm">
          <span className="rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-indigo-800">Pedido #{filters.orderId}</span>
          <button type="button" onClick={() => update({ pedido: null })} className="inline-flex items-center gap-1 rounded p-1 text-slate-600 hover:bg-slate-100" aria-label="Remover filtro de pedido">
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
        <Select label="Tipo" hideLabel value={filters.type} onChange={(e) => update({ tipo: e.target.value })}>
          <option value="">Todos os tipos</option>
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {MOVEMENT_LABEL[t]}
            </option>
          ))}
        </Select>
        <Select label="Responsável" hideLabel value={filters.userId} onChange={(e) => update({ responsavel: e.target.value })}>
          <option value="">Todos os responsáveis</option>
          {filters.userId && !options.users.some((u) => String(u.id) === filters.userId) && <option value={filters.userId}>Funcionário #{filters.userId}</option>}
          {options.users.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </Select>
        <Select label="Cor" hideLabel value={filters.color} onChange={(e) => update({ cor: e.target.value })}>
          <option value="">Todas as cores</option>
          {filters.color && !options.colors.includes(filters.color) && <option value={filters.color}>{filters.color}</option>}
          {options.colors.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
        <Select label="Tamanho" hideLabel value={filters.size} onChange={(e) => update({ tamanho: e.target.value })}>
          <option value="">Todos os tamanhos</option>
          {filters.size && !options.sizes.includes(filters.size) && <option value={filters.size}>{filters.size}</option>}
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
          <input id="history-from" key={clears} type="date" value={fromText} onChange={(e) => setFromText(e.target.value)} title="Data inicial" className="h-10 w-full rounded-md border border-slate-300 bg-white px-2 text-sm" />
        </div>
        <div>
          <label htmlFor="history-to" className="sr-only">
            Data final
          </label>
          <input id="history-to" key={clears} type="date" value={toText} onChange={(e) => setToText(e.target.value)} title="Data final" className="h-10 w-full rounded-md border border-slate-300 bg-white px-2 text-sm" />
        </div>
        <Button variant="ghost" className="justify-self-start" onClick={clearFilters}>
          Limpar filtros
        </Button>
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
            <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={(p) => update({ pagina: p > 1 ? String(p) : "" })} disabled={loading} />
          </div>
        </div>
      )}
    </div>
  );
}
