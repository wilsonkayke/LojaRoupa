/** Variant grid state: colors (rows) × sizes (columns). A missing cell = combination does not exist. */
import { parseMoneyInput } from "../../../lib/money";

export interface GridCell {
  /** Existing variant (edit mode). */
  variantId?: number;
  /** Current available stock of an existing variant (read-only). */
  stock?: number;
  hasHistory?: boolean;
  /** Create mode only: quantity for the initial stock entry. */
  initialStock: string;
  sku: string;
  barcode: string;
  costPrice: string;
  minimumStock: string;
  active: boolean;
}

export interface GridState {
  colors: string[];
  sizes: string[];
  cells: Record<string, GridCell>;
}

export interface CellDefaults {
  costPrice: string;
  minimumStock: string;
}

export const DEFAULT_MINIMUM_STOCK = "2";

/** Quick color suggestions; swatches are only visual hints. */
export const COLOR_PRESETS: { name: string; swatch: string }[] = [
  { name: "Preto", swatch: "#111827" },
  { name: "Branco", swatch: "#ffffff" },
  { name: "Azul", swatch: "#2563eb" },
  { name: "Azul-marinho", swatch: "#1e3a8a" },
  { name: "Vermelho", swatch: "#dc2626" },
  { name: "Verde", swatch: "#16a34a" },
  { name: "Amarelo", swatch: "#facc15" },
  { name: "Rosa", swatch: "#ec4899" },
  { name: "Bege", swatch: "#d6c3a1" },
  { name: "Marrom", swatch: "#7c4a2d" },
  { name: "Cinza", swatch: "#9ca3af" },
  { name: "Roxo", swatch: "#7e22ce" },
  { name: "Laranja", swatch: "#f97316" },
];

export const SIZE_GROUPS: { label: string; sizes: string[] }[] = [
  { label: "PP a XG", sizes: ["PP", "P", "M", "G", "GG", "XG"] },
  { label: "34 a 46", sizes: ["34", "36", "38", "40", "42", "44", "46"] },
  { label: "Tamanho único", sizes: ["ÚNICO"] },
];

export const cellKey = (color: string, size: string) => `${color}\u0000${size}`;

const capitalize = (w: string) => (w ? w.charAt(0).toLocaleUpperCase("pt-BR") + w.slice(1).toLocaleLowerCase("pt-BR") : w);

/** Same canonical forms as the API, so the grid shows exactly what will be stored. */
export function normalizeColor(v: string): string {
  return v
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .map((w) => w.split("-").map(capitalize).join("-"))
    .join(" ");
}

export function normalizeSize(v: string): string {
  return v.trim().replace(/\s+/g, " ").toLocaleUpperCase("pt-BR").replace(/\s*\/\s*/g, "/");
}

const sameColor = (a: string, b: string) => a.toLocaleLowerCase("pt-BR") === b.toLocaleLowerCase("pt-BR");
export const hasColor = (grid: GridState, color: string) => grid.colors.some((c) => sameColor(c, normalizeColor(color)));
export const hasSize = (grid: GridState, size: string) => grid.sizes.includes(normalizeSize(size));

/** Swatch of a preset color (by normalized name), if any. */
export function swatchOf(color: string): string | null {
  return COLOR_PRESETS.find((p) => sameColor(normalizeColor(p.name), color))?.swatch ?? null;
}

export const emptyGrid = (): GridState => ({ colors: [], sizes: [], cells: {} });

export function newCell(defaults: CellDefaults): GridCell {
  return { initialStock: "0", sku: "", barcode: "", costPrice: defaults.costPrice, minimumStock: defaults.minimumStock, active: true };
}

/**
 * Adds colors (rows); each new row gets a cell for every current size. Existing
 * rows, quantities and duplicates (after normalization) are left untouched.
 */
export function addColors(grid: GridState, names: string[], defaults: CellDefaults): GridState {
  const colors = [...grid.colors];
  const cells = { ...grid.cells };
  for (const raw of names) {
    const color = normalizeColor(raw);
    if (!color || colors.some((c) => sameColor(c, color))) continue;
    colors.push(color);
    for (const size of grid.sizes) cells[cellKey(color, size)] = newCell(defaults);
  }
  return { ...grid, colors, cells };
}

/** Adds sizes (columns) in one step, same rules as addColors. */
export function addSizes(grid: GridState, names: string[], defaults: CellDefaults): GridState {
  const sizes = [...grid.sizes];
  const cells = { ...grid.cells };
  for (const raw of names) {
    const size = normalizeSize(raw);
    if (!size || sizes.includes(size)) continue;
    sizes.push(size);
    for (const color of grid.colors) cells[cellKey(color, size)] = newCell(defaults);
  }
  return { ...grid, sizes, cells };
}

/** A cell "follows" the default cost when it is blank or equal to it; otherwise its cost is individual. */
export function followsDefault(cellCost: string, defaultCost: string): boolean {
  if (cellCost.trim() === defaultCost.trim()) return true;
  if (!cellCost.trim()) return true;
  const a = parseMoneyInput(cellCost);
  return a !== null && a === parseMoneyInput(defaultCost);
}

/**
 * After any stock movement the cost is the moving average kept by the stock
 * module: the product form shows it read-only and never changes it.
 */
export const costLocked = (c: GridCell) => !!c.variantId && !!c.hasHistory;

/** Variants whose cost differs from the default (they are never overwritten silently). */
export function individualCostCount(grid: GridState, defaultCost: string): number {
  return Object.values(grid.cells).filter((c) => !costLocked(c) && !followsDefault(c.costPrice, defaultCost)).length;
}

/**
 * Changes the default cost. Cells that followed the previous default move to
 * the new one; individual costs are replaced only with `overwriteIndividual`
 * (the UI asks for confirmation first).
 */
export function applyDefaultCost(grid: GridState, previous: string, next: string, overwriteIndividual = false): GridState {
  const cells: Record<string, GridCell> = {};
  for (const [k, c] of Object.entries(grid.cells)) {
    cells[k] = !costLocked(c) && (overwriteIndividual || followsDefault(c.costPrice, previous)) ? { ...c, costPrice: next } : c;
  }
  return { ...grid, cells };
}

export function presentCells(grid: GridState): { color: string; size: string; cell: GridCell }[] {
  const out: { color: string; size: string; cell: GridCell }[] = [];
  for (const color of grid.colors) {
    for (const size of grid.sizes) {
      const cell = grid.cells[cellKey(color, size)];
      if (cell) out.push({ color, size, cell });
    }
  }
  return out;
}

export const isInt = (v: string) => /^\d+$/.test(v.trim());
