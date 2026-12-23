"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Copy, Eye, EyeOff, Package, Pencil, Plus, Power, Search, View } from "lucide-react";
import { catalogApi, type Category, type ProductListItem, type ProductPage, type ProductQuery } from "../../../lib/catalog";
import { errorMessage } from "../../../lib/errors";
import { useAuth } from "../AuthProvider";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Select } from "../ui/Fields";
import { ActionMenu, Badge, Card, EmptyState, PageHeader, Pagination } from "../ui/Misc";
import { Alert, ErrorState, Spinner } from "../ui/States";
import { Price, StatusBadge, StockBadge, Thumb, VisibilityBadge } from "./shared";

const PAGE_SIZE = 20;
const SORTS: Record<string, { label: string; sort: NonNullable<ProductQuery["sort"]>; order: "asc" | "desc" }> = {
  "name-asc": { label: "Nome (A–Z)", sort: "name", order: "asc" },
  "name-desc": { label: "Nome (Z–A)", sort: "name", order: "desc" },
  "updatedAt-desc": { label: "Atualizados recentemente", sort: "updatedAt", order: "desc" },
  "createdAt-desc": { label: "Cadastrados recentemente", sort: "createdAt", order: "desc" },
  "salePrice-asc": { label: "Menor preço", sort: "salePrice", order: "asc" },
  "salePrice-desc": { label: "Maior preço", sort: "salePrice", order: "desc" },
  "stock-asc": { label: "Menor estoque", sort: "stock", order: "asc" },
  "stock-desc": { label: "Maior estoque", sort: "stock", order: "desc" },
};

/** Filters live in the URL, so returning from a product keeps the list as it was. */
function useFilters() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const filters = useMemo(
    () => ({
      search: params.get("busca") ?? "",
      categoryId: params.get("categoria") ?? "",
      status: params.get("situacao") ?? "all",
      availability: params.get("estoque") ?? "",
      visibility: params.get("visibilidade") ?? "",
      type: params.get("tipo") ?? "",
      sort: SORTS[params.get("ordem") ?? ""] ? (params.get("ordem") as string) : "name-asc",
      page: Math.max(1, Number(params.get("pagina")) || 1),
    }),
    [params],
  );
  const update = useCallback(
    (patch: Partial<Record<"busca" | "categoria" | "situacao" | "estoque" | "visibilidade" | "tipo" | "ordem" | "pagina", string>>) => {
      const next = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(patch)) {
        if (v) next.set(k, v);
        else next.delete(k);
      }
      if (!("pagina" in patch)) next.delete("pagina");
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [params, pathname, router],
  );
  return { filters, update };
}

