"use client";

import { useState } from "react";
import { Plus, Wand2, X } from "lucide-react";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Fields";
import { Badge } from "../ui/Misc";
import { formatBRL, parseMoneyInput } from "../../../lib/money";
import { formatPct, fromCents, margin, toCents } from "../../../lib/pricing";
import {
  addColors,
  addSizes,
  cellKey,
  COLOR_PRESETS,
  costLocked,
  hasColor,
  hasSize,
  isInt,
  newCell,
  normalizeColor,
  normalizeSize,
  presentCells,
  SIZE_GROUPS,
  swatchOf,
  type CellDefaults,
  type GridCell,
  type GridState,
} from "./grid";

interface Props {
  mode: "create" | "edit";
  grid: GridState;
  onChange: (grid: GridState) => void;
  defaults: CellDefaults;
  errors: Record<string, string>;
}

function Swatch({ color, className = "size-3.5" }: { color: string | null; className?: string }) {
  if (!color) return null;
  return <span aria-hidden className={`inline-block shrink-0 rounded-full border border-slate-300 ${className}`} style={{ backgroundColor: color }} />;
}

const cellInput =
  "h-8 w-full rounded border border-slate-300 bg-white px-1.5 text-center text-sm tabular-nums focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20";

/**
 * Colors × sizes matrix. Create mode: each existing cell holds its initial
 * stock. Edit mode: balances are read-only (stock changes belong to the stock
 * module); new combinations can be added and start at zero.
 */
