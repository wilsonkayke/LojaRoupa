"use client";

import { AlertTriangle, TrendingDown } from "lucide-react";
import { formatBRL, parseMoneyInput } from "../../../lib/money";
import { formatPct, fromCents, marginRange, stockTotals, toCents, type Margin } from "../../../lib/pricing";
import { isInt, presentCells, type GridState } from "./grid";

const brl = (cents: bigint | null) => (cents === null ? "—" : formatBRL(fromCents(cents)));

/** Costs of the variants that take part in the margin (active ones). */
export function variantCosts(grid: GridState): (bigint | null)[] {
  return presentCells(grid)
    .filter(({ cell }) => cell.active)
    .map(({ cell }) => toCents(parseMoneyInput(cell.costPrice)));
}

function marginTone(m: Margin) {
  return m.status === "loss" ? "text-red-700" : m.status === "break_even" ? "text-amber-700" : "text-emerald-700";
}

/** Live gross profit / margin indicators for the "Preços e custos" section. */
export function PriceIndicators({ priceCents, promoApplied, costs }: { priceCents: bigint | null; promoApplied: boolean; costs: (bigint | null)[] }) {
  const range = priceCents === null ? null : marginRange(priceCents, costs);
  const pending = costs.filter((c) => c === null).length;

  return (
    <div className="space-y-3" aria-live="polite">
      <dl className="grid grid-cols-3 gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
        <div>
          <dt className="text-xs text-slate-500">Preço efetivo</dt>
          <dd className="mt-0.5 font-semibold tabular-nums text-slate-900">{brl(priceCents)}</dd>
          {promoApplied && <dd className="text-xs text-indigo-700">promocional</dd>}
        </div>
        <div>
          <dt className="text-xs text-slate-500">Lucro bruto unitário</dt>
          <dd className={`mt-0.5 font-semibold tabular-nums ${range ? marginTone(range.min) : "text-slate-400"}`}>
            {!range ? "—" : range.uniform ? brl(range.min.profitCents) : `${brl(range.min.profitCents)} a ${brl(range.max.profitCents)}`}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Margem bruta</dt>
          <dd className={`mt-0.5 font-semibold tabular-nums ${range ? marginTone(range.min) : "text-slate-400"}`}>
            {!range ? "—" : range.uniform ? formatPct(range.min.marginPct) : `${formatPct(range.min.marginPct)} a ${formatPct(range.max.marginPct)}`}
          </dd>
        </div>
      </dl>
      {priceCents === null ? (
        <p className="text-xs text-slate-500">Informe o preço de venda para calcular lucro e margem.</p>
      ) : !range ? (
        <p className="text-xs text-slate-500">Informe o custo para calcular lucro e margem.</p>
      ) : (
        <>
          {!range.uniform && <p className="text-xs text-slate-500">As variações têm custos diferentes: veja a margem de cada uma nas configurações avançadas.</p>}
          {priceCents === BigInt(0) && <p className="text-xs text-amber-700">Preço zero: a margem percentual não pode ser calculada.</p>}
          {range.lossCount > 0 && (
            <p role="alert" className="flex items-start gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm font-medium text-red-800">
              <TrendingDown className="mt-0.5 size-4 shrink-0" aria-hidden />
              Custo maior que o preço efetivo em {range.lossCount} {range.lossCount === 1 ? "variação" : "variações"}: cada venda gera prejuízo.
            </p>
          )}
          {range.breakEvenCount > 0 && (
            <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              Custo igual ao preço efetivo em {range.breakEvenCount} {range.breakEvenCount === 1 ? "variação" : "variações"}: venda sem lucro.
            </p>
          )}
        </>
      )}
      {range && pending > 0 && <p className="text-xs text-slate-500">{pending} {pending === 1 ? "variação ainda sem custo" : "variações ainda sem custo"}.</p>}
    </div>
  );
}

/** Live registration summary; financial lines only for roles that can see costs. */
export function ProductSummary({ mode, grid, priceCents, showFinancials }: { mode: "create" | "edit"; grid: GridState; priceCents: bigint | null; showFinancials: boolean }) {
  const cells = presentCells(grid);
  const lines = cells.map(({ cell }) => ({
    quantity: mode === "create" ? (isInt(cell.initialStock) ? Number(cell.initialStock) : 0) : cell.active ? Math.max(cell.stock ?? 0, 0) : 0,
    costCents: toCents(parseMoneyInput(cell.costPrice)),
  }));
  const t = stockTotals(lines, priceCents);
  const stockLabel = mode === "create" ? "estoque inicial" : "estoque disponível";
  const rows: [string, string][] = [
    ["Cores", String(grid.colors.length)],
    ["Tamanhos", String(grid.sizes.length)],
    ["Variações", String(cells.length)],
    [`Peças (${stockLabel})`, t.pieces.toLocaleString("pt-BR")],
  ];
  const money: [string, string, string?][] = [
    [`Custo do ${stockLabel}`, brl(t.costCents)],
    ["Valor potencial de venda", brl(t.revenueCents)],
    ["Lucro bruto potencial", brl(t.profitCents), t.profitCents !== null && t.profitCents < BigInt(0) ? "text-red-700" : undefined],
  ];

  return (
    <section aria-labelledby="summary-title" className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <h2 id="summary-title" className="text-sm font-semibold text-slate-900">
        Resumo do cadastro
      </h2>
      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-slate-500">{label}</dt>
            <dd className="font-semibold tabular-nums text-slate-900">{value}</dd>
          </div>
        ))}
      </dl>
      {showFinancials && (
        <dl className="mt-3 space-y-1.5 border-t border-slate-100 pt-3 text-sm">
          {money.map(([label, value, tone]) => (
            <div key={label} className="flex items-baseline justify-between gap-2">
              <dt className="text-xs text-slate-500">{label}</dt>
              <dd className={`font-semibold tabular-nums ${tone ?? "text-slate-900"}`}>{value}</dd>
            </div>
          ))}
          {t.linesWithoutCost > 0 && <p className="pt-1 text-xs text-amber-700">Lucro indisponível: {t.linesWithoutCost} {t.linesWithoutCost === 1 ? "variação com peças está" : "variações com peças estão"} sem custo.</p>}
          <p className="pt-1 text-xs text-slate-500">Calculado com o custo de cada variação e o preço efetivo.</p>
        </dl>
      )}
    </section>
  );
}
