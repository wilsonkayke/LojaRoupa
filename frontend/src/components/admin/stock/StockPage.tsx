"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Boxes, ClipboardCheck, History, Minus, PackagePlus, Plus, Scale, Search, Timer, TriangleAlert } from "lucide-react";
import { catalogApi, type Category } from "../../../lib/catalog";
import { stockFiltersFrom, stockQueryFrom } from "../../../lib/catalog-filters";
import { errorMessage } from "../../../lib/errors";
import { formatBRL } from "../../../lib/money";
import { stockApi, type StockOperationResult, type StockPage as Page, type StockSummary, type StockVariant } from "../../../lib/stock";
import { useAuth } from "../AuthProvider";
import { useSearchText, useUrlFilters } from "../useUrlFilters";
import { Button } from "../ui/Button";
import { Select } from "../ui/Fields";
import { ActionMenu, EmptyState, PageHeader, Pagination } from "../ui/Misc";
import { Alert, ErrorState, Spinner } from "../ui/States";
import { Thumb } from "../catalog/shared";
import { EntryDialog } from "./EntryDialog";
import { AdjustDialog, ExitDialog } from "./MovementDialogs";
import { LevelBadge } from "./shared";

type DialogState = { kind: "entry" | "exit" | "loss" | "adjust"; variant: StockVariant | null } | null;

function Indicator({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "amber" | "red" | "green" }) {
  const color = tone === "red" ? "text-red-700" : tone === "amber" ? "text-amber-700" : tone === "green" ? "text-emerald-700" : "text-slate-900";
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={`mt-0.5 text-lg font-semibold tabular-nums ${color}`}>{value}</p>
      {hint && <p className="text-[11px] leading-tight text-slate-500">{hint}</p>}
    </div>
  );
}