export function VariantGrid({ mode, grid, onChange, defaults, errors }: Props) {
  const [colorText, setColorText] = useState("");
  const [sizeText, setSizeText] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  const lockedColor = (color: string) => grid.sizes.some((s) => grid.cells[cellKey(color, s)]?.variantId);
  const lockedSize = (size: string) => grid.colors.some((c) => grid.cells[cellKey(c, size)]?.variantId);

  function addColor() {
    const color = normalizeColor(colorText);
    if (!color) return;
    if (hasColor(grid, color)) {
      setLocalError(`A cor "${color}" já está na grade.`);
      return;
    }
    if (color.length > 40) {
      setLocalError("O nome da cor deve ter até 40 caracteres.");
      return;
    }
    // A new color starts with every current size; filled quantities are kept.
    onChange(addColors(grid, [color], defaults));
    setColorText("");
    setLocalError(null);
  }

  function addSize(raw: string) {
    const size = normalizeSize(raw);
    if (!size) return;
    if (hasSize(grid, size)) {
      setLocalError(`O tamanho "${size}" já está na grade.`);
      return;
    }
    if (size.length > 20) {
      setLocalError("O tamanho deve ter até 20 caracteres.");
      return;
    }
    onChange(addSizes(grid, [size], defaults));
    setSizeText("");
    setLocalError(null);
  }

  function removeColor(color: string) {
    const cells = { ...grid.cells };
    for (const size of grid.sizes) delete cells[cellKey(color, size)];
    onChange({ ...grid, colors: grid.colors.filter((c) => c !== color), cells });
  }

  function removeSize(size: string) {
    const cells = { ...grid.cells };
    for (const color of grid.colors) delete cells[cellKey(color, size)];
    onChange({ ...grid, sizes: grid.sizes.filter((s) => s !== size), cells });
  }

  function toggleCell(color: string, size: string) {
    const key = cellKey(color, size);
    const cells = { ...grid.cells };
    if (cells[key]) delete cells[key];
    else cells[key] = newCell(defaults);
    onChange({ ...grid, cells });
  }

  function fillMissing() {
    const cells = { ...grid.cells };
    for (const color of grid.colors) for (const size of grid.sizes) cells[cellKey(color, size)] ??= newCell(defaults);
    onChange({ ...grid, cells });
  }

  function setStock(color: string, size: string, value: string) {
    const key = cellKey(color, size);
    onChange({ ...grid, cells: { ...grid.cells, [key]: { ...grid.cells[key]!, initialStock: value.replace(/\D/g, "").slice(0, 6) } } });
  }

  const qty = (cell: GridCell | undefined) => {
    if (!cell) return 0;
    if (mode === "edit") return cell.stock ?? 0;
    return isInt(cell.initialStock) ? Number(cell.initialStock) : 0;
  };
  const rowTotal = (color: string) => grid.sizes.reduce((n, s) => n + qty(grid.cells[cellKey(color, s)]), 0);
  const colTotal = (size: string) => grid.colors.reduce((n, c) => n + qty(grid.cells[cellKey(c, size)]), 0);
  const total = grid.colors.reduce((n, c) => n + rowTotal(c), 0);
  const missing = grid.colors.length * grid.sizes.length - presentCells(grid).length;
  const totalLabel = mode === "create" ? "Estoque inicial" : "Disponível";

  return (
    <div className="space-y-4">
      <div className="grid gap-3 lg:grid-cols-2">
        <div>
          <label htmlFor="grid-add-color" className="mb-1.5 block text-sm font-medium text-slate-700">
            Adicionar cor
          </label>
          <div className="flex gap-2">
            <input
              id="grid-add-color"
              value={colorText}
              onChange={(e) => setColorText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addColor();
                }
              }}
              placeholder="Outra cor ou bicolor: Vinho, Preto-Branco"
              maxLength={40}
              className="h-10 min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-3 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
            />
            <Button variant="secondary" onClick={addColor} disabled={!colorText.trim()}>
              <Plus className="size-4" aria-hidden />
              Cor
            </Button>
          </div>
        </div>
        <div>
          <label htmlFor="grid-add-size" className="mb-1.5 block text-sm font-medium text-slate-700">
            Adicionar tamanho
          </label>
          <div className="flex gap-2">
            <input
              id="grid-add-size"
              value={sizeText}
              onChange={(e) => setSizeText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addSize(sizeText);
                }
              }}
              placeholder="Outro tamanho: 48, 38/39, Infantil 4"
              maxLength={20}
              className="h-10 min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-3 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
            />
            <Button variant="secondary" onClick={() => addSize(sizeText)} disabled={!sizeText.trim()}>
              <Plus className="size-4" aria-hidden />
              Tamanho
            </Button>
          </div>
        </div>
      </div>
      <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50/60 p-3">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Cores sugeridas">
          <span className="w-16 shrink-0 text-xs font-medium text-slate-500">Cores</span>
          {COLOR_PRESETS.map((p) => {
            const added = hasColor(grid, p.name);
            return (
              <button
                key={p.name}
                type="button"
                onClick={() => onChange(addColors(grid, [p.name], defaults))}
                disabled={added}
                aria-pressed={added}
                className="inline-flex h-7 items-center gap-1.5 rounded-full border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:border-indigo-400 hover:text-indigo-700 focus-visible:outline-2 focus-visible:outline-indigo-600 disabled:cursor-default disabled:border-indigo-200 disabled:bg-indigo-50 disabled:text-indigo-700"
              >
                <Swatch color={p.swatch} className="size-3" />
                {p.name}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Tamanhos sugeridos">
          <span className="w-16 shrink-0 text-xs font-medium text-slate-500">Tamanhos</span>
          {SIZE_GROUPS.map((g) => {
            const missing = g.sizes.filter((s) => !hasSize(grid, s));
            return (
              <button
                key={g.label}
                type="button"
                onClick={() => onChange(addSizes(grid, g.sizes, defaults))}
                disabled={!missing.length}
                title={`Adiciona ${g.sizes.join(", ")}`}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-indigo-200 bg-white px-2.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-indigo-600 disabled:cursor-default disabled:border-slate-200 disabled:text-slate-400"
              >
                <Plus className="size-3" aria-hidden />
                {g.label}
              </button>
            );
          })}
          <span className="mx-1 h-4 w-px bg-slate-300" aria-hidden />
          {SIZE_GROUPS.flatMap((g) => g.sizes).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => addSize(s)}
              disabled={hasSize(grid, s)}
              className="h-7 min-w-8 rounded border border-slate-300 bg-white px-1.5 text-xs font-medium text-slate-700 hover:border-indigo-400 hover:text-indigo-700 focus-visible:outline-2 focus-visible:outline-indigo-600 disabled:cursor-default disabled:border-slate-200 disabled:text-slate-300"
            >
              {s === "ÚNICO" ? "Único" : s}
            </button>
          ))}
        </div>
      </div>
      {localError && (
        <p role="alert" className="text-xs text-red-600">
          {localError}
        </p>
      )}
      {errors.grid && (
        <p role="alert" className="text-sm text-red-600">
          {errors.grid}
        </p>
      )}

      {grid.colors.length === 0 || grid.sizes.length === 0 ? (
        <div className="rounded-md border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">
          Adicione ao menos uma cor e um tamanho para montar a grade.
        </div>
      ) : (
        <>
          <div className="overflow-x-auto rounded-md border border-slate-200">
            <table className="w-full min-w-max border-collapse text-sm">
              <caption className="sr-only">
                Grade de variações: cores nas linhas, tamanhos nas colunas. {mode === "create" ? "Cada célula informa o estoque inicial." : "Saldos somente leitura."}
              </caption>
              <thead>
                <tr className="bg-slate-50 text-xs text-slate-600">
                  <th scope="col" className="sticky left-0 z-10 min-w-36 bg-slate-50 px-3 py-2 text-left font-medium">
                    Cor \ Tamanho
                  </th>
                  {grid.sizes.map((size) => (
                    <th key={size} scope="col" className="min-w-20 px-2 py-2 font-semibold text-slate-800">
                      <span className="inline-flex items-center gap-1">
                        {size}
                        {!lockedSize(size) && (
                          <button type="button" onClick={() => removeSize(size)} className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700" aria-label={`Remover tamanho ${size}`}>
                            <X className="size-3" aria-hidden />
                          </button>
                        )}
                      </span>
                    </th>
                  ))}
                  <th scope="col" className="min-w-20 bg-slate-100 px-3 py-2 font-medium">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody>
                {grid.colors.map((color) => (
                  <tr key={color} className="border-t border-slate-100">
                    <th scope="row" className="sticky left-0 z-10 bg-white px-3 py-1.5 text-left font-medium text-slate-800">
                      <span className="inline-flex items-center gap-1.5">
                        <Swatch color={swatchOf(color)} />
                        {color}
                        {!lockedColor(color) && (
                          <button type="button" onClick={() => removeColor(color)} className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label={`Remover cor ${color}`}>
                            <X className="size-3" aria-hidden />
                          </button>
                        )}
                      </span>
                    </th>
                    {grid.sizes.map((size) => {
                      const cell = grid.cells[cellKey(color, size)];
                      const label = `${color} / ${size}`;
                      if (!cell) {
                        return (
                          <td key={size} className="px-1.5 py-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => toggleCell(color, size)}
                              className="flex h-8 w-full items-center justify-center rounded border border-dashed border-slate-300 text-slate-400 hover:border-indigo-400 hover:text-indigo-600"
                              aria-label={`Criar combinação ${label}`}
                              title="Combinação inexistente — clique para criar"
                            >
                              <Plus className="size-3.5" aria-hidden />
                            </button>
                          </td>
                        );
                      }
                      if (cell.variantId) {
                        const low = cell.active && (cell.stock ?? 0) <= Number(cell.minimumStock || 0);
                        return (
                          <td key={size} className="px-1.5 py-1.5 text-center">
                            <span
                              className={`flex h-8 items-center justify-center rounded border text-sm tabular-nums ${
                                !cell.active
                                  ? "border-slate-200 bg-slate-100 text-slate-400 line-through"
                                  : (cell.stock ?? 0) <= 0
                                    ? "border-red-200 bg-red-50 text-red-700"
                                    : low
                                      ? "border-amber-200 bg-amber-50 text-amber-800"
                                      : "border-slate-200 bg-slate-50 text-slate-800"
                              }`}
                              title={`${label}: ${cell.stock ?? 0} disponível(is)${cell.active ? "" : " (inativa)"}`}
                            >
                              {cell.stock ?? 0}
                            </span>
                          </td>
                        );
                      }
                      return (
                        <td key={size} className="px-1.5 py-1.5">
                          <div className="relative">
                            {mode === "create" ? (
                              <input
                                inputMode="numeric"
                                aria-label={`Estoque inicial ${label}`}
                                value={cell.initialStock}
                                onChange={(e) => setStock(color, size, e.target.value)}
                                onFocus={(e) => e.target.select()}
                                className={`${cellInput} pr-5 ${errors[cellKey(color, size)] ? "border-red-500" : ""}`}
                              />
                            ) : (
                              <span className="flex h-8 items-center justify-center rounded border border-indigo-200 bg-indigo-50 pr-4 text-xs font-medium text-indigo-700">novo</span>
                            )}
                            <button
                              type="button"
                              onClick={() => toggleCell(color, size)}
                              className="absolute right-0.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                              aria-label={`Remover combinação ${label}`}
                            >
                              <X className="size-3" aria-hidden />
                            </button>
                          </div>
                        </td>
                      );
                    })}
                    <td className="bg-slate-50 px-3 py-1.5 text-center font-medium tabular-nums text-slate-800">{rowTotal(color)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-slate-200 bg-slate-100 text-sm font-medium">
                  <th scope="row" className="sticky left-0 z-10 bg-slate-100 px-3 py-2 text-left text-slate-700">
                    Total
                  </th>
                  {grid.sizes.map((size) => (
                    <td key={size} className="px-2 py-2 text-center tabular-nums text-slate-800">
                      {colTotal(size)}
                    </td>
                  ))}
                  <td className="px-3 py-2 text-center tabular-nums text-slate-900" aria-label={`${totalLabel} total`}>
                    {total}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-3 rounded border border-dashed border-slate-400" aria-hidden /> combinação inexistente
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-3 rounded border border-slate-300 bg-white" aria-hidden /> {mode === "create" ? "existe (0 = sem estoque inicial)" : "novo / existente"}
              </span>
              {mode === "edit" && <span>Saldos somente leitura: alterações de estoque serão feitas no módulo de estoque.</span>}
            </span>
            {missing > 0 && (
              <Button variant="ghost" className="h-8 px-2 text-xs" onClick={fillMissing}>
                <Wand2 className="size-3.5" aria-hidden />
                Criar as {missing} combinações restantes
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Per-variant SKU, barcode, cost and minimum stock, with "apply to all" helpers. */
export function VariantDetails({
  mode,
  grid,
  onChange,
  errors,
  priceCents,
}: {
  mode: "create" | "edit";
  grid: GridState;
  onChange: (grid: GridState) => void;
  errors: Record<string, string>;
  /** Effective unit price, for the per-variant margin column. */
  priceCents: bigint | null;
}) {
  const [bulkMin, setBulkMin] = useState("");
  const rows = presentCells(grid);
  if (!rows.length) return null;

  const patch = (color: string, size: string, p: Partial<GridCell>) => {
    const key = cellKey(color, size);
    onChange({ ...grid, cells: { ...grid.cells, [key]: { ...grid.cells[key]!, ...p } } });
  };
  const applyAll = (p: Partial<GridCell>) => {
    const cells = { ...grid.cells };
    for (const { color, size } of rows) cells[cellKey(color, size)] = { ...cells[cellKey(color, size)]!, ...p };
    onChange({ ...grid, cells });
  };
  const input =
    "h-8 w-full rounded border border-slate-300 bg-white px-2 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20 disabled:bg-slate-50 disabled:text-slate-500";

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3 rounded-md border border-slate-200 bg-slate-50 p-3">
        <div className="w-36">
          <label htmlFor="bulk-min" className="mb-1 block text-xs font-medium text-slate-600">
            Estoque mínimo padrão
          </label>
          <input id="bulk-min" inputMode="numeric" value={bulkMin} onChange={(e) => setBulkMin(e.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="2" className={input} />
        </div>
        <Button variant="secondary" className="h-8 text-xs" disabled={!bulkMin.trim()} onClick={() => applyAll({ minimumStock: bulkMin.trim() })}>
          Aplicar mínimo a todas
        </Button>
        <p className="basis-full text-xs text-slate-500 sm:ml-auto sm:basis-auto">O custo padrão fica em Preços e custos; aqui ficam os custos individuais.</p>
      </div>
      <div className="overflow-x-auto rounded-md border border-slate-200">
        <table className="w-full min-w-[860px] text-sm">
          <thead>
            <tr className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
              <th className="px-3 py-2">Variação</th>
              <th className="px-2 py-2">SKU</th>
              <th className="px-2 py-2">Código de barras</th>
              <th className="w-32 px-2 py-2">Custo (R$)</th>
              <th className="w-28 px-2 py-2">Estoque mín.</th>
              <th className="w-32 px-2 py-2">Margem</th>
              {mode === "edit" && <th className="w-24 px-3 py-2">Ativa</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map(({ color, size, cell }) => {
              const key = cellKey(color, size);
              const label = `${color} / ${size}`;
              const skuLocked = !!cell.variantId && !!cell.hasHistory;
              return (
                <tr key={key} className={cell.active ? "" : "bg-slate-50 text-slate-500"}>
                  <td className="whitespace-nowrap px-3 py-1.5 font-medium text-slate-800">
                    {label}
                    {mode === "edit" && !cell.variantId && (
                      <span className="ml-2">
                        <Badge tone="indigo">nova</Badge>
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      aria-label={`SKU ${label}`}
                      value={cell.sku}
                      onChange={(e) => patch(color, size, { sku: e.target.value.toUpperCase() })}
                      placeholder="Gerado automaticamente"
                      maxLength={64}
                      disabled={skuLocked}
                      title={skuLocked ? "SKU bloqueado: a variação já possui movimentações ou vendas." : undefined}
                      className={`${input} font-mono text-xs ${errors[`${key}:sku`] ? "border-red-500" : ""}`}
                    />
                    {errors[`${key}:sku`] && <p className="mt-0.5 text-xs text-red-600">{errors[`${key}:sku`]}</p>}
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      aria-label={`Código de barras ${label}`}
                      value={cell.barcode}
                      onChange={(e) => patch(color, size, { barcode: e.target.value.toUpperCase() })}
                      placeholder="Opcional"
                      inputMode="numeric"
                      maxLength={64}
                      className={`${input} font-mono text-xs ${errors[`${key}:barcode`] ? "border-red-500" : ""}`}
                    />
                    {errors[`${key}:barcode`] && <p className="mt-0.5 text-xs text-red-600">{errors[`${key}:barcode`]}</p>}
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      aria-label={`Custo ${label}`}
                      inputMode="decimal"
                      value={cell.costPrice}
                      onChange={(e) => patch(color, size, { costPrice: e.target.value })}
                      placeholder="0,00"
                      disabled={costLocked(cell)}
                      title={costLocked(cell) ? "Custo médio controlado pelo estoque: a variação já possui movimentações." : undefined}
                      className={`${input} tabular-nums ${errors[`${key}:cost`] ? "border-red-500" : ""}`}
                    />
                    {errors[`${key}:cost`] && <p className="mt-0.5 text-xs text-red-600">{errors[`${key}:cost`]}</p>}
                  </td>
                  <td className="px-2 py-1.5">
                    <input
                      aria-label={`Estoque mínimo ${label}`}
                      inputMode="numeric"
                      value={cell.minimumStock}
                      onChange={(e) => patch(color, size, { minimumStock: e.target.value.replace(/\D/g, "").slice(0, 6) })}
                      className={`${input} tabular-nums ${errors[`${key}:min`] ? "border-red-500" : ""}`}
                    />
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-xs tabular-nums">
                    <VariantMargin priceCents={priceCents} cost={cell.costPrice} />
                  </td>
                  {mode === "edit" && (
                    <td className="px-3 py-1.5">
                      {cell.variantId ? <Switch label={cell.active ? "Sim" : "Não"} checked={cell.active} onChange={(v) => patch(color, size, { active: v })} /> : "—"}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function VariantMargin({ priceCents, cost }: { priceCents: bigint | null; cost: string }) {
  const c = toCents(parseMoneyInput(cost));
  if (priceCents === null || c === null) return <span className="text-slate-400">—</span>;
  const m = margin(priceCents, c);
  const tone = m.status === "loss" ? "font-semibold text-red-700" : m.status === "break_even" ? "font-medium text-amber-700" : "text-slate-700";
  return (
    <span className={tone} title={`Lucro bruto unitário: ${formatBRL(fromCents(m.profitCents))}`}>
      {formatPct(m.marginPct)}
    </span>
  );
}
