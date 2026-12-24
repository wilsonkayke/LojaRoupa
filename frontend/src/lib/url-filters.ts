/** Next query string ("" or "?…"): empty values remove the parameter, the others are kept. */
export function patchSearch(search: string, patch: Record<string, string | number | null>): string {
  const next = new URLSearchParams(search);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "") next.delete(k);
    else next.set(k, String(v));
  }
  const s = next.toString();
  return s ? `?${s}` : "";
}

/** A positive integer as written in the URL, or "" when absent or unusable. */
export const positiveInt = (v: string | null) => (v && /^[1-9]\d{0,8}$/.test(v) ? v : "");

/** A real calendar day (YYYY-MM-DD) as written in the URL, or "". */
export function calendarDay(v: string | null): string {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return "";
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? v : "";
}

/** Local calendar day → ISO instant (start or end of that day in the browser's time zone). */
export function dayBoundary(day: string, end: boolean): string | undefined {
  return day ? new Date(`${day}T${end ? "23:59:59.999" : "00:00:00"}`).toISOString() : undefined;
}
