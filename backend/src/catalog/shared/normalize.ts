/**
 * Canonical forms for catalog text. Applied by the services before every write
 * so that values differing only in spaces or letter case collapse to one form
 * (and the database unique constraints then catch real duplicates).
 */

/** Trims and collapses internal whitespace. */
export function collapseSpaces(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ');
}

/** Optional free text: blank becomes null. */
export function optionalText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const v = collapseSpaces(value);
  return v === '' ? null : v;
}

const capitalize = (word: string) =>
  word === '' ? word : word.charAt(0).toLocaleUpperCase('pt-BR') + word.slice(1).toLocaleLowerCase('pt-BR');

/** "  azul   MARINHO " → "Azul Marinho"; "off-white" → "Off-White". */
export function normalizeColor(value: string): string {
  return collapseSpaces(value)
    .split(' ')
    .map((w) => w.split('-').map(capitalize).join('-'))
    .join(' ');
}

/** " gg " → "GG"; "38 / 39" → "38/39"; keeps textual sizes such as "ÚNICO". */
export function normalizeSize(value: string): string {
  return collapseSpaces(value).toLocaleUpperCase('pt-BR').replace(/\s*\/\s*/g, '/');
}

export const SKU_PATTERN = /^[A-Z0-9][A-Z0-9._-]{0,63}$/;
export const BARCODE_PATTERN = /^[0-9A-Z-]{1,64}$/;

/** Manual SKU: upper case, inner spaces become "-". Returns null if the result is not a valid SKU. */
export function normalizeSku(value: string): string | null {
  const v = collapseSpaces(value).toUpperCase().replace(/ /g, '-');
  return SKU_PATTERN.test(v) ? v : null;
}

/** Barcode stays textual (leading zeros preserved). Blank → null; invalid → undefined. */
export function normalizeBarcode(value: string | null | undefined): string | null | undefined {
  if (value === null || value === undefined) return null;
  const v = value.trim().toUpperCase();
  if (v === '') return null;
  return BARCODE_PATTERN.test(v) ? v : undefined;
}

/** ASCII slug part for generated SKUs: "Azul Marinho" → "AZUL-MARINHO". */
export function skuPart(value: string, max: number): string {
  const slug = value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return slug === '' ? 'X' : slug;
}

/** Readable, deterministic SKU base: P<productId>-<COLOR>-<SIZE>. */
export function generatedSkuBase(productId: number, color: string, size: string): string {
  return `P${productId}-${skuPart(color, 16)}-${skuPart(size, 10)}`;
}
