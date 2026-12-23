"use client";

import { useEffect, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import { catalogApi, type ProductListItem } from "../../../lib/catalog";
import { errorMessage } from "../../../lib/errors";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/States";
import { Price, StockBadge } from "./shared";

export interface ComponentDraft {
  productId: number;
  name: string;
  quantity: string;
}

/**
 * Kit composition: only active SIMPLE products can be selected (no kit inside
 * a kit, so no cycles). The size and color of each component are chosen at
 * sale time; the kit has no stock of its own.
 */
export function KitComponentsEditor({
  kitId,
  components,
  onChange,
  error,
}: {
  kitId?: number;
  components: ComponentDraft[];
  onChange: (c: ComponentDraft[]) => void;
  error?: string;
}) {
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<{ term: string; items?: ProductListItem[]; error?: string } | null>(null);

  useEffect(() => {
    const q = term.trim();
    if (q.length < 2) return;
    let alive = true;
    const t = setTimeout(() => {
      catalogApi.listProducts({ search: q, type: "SIMPLE", status: "active", pageSize: 8, sort: "name", order: "asc" }).then(
        (page) => alive && setResults({ term: q, items: page.items }),
        (err: unknown) => alive && setResults({ term: q, error: errorMessage(err) }),
      );
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [term]);

  const q = term.trim();
  const current = q.length >= 2 && results?.term === q ? results : null;
  const searching = q.length >= 2 && !current;
  const chosen = new Set(components.map((c) => c.productId));

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor="kit-search" className="mb-1.5 block text-sm font-medium text-slate-700">
          Adicionar produto ao conjunto
        </label>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input
            id="kit-search"
            type="search"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            placeholder="Pesquise produtos simples por nome ou SKU"
            className="h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
          />
        </div>
        {searching && (
          <div className="mt-2">
            <Spinner label="Pesquisando…" />
          </div>
        )}
        {current?.error && <p className="mt-2 text-sm text-red-600">{current.error}</p>}
        {current?.items && (
          <ul className="mt-2 divide-y divide-slate-100 rounded-md border border-slate-200" aria-label="Resultados">
            {current.items.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">Nenhum produto simples ativo encontrado.</li>}
            {current.items
              .filter((p) => p.id !== kitId)
              .map((p) => (
                <li key={p.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{p.name}</span>
                  <Price salePrice={p.salePrice} promotionalPrice={p.promotionalPrice} />
                  <StockBadge status={p.stockStatus} available={p.availableStock} />
                  <Button
                    variant="secondary"
                    className="h-8 px-2 text-xs"
                    disabled={chosen.has(p.id)}
                    onClick={() => onChange([...components, { productId: p.id, name: p.name, quantity: "1" }])}
                  >
                    <Plus className="size-3.5" aria-hidden />
                    {chosen.has(p.id) ? "Adicionado" : "Adicionar"}
                  </Button>
                </li>
              ))}
          </ul>
        )}
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {components.length === 0 ? (
        <p className="rounded-md border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500">Nenhum componente selecionado.</p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
          {components.map((c) => (
            <li key={c.productId} className="flex items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{c.name}</span>
              <label htmlFor={`qty-${c.productId}`} className="text-xs text-slate-500">
                Quantidade
              </label>
              <input
                id={`qty-${c.productId}`}
                inputMode="numeric"
                value={c.quantity}
                onChange={(e) => onChange(components.map((x) => (x.productId === c.productId ? { ...x, quantity: e.target.value.replace(/\D/g, "").slice(0, 2) } : x)))}
                className="h-8 w-16 rounded border border-slate-300 bg-white px-2 text-center text-sm tabular-nums focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
              />
              <button type="button" onClick={() => onChange(components.filter((x) => x.productId !== c.productId))} className="rounded p-1.5 text-red-600 hover:bg-red-50" aria-label={`Remover ${c.name} do conjunto`}>
                <Trash2 className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-slate-500">A cor e o tamanho de cada componente são escolhidos no momento da venda. O conjunto não possui estoque próprio: sua disponibilidade depende dos componentes.</p>
    </div>
  );
}