export function StockPage() {
  const { state } = useAuth();
  const canManage = state.status === "authenticated" && state.user.role !== "SELLER";
  const router = useRouter();
  const params = useSearchParams();
  const { update, clear } = useUrlFilters();
  const filters = useMemo(() => stockFiltersFrom(params, canManage), [params, canManage]);
  const query = useMemo(() => stockQueryFrom(params, canManage), [params, canManage]);
  const sendSearch = useCallback((busca: string) => void update({ busca }), [update]);
  const [searchText, setSearchText] = useSearchText(filters.search, sendSearch, 350);
  const [categories, setCategories] = useState<Category[]>([]);
  const [options, setOptions] = useState<{ colors: string[]; sizes: string[] }>({ colors: [], sizes: [] });
  const [result, setResult] = useState<{ key: string; query: typeof query; data?: Page; error?: string } | null>(null);
  const [summary, setSummary] = useState<StockSummary | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const requestKey = JSON.stringify([query, reloadKey]);

  function clearFilters() {
    setSearchText("");
    if (!clear()) setReloadKey((k) => k + 1); // nothing to clear: still a fresh list
  }

  useEffect(() => {
    let alive = true;
    catalogApi.listCategories({ status: "active" }).then((c) => alive && setCategories(c), () => undefined);
    stockApi.options().then((o) => alive && setOptions(o), () => undefined);
    return () => {
      alive = false;
    };
  }, [reloadKey]);

  useEffect(() => {
    let alive = true;
    stockApi.variants(query).then(
      (page) => alive && setResult({ key: requestKey, query, data: page }),
      // A failed refresh keeps the list; a failed search never leaves the rows of other filters on screen.
      (err: unknown) => alive && setResult((prev) => ({ key: requestKey, query, data: prev?.query === query ? prev.data : undefined, error: errorMessage(err) })),
    );
    stockApi.summary().then((s) => alive && setSummary(s), () => undefined);
    return () => {
      alive = false;
    };
  }, [query, requestKey]);

  // Reservations expire on the server: refresh availability periodically while the page is visible and idle.
  useEffect(() => {
    if (dialog) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") setReloadKey((k) => k + 1);
    }, 60_000);
    return () => clearInterval(t);
  }, [dialog]);

  const data = result?.data ?? null;
  const loading = result?.key !== requestKey;
  const loadError = !loading ? (result?.error ?? null) : null;
  const filtered = !!(filters.search || filters.categoryId || filters.color || filters.size || filters.availability || filters.status);

  function done(r: StockOperationResult) {
    setDialog(null);
    const n = r.movements.length;
    const label = { PURCHASE: "Entrada registrada", MANUAL_OUT: "Saída registrada", LOSS: "Perda registrada", ADJUSTMENT: "Ajuste registrado" }[r.kind] ?? "Operação registrada";
    setNotice(r.kind === "ADJUSTMENT" && n === 0 ? "Contagem conferida: nenhuma diferença, nenhuma movimentação gerada." : `${label}: ${n} ${n === 1 ? "movimentação" : "movimentações"}.${r.replayed ? " (operação já registrada anteriormente)" : ""}`);
    setReloadKey((k) => k + 1);
  }

  const s = summary;
  const n = (v: number | undefined) => (v === undefined ? "—" : v.toLocaleString("pt-BR"));

  return (
    <div>
      <PageHeader
        title="Estoque"
        description="Estoque compartilhado entre site, WhatsApp e PDV. Disponível = físico − reservado."
        actions={
          canManage && (
            <>
              <Button onClick={() => setDialog({ kind: "entry", variant: null })}>
                <Plus className="size-4" aria-hidden />
                Nova entrada
              </Button>
              <Button variant="secondary" onClick={() => setDialog({ kind: "exit", variant: null })}>
                <Minus className="size-4" aria-hidden />
                Registrar saída
              </Button>
              <Button variant="secondary" onClick={() => setDialog({ kind: "adjust", variant: null })}>
                <Scale className="size-4" aria-hidden />
                Ajustar estoque
              </Button>
              <Button variant="secondary" onClick={() => setDialog({ kind: "loss", variant: null })}>
                <TriangleAlert className="size-4" aria-hidden />
                Registrar avaria
              </Button>
              <Link href="/admin/estoque/historico" className="inline-flex h-10 items-center gap-2 rounded-md px-3 text-sm font-medium text-indigo-700 hover:bg-indigo-50">
                <History className="size-4" aria-hidden />
                Ver histórico
              </Link>
              <Link href="/admin/estoque/reservas" className="inline-flex h-10 items-center gap-2 rounded-md px-3 text-sm font-medium text-indigo-700 hover:bg-indigo-50">
                <Timer className="size-4" aria-hidden />
                Reservas
              </Link>
            </>
          )
        }
      />
      {notice && (
        <div className="mb-4">
          <Alert tone="info">{notice}</Alert>
        </div>
      )}

      <section aria-label="Indicadores" className="mb-5 space-y-2">
        <div className={`grid grid-cols-2 gap-2 sm:grid-cols-3 ${canManage ? "lg:grid-cols-5" : "lg:grid-cols-4"}`}>
          <Indicator label="Produtos com estoque" value={n(s?.productsWithStock)} />
          {canManage && <Indicator label="Peças físicas" value={n(s?.physicalPieces)} hint={s?.inactivePhysicalPieces ? `${n(s.inactivePhysicalPieces)} em itens inativos` : undefined} />}
          <Indicator label="Peças disponíveis" value={n(s?.availablePieces)} tone="green" />
          {canManage && <Indicator label="Peças reservadas" value={n(s?.reservedPieces)} />}
          <Indicator label="Variações com estoque baixo" value={n(s?.lowStockVariants)} tone={s?.lowStockVariants ? "amber" : undefined} />
          <Indicator label="Variações esgotadas" value={n(s?.outOfStockVariants)} tone={s?.outOfStockVariants ? "red" : undefined} />
          {canManage && (
            <>
              <Indicator label="Valor do estoque físico (custo)" value={s?.physicalValueAtCost ? formatBRL(s.physicalValueAtCost) : "—"} />
              <Indicator label="Venda potencial (disponíveis)" value={s?.potentialRevenue ? formatBRL(s.potentialRevenue) : "—"} hint="preço promocional quando válido" />
              <Indicator label="Lucro bruto potencial" value={s?.potentialGrossProfit ? formatBRL(s.potentialGrossProfit) : "—"} tone={s?.potentialGrossProfit && s.potentialGrossProfit.startsWith("-") ? "red" : undefined} />
            </>
          )}
        </div>
        <p className="text-xs text-slate-500">
          {canManage
            ? "Valor físico e peças físicas incluem variações e produtos inativos (as peças existem). Disponibilidade, estoque baixo, esgotados e valores potenciais consideram apenas itens ativos. Conjuntos não têm estoque próprio e não são somados."
            : "Disponibilidade comercial de produtos e variações ativos. Conjuntos dependem do estoque dos componentes."}
        </p>
      </section>

      <div className="mb-4 grid gap-2 rounded-lg border border-slate-200 bg-white p-3 shadow-sm sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(5,minmax(0,1fr))]">
        <div className="relative sm:col-span-2 lg:col-span-1">
          <label htmlFor="stock-search" className="sr-only">
            Pesquisar por nome, SKU ou código de barras
          </label>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input
            id="stock-search"
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Nome, SKU ou código de barras"
            className="h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
          />
        </div>
        <Select label="Categoria" hideLabel value={filters.categoryId} onChange={(e) => update({ categoria: e.target.value })}>
          <option value="">Todas as categorias</option>
          {filters.categoryId && !categories.some((c) => String(c.id) === filters.categoryId) && <option value={filters.categoryId}>Categoria #{filters.categoryId}</option>}
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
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
          {options.sizes.map((s2) => (
            <option key={s2} value={s2}>
              {s2}
            </option>
          ))}
        </Select>
        <Select label="Estoque" hideLabel value={filters.availability} onChange={(e) => update({ estoque: e.target.value })}>
          <option value="">Qualquer estoque</option>
          <option value="disponiveis">Disponíveis</option>
          <option value="baixo">Estoque baixo</option>
          <option value="esgotados">Esgotados</option>
        </Select>
        {canManage ? (
          <Select label="Situação" hideLabel value={filters.status} onChange={(e) => update({ situacao: e.target.value })}>
            <option value="">Ativos</option>
            <option value="inativos">Inativos</option>
            <option value="todos">Ativos e inativos</option>
          </Select>
        ) : (
          <span className="hidden lg:block" />
        )}
        <Button variant="ghost" className="justify-self-start" onClick={clearFilters}>
          Limpar filtros
        </Button>
      </div>

      {loadError && !data ? (
        <ErrorState title="Não foi possível carregar o estoque" description={loadError} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : !data ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : data.items.length === 0 ? (
        <EmptyState
          icon={Boxes}
          title={filtered ? "Nenhuma variação encontrada" : "Nenhum produto com variações"}
          description={filtered ? "Ajuste os filtros ou a pesquisa." : "Cadastre produtos simples com cores e tamanhos para controlar o estoque."}
        />
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm" aria-busy={loading}>
          {loadError && (
            <div className="p-3">
              <Alert>{loadError}</Alert>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                  <th className="px-3 py-2">Produto</th>
                  <th className="px-2 py-2">Cor</th>
                  <th className="px-2 py-2">Tamanho</th>
                  <th className="px-2 py-2">SKU</th>
                  {canManage && <th className="px-2 py-2 text-right">Físico</th>}
                  {canManage && <th className="px-2 py-2 text-right">Reservado</th>}
                  <th className="px-2 py-2 text-right">Disponível</th>
                  <th className="px-2 py-2 text-right">Mínimo</th>
                  <th className="px-2 py-2">Situação</th>
                  {canManage && (
                    <th className="w-12 px-2 py-2">
                      <span className="sr-only">Ações</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className={`divide-y divide-slate-100 ${loading ? "opacity-60" : ""}`}>
                {data.items.map((v) => (
                  <tr key={v.variantId} className={v.variantActive && v.productActive ? "" : "bg-slate-50/70 text-slate-500"}>
                    <td className="px-3 py-1.5">
                      <span className="flex items-center gap-2">
                        <Thumb url={v.imageUrl} alt={v.productName} size="sm" />
                        <Link href={`/admin/produtos/${v.productId}`} className="font-medium text-slate-800 hover:underline">
                          {v.productName}
                        </Link>
                      </span>
                    </td>
                    <td className="px-2 py-1.5">{v.color}</td>
                    <td className="px-2 py-1.5">{v.size}</td>
                    <td className="px-2 py-1.5 font-mono text-xs">{v.sku}</td>
                    {canManage && <td className="px-2 py-1.5 text-right tabular-nums">{v.physicalStock}</td>}
                    {canManage && <td className="px-2 py-1.5 text-right tabular-nums">{v.reservedStock}</td>}
                    <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{v.availableStock}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{v.minimumStock}</td>
                    <td className="px-2 py-1.5">
                      <LevelBadge status={v.status} active={v.variantActive && v.productActive} />
                    </td>
                    {canManage && (
                      <td className="px-2 py-1.5">
                        <ActionMenu
                          label={`Ações de ${v.productName} ${v.color} ${v.size}`}
                          actions={[
                            { label: "Nova entrada", icon: PackagePlus, onSelect: () => setDialog({ kind: "entry", variant: v }) },
                            { label: "Registrar saída", icon: Minus, onSelect: () => setDialog({ kind: "exit", variant: v }), disabled: v.availableStock <= 0 },
                            { label: "Registrar avaria", icon: TriangleAlert, onSelect: () => setDialog({ kind: "loss", variant: v }), disabled: v.availableStock <= 0 },
                            { label: "Ajustar estoque", icon: ClipboardCheck, onSelect: () => setDialog({ kind: "adjust", variant: v }) },
                            { label: "Ver histórico", icon: History, onSelect: () => router.push(`/admin/estoque/historico?variante=${v.variantId}&rotulo=${encodeURIComponent(`${v.productName} — ${v.color} / ${v.size}`)}`) },
                          ]}
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="border-t border-slate-100 px-3 py-2">
            <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={(p) => update({ pagina: p > 1 ? String(p) : "" })} disabled={loading} />
          </div>
        </div>
      )}

      {dialog?.kind === "entry" && <EntryDialog initial={dialog.variant} onClose={() => setDialog(null)} onDone={done} />}
      {(dialog?.kind === "exit" || dialog?.kind === "loss") && <ExitDialog mode={dialog.kind} initial={dialog.variant} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === "adjust" && <AdjustDialog initial={dialog.variant} onClose={() => setDialog(null)} onDone={done} />}
    </div>
  );
}
