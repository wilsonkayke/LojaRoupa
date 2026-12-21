/** Variant grid state: colors (rows) × sizes (columns). A missing cell = combination does not exist. */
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

export const DEFAULT_MINIMUM_STOCK = "2";
export const SIZE_PRESETS = [
  ["PP", "P", "M", "G", "GG", "XG"],
  ["34", "36", "38", "40", "42", "44", "46"],
  ["ÚNICO"],
] as const;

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

export const emptyGrid = (): GridState => ({ colors: [], sizes: [], cells: {} });

export function newCell(defaults: { costPrice: string; minimumStock: string }): GridCell {
  return { initialStock: "0", sku: "", barcode: "", costPrice: defaults.costPrice, minimumStock: defaults.minimumStock, active: true };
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