export function ProductList() {
  const { state } = useAuth();
  const canManage = state.status === "authenticated" && state.user.role !== "SELLER";
  const router = useRouter();
  const { filters, update } = useFilters();
  const [searchText, setSearchText] = useState(filters.search);
  const [result, setResult] = useState<{ key: string; data?: ProductPage; error?: string } | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ProductListItem | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  // Debounced search → URL.
  useEffect(() => {
    if (searchText.trim() === filters.search) return;
    const t = setTimeout(() => update({ busca: searchText.trim() }), 300);
    return () => clearTimeout(t);
  }, [searchText, filters.search, update]);

  useEffect(() => {
    catalogApi.listCategories({ status: "active" }).then(setCategories, () => setCategories([]));
  }, []);

  const query = useMemo<ProductQuery>(() => {
    const sort = SORTS[filters.sort]!;
    return {
      search: filters.search || undefined,
      categoryId: filters.categoryId ? Number(filters.categoryId) : undefined,
      status: canManage ? (filters.status as ProductQuery["status"]) : undefined,
      availability: (filters.availability || undefined) as ProductQuery["availability"],
      visibility: (filters.visibility || undefined) as ProductQuery["visibility"],
      type: (filters.type || undefined) as ProductQuery["type"],
      sort: sort.sort,
      order: sort.order,
      page: filters.page,
      pageSize: PAGE_SIZE,
    };
  }, [filters, canManage]);
  const requestKey = JSON.stringify([query, reloadKey]);

  useEffect(() => {
    let alive = true;
    catalogApi.listProducts(query).then(
      (page) => alive && setResult({ key: requestKey, data: page }),
      (err: unknown) => alive && setResult((prev) => ({ key: requestKey, data: prev?.data, error: errorMessage(err) })),
    );
    return () => {
      alive = false;
    };
  }, [query, requestKey]);

  // The previous page stays on screen while the next one loads.
  const data = result?.data ?? null;
  const loading = result?.key !== requestKey;
  const loadError = !loading ? (result?.error ?? null) : null;

  const hasFilters = !!(filters.search || filters.categoryId || filters.availability || filters.visibility || filters.type || filters.status !== "all");

  async function run(p: ProductListItem, action: () => Promise<unknown>, done: string) {
    setBusyId(p.id);
    setActionError(null);
    try {
      await action();
      setNotice(done);
      setConfirming(null);
      setReloadKey((k) => k + 1);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  }

  async function duplicate(p: ProductListItem) {
    setBusyId(p.id);
    setActionError(null);
    try {
      const copy = await catalogApi.duplicateProduct(p.id);
      router.push(`/admin/produtos/${copy.id}/editar?aviso=copia`);
    } catch (err) {
      setActionError(errorMessage(err));
      setBusyId(null);
    }
  }

  return (
    <div>
      <PageHeader
        title="Produtos"
        description={canManage ? "Cadastre, organize e acompanhe a disponibilidade dos produtos." : "Consulte preços e disponibilidade dos produtos ativos."}
        actions={
          canManage && (
            <Link
              href="/admin/produtos/novo"
              className="inline-flex h-10 items-center gap-2 rounded-md bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              <Plus className="size-4" aria-hidden />
              Novo produto
            </Link>
          )
        }
      />
      {notice && (
        <div className="mb-4">
          <Alert tone="info">{notice}</Alert>
        </div>
      )}
      {actionError && (
        <div className="mb-4">
          <Alert>{actionError}</Alert>
        </div>
      )}

      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
          <div className="relative sm:col-span-2 lg:col-span-4 xl:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
            <label htmlFor="product-search" className="sr-only">
              Pesquisar produtos
            </label>
            <input
              id="product-search"
              type="search"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Nome, SKU ou código de barras"
              className="h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
            />
          </div>
          <Select label="Categoria" hideLabel value={filters.categoryId} onChange={(e) => update({ categoria: e.target.value })}>
            <option value="">Todas as categorias</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
          {canManage && (
            <Select label="Situação" hideLabel value={filters.status} onChange={(e) => update({ situacao: e.target.value === "all" ? "" : e.target.value })}>
              <option value="all">Todas as situações</option>
              <option value="active">Ativos</option>
              <option value="inactive">Inativos</option>
            </Select>
          )}
          <Select label="Disponibilidade" hideLabel value={filters.availability} onChange={(e) => update({ estoque: e.target.value })}>
            <option value="">Toda disponibilidade</option>
            <option value="in_stock">Em estoque</option>
            <option value="low_stock">Estoque baixo</option>
            <option value="out_of_stock">Esgotados</option>
          </Select>
          <Select label="Visibilidade" hideLabel value={filters.visibility} onChange={(e) => update({ visibilidade: e.target.value })}>
            <option value="">Site e loja física</option>
            <option value="site">Visíveis no site</option>
            <option value="store_only">Só loja física</option>
          </Select>
          <Select label="Ordenação" hideLabel value={filters.sort} onChange={(e) => update({ ordem: e.target.value === "name-asc" ? "" : e.target.value })}>
            {Object.entries(SORTS).map(([k, s]) => (
              <option key={k} value={k}>
                {s.label}
              </option>
            ))}
          </Select>
        </div>

        {loadError ? (
          <div className="py-8">
            <ErrorState title="Não foi possível carregar os produtos" description={loadError} onRetry={() => setReloadKey((k) => k + 1)} />
          </div>
        ) : !data ? (
          <div className="flex justify-center py-12">
            <Spinner />
          </div>
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={Package}
            title={hasFilters ? "Nenhum produto encontrado" : "Nenhum produto cadastrado"}
            description={hasFilters ? "Ajuste a pesquisa ou os filtros." : canManage ? "Cadastre o primeiro produto da loja." : undefined}
            action={
              hasFilters ? (
                <Button variant="secondary" onClick={() => { setSearchText(""); router.replace("/admin/produtos"); }}>
                  Limpar filtros
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <div className={`-mx-4 overflow-x-auto lg:-mx-5 ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
              <table className="w-full min-w-[860px] text-sm">
                <thead>
                  <tr className="border-y border-slate-100 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                    <th className="px-4 py-2.5 lg:px-5">Produto</th>
                    <th className="px-3 py-2.5">Categorias</th>
                    <th className="px-3 py-2.5">Preço</th>
                    <th className="px-3 py-2.5">Estoque</th>
                    <th className="px-3 py-2.5">Situação</th>
                    <th className="px-3 py-2.5">Visibilidade</th>
                    <th className="w-12 px-4 py-2.5 lg:pr-5"><span className="sr-only">Ações</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((p) => (
                    <tr key={p.id} className={p.active ? "hover:bg-slate-50/60" : "bg-slate-50/70 text-slate-500"}>
                      <td className="px-4 py-2.5 lg:px-5">
                        <Link href={`/admin/produtos/${p.id}`} className="flex items-center gap-3 rounded focus-visible:outline-2 focus-visible:outline-indigo-600">
                          <Thumb url={p.mainImageUrl} alt="" size="sm" />
                          <span className="min-w-0">
                            <span className={`block truncate font-medium ${p.active ? "text-slate-900" : "text-slate-500"}`}>{p.name}</span>
                            <span className="text-xs text-slate-500">
                              {p.type === "KIT" ? <Badge tone="indigo">Conjunto</Badge> : `${p.variantCount} ${p.variantCount === 1 ? "variação" : "variações"}`}
                            </span>
                          </span>
                        </Link>
                      </td>
                      <td className="max-w-48 px-3 py-2.5 text-slate-600">
                        <span className="line-clamp-2">{p.categories.length ? p.categories.map((c) => c.name).join(", ") : "—"}</span>
                      </td>
                      <td className="px-3 py-2.5 tabular-nums">
                        <Price salePrice={p.salePrice} promotionalPrice={p.promotionalPrice} />
                      </td>
                      <td className="px-3 py-2.5">
                        <StockBadge status={p.stockStatus} available={p.availableStock} />
                      </td>
                      <td className="px-3 py-2.5">
                        <StatusBadge active={p.active} />
                      </td>
                      <td className="px-3 py-2.5">
                        <VisibilityBadge active={p.active} visibleOnSite={p.visibleOnSite} />
                      </td>
                      <td className="px-4 py-2.5 text-right lg:pr-5">
                        {busyId === p.id ? (
                          <Spinner label="" />
                        ) : (
                          <ActionMenu
                            label={`Ações do produto ${p.name}`}
                            actions={[
                              { label: "Visualizar", icon: View, onSelect: () => router.push(`/admin/produtos/${p.id}`) },
                              ...(canManage
                                ? [
                                    { label: "Editar", icon: Pencil, onSelect: () => router.push(`/admin/produtos/${p.id}/editar`) },
                                    { label: "Duplicar", icon: Copy, onSelect: () => duplicate(p) },
                                    p.visibleOnSite
                                      ? { label: "Ocultar do site", icon: EyeOff, onSelect: () => run(p, () => catalogApi.setProductVisibility(p.id, false), `"${p.name}" ocultado do site.`) }
                                      : { label: "Exibir no site", icon: Eye, onSelect: () => run(p, () => catalogApi.setProductVisibility(p.id, true), `"${p.name}" visível no site.`) },
                                    p.active
                                      ? { label: "Inativar", icon: Power, tone: "danger" as const, onSelect: () => setConfirming(p) }
                                      : { label: "Reativar", icon: Power, onSelect: () => run(p, () => catalogApi.setProductActive(p.id, true), `"${p.name}" reativado.`) },
                                  ]
                                : []),
                            ]}
                          />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="-mx-4 -mb-4 lg:-mx-5 lg:-mb-5">
              <Pagination page={data.page} totalPages={data.totalPages} total={data.total} disabled={loading} onPage={(n) => update({ pagina: n > 1 ? String(n) : "" })} />
            </div>
          </>
        )}
      </Card>

      <ConfirmDialog
        open={confirming !== null}
        title="Inativar produto?"
        description={confirming ? `"${confirming.name}" deixará de ser vendido no PDV e no site. O histórico e o estoque são preservados, e você pode reativá-lo depois.` : ""}
        confirmLabel="Inativar"
        loading={confirming !== null && busyId === confirming.id}
        onClose={() => setConfirming(null)}
        onConfirm={() => confirming && run(confirming, () => catalogApi.setProductActive(confirming.id, false), `"${confirming.name}" inativado.`)}
      />
    </div>
  );
}
