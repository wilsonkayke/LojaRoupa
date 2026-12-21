/**
 * Admin panel configuration. NEXT_PUBLIC_* values are inlined at build time,
 * so they must never hold secrets.
 */
const DEFAULT_API_URL = "http://localhost:3001";

function normalizeUrl(value: string | undefined): string {
  const url = (value ?? "").trim() || DEFAULT_API_URL;
  return url.replace(/\/+$/, "");
}

export const adminConfig = {
  apiUrl: normalizeUrl(process.env.NEXT_PUBLIC_API_URL),
  storeName: process.env.NEXT_PUBLIC_STORE_NAME?.trim() || "LojaRoupa",
} as const;
