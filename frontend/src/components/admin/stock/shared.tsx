"use client";

import { useEffect, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Lock, Scale, Search } from "lucide-react";
import { errorMessage } from "../../../lib/errors";
import { MOVEMENT_LABEL, stockApi, type MovementType, type StockVariant } from "../../../lib/stock";
import { Badge } from "../ui/Misc";
import { Spinner } from "../ui/States";
import { Thumb } from "../catalog/shared";

export function LevelBadge({ status, active = true }: { status: StockVariant["status"]; active?: boolean }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      {status === "out" ? <Badge tone="red">Esgotado</Badge> : status === "low" ? <Badge tone="amber">Estoque baixo</Badge> : <Badge tone="green">Normal</Badge>}
      {!active && <Badge tone="slate">Inativo</Badge>}
    </span>
  );
}

/** Direction is given by text, sign and icon, not by color alone. */
export function MovementBadge({ type, quantity }: { type: MovementType; quantity: number }) {
  const label = MOVEMENT_LABEL[type];
  if (type === "RESERVE" || type === "RELEASE") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
        <Lock className="size-3" aria-hidden />
        {label}
      </span>
    );
  }
  const entry = quantity > 0;
  const Icon = type === "ADJUSTMENT" ? Scale : entry ? ArrowDownLeft : ArrowUpRight;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${
        entry ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-red-200 bg-red-50 text-red-800"
      }`}
    >
      <Icon className="size-3" aria-hidden />
      {label}
      <span className="sr-only">{entry ? " (entrada)" : " (saída)"}</span>
    </span>
  );
}

export const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : "0");

export function VariantLabel({ v }: { v: Pick<StockVariant, "productName" | "color" | "size" | "sku" | "imageUrl"> }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Thumb url={v.imageUrl} alt={v.productName} size="sm" />
      <span className="min-w-0">
        <span className="block truncate font-medium text-slate-800">{v.productName}</span>
        <span className="block truncate text-xs text-slate-500">
          {v.color} / {v.size} · <span className="font-mono">{v.sku}</span>
        </span>
      </span>
    </span>
  );
}

/**
 * Quick search by product name, SKU or barcode. Enter picks the only result
 * or an exact SKU/barcode match, so a barcode scanner works as a keyboard.
 */
export function VariantSearch({
  onPick,
  exclude = [],
  label = "Pesquisar variação",
  autoFocus,
}: {
  onPick: (v: StockVariant) => void;
  exclude?: number[];
  label?: string;
  autoFocus?: boolean;
}) {
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<{ term: string; items?: StockVariant[]; error?: string } | null>(null);
  const q = term.trim();

  useEffect(() => {
    if (q.length < 2) return;
    let alive = true;
    const t = setTimeout(() => {
      stockApi.variants({ search: q, status: "all", pageSize: 12 }).then(
        (page) => alive && setResults({ term: q, items: page.items }),
        (err: unknown) => alive && setResults({ term: q, error: errorMessage(err) }),
      );
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [q]);

  const current = q.length >= 2 && results?.term === q ? results : null;
  const items = (current?.items ?? []).filter((v) => !exclude.includes(v.variantId));

  function pick(v: StockVariant) {
    onPick(v);
    setTerm("");
    setResults(null);
  }

  return (
    <div>
      <label htmlFor="variant-search" className="mb-1.5 block text-sm font-medium text-slate-700">
        {label}
      </label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
        <input
          id="variant-search"
          type="search"
          autoFocus={autoFocus}
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            const code = q.toUpperCase();
            const exact = items.find((v) => v.sku === code || v.barcode === code);
            if (exact) pick(exact);
            else if (items.length === 1) pick(items[0]!);
          }}
          placeholder="Nome, SKU ou código de barras (Enter seleciona)"
          className="h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
        />
      </div>
      {q.length >= 2 && !current && (
        <div className="mt-2">
          <Spinner label="Pesquisando…" />
        </div>
      )}
      {current?.error && <p className="mt-2 text-sm text-red-600">{current.error}</p>}
      {current?.items && (
        <ul className="mt-2 max-h-56 divide-y divide-slate-100 overflow-y-auto rounded-md border border-slate-200" aria-label="Resultados da pesquisa">
          {items.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">Nenhuma variação encontrada.</li>}
          {items.map((v) => (
            <li key={v.variantId}>
              <button type="button" onClick={() => pick(v)} className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-indigo-50 focus-visible:bg-indigo-50 focus-visible:outline-none">
                <span className="min-w-0 flex-1">
                  <VariantLabel v={v} />
                </span>
                <span className="shrink-0 text-xs tabular-nums text-slate-600">{v.availableStock} disp.</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
