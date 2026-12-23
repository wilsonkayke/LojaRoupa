"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, History, Search, Timer } from "lucide-react";
import { errorMessage } from "../../../lib/errors";
import { formatRemaining, remainingMs } from "../../../lib/stock-math";
import { RESERVATION_LABEL, stockApi, type ReservationQuery, type ReservationStatus, type ReservationSummary, type StockReservation } from "../../../lib/stock";
import { Thumb } from "../catalog/shared";
import { Select } from "../ui/Fields";
import { EmptyState, PageHeader, Pagination } from "../ui/Misc";
import { Alert, ErrorState, Spinner } from "../ui/States";

const STATES = Object.keys(RESERVATION_LABEL) as ReservationStatus[];
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const time = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const CHANNEL: Record<StockReservation["channel"], string> = { SITE: "Site", WHATSAPP: "WhatsApp", PDV: "PDV" };
const REFRESH_MS = 30_000;

function dayBoundary(day: string | undefined, end: boolean): string | undefined {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const d = new Date(`${day}T${end ? "23:59:59.999" : "00:00:00"}`);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

const STATUS_STYLE: Record<ReservationStatus, string> = {
  ACTIVE: "border-indigo-200 bg-indigo-50 text-indigo-800",
  CONSUMED: "border-emerald-200 bg-emerald-50 text-emerald-800",
  RELEASED: "border-slate-200 bg-slate-50 text-slate-700",
  EXPIRED: "border-amber-200 bg-amber-50 text-amber-900",
};

function Indicator({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "amber" | "red" }) {
  const color = tone === "red" ? "text-red-700" : tone === "amber" ? "text-amber-700" : "text-slate-900";
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={`mt-0.5 text-lg font-semibold tabular-nums ${color}`}>{value}</p>
      {hint && <p className="text-[11px] leading-tight text-slate-500">{hint}</p>}
    </div>
  );
}

/** Countdown for display only: the server decides whether a reservation is still valid. */
function Remaining({ r, offset, now }: { r: StockReservation; offset: number; now: number }) {
  if (r.status !== "ACTIVE") return <span className="text-slate-400">—</span>;
  const ms = r.overdue ? 0 : remainingMs(r.expiresAt, offset, now);
  if (ms === 0) {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-red-700">
        <Timer className="size-3.5" aria-hidden />
        Vencida — aguardando liberação
      </span>
    );
  }
  const soon = ms <= 5 * 60_000;
  return (
    <span className={`inline-flex items-center gap-1 tabular-nums ${soon ? "font-semibold text-amber-700" : "text-slate-700"}`}>
      <Timer className="size-3.5" aria-hidden />
      {formatRemaining(ms)}
      {soon && <span className="sr-only"> (próxima do vencimento)</span>}
    </span>
  );
}

/** Read-only view of stock reservations (OWNER and MANAGER). No customer data is shown. */
export function ReservationsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [searchText, setSearchText] = useState(params.get("busca") ?? "");
  const [orderText, setOrderText] = useState(params.get("pedido") ?? "");
  /** offset = server clock − browser clock when the page was fetched (countdown only). */
  const [result, setResult] = useState<{ key: string; data?: Awaited<ReturnType<typeof stockApi.reservations>>; offset?: number; error?: string } | null>(null);
  const [summary, setSummary] = useState<ReservationSummary | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const query = useMemo<ReservationQuery>(() => {
    const p = (k: string) => params.get(k) ?? undefined;
    const order = p("pedido");
    return {
      orderId: order && /^\d+$/.test(order) ? Number(order) : undefined,
      search: p("busca"),
      status: STATES.includes(p("situacao") as ReservationStatus) ? (p("situacao") as ReservationStatus) : undefined,
      from: dayBoundary(p("de"), false),
      to: dayBoundary(p("ate"), true),
      page: p("pagina") ? Math.max(1, Number(p("pagina"))) : 1,
      pageSize: 30,
    };
  }, [params]);
  const requestKey = JSON.stringify([query, reloadKey]);

  function setParam(updates: Record<string, string | null>, resetPage = true) {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(updates)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if (resetPage) next.delete("pagina");
    const s = next.toString();
    router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
  }

  useEffect(() => {
    const t = setTimeout(() => {
      const busca = searchText.trim();
      const pedido = orderText.replace(/\D/g, "");
      if ((params.get("busca") ?? "") !== busca || (params.get("pedido") ?? "") !== pedido) setParam({ busca: busca || null, pedido: pedido || null });
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the typed text triggers the debounce
  }, [searchText, orderText]);

  useEffect(() => {
    let alive = true;
    stockApi.reservations(query).then(
      (page) => alive && setResult({ key: requestKey, data: page, offset: new Date(page.serverTime).getTime() - Date.now() }),
      (err: unknown) => alive && setResult((prev) => ({ key: requestKey, data: prev?.data, offset: prev?.offset, error: errorMessage(err) })),
    );
    stockApi.reservationSummary().then((s) => alive && setSummary(s), () => undefined);
    return () => {
      alive = false;
    };
  }, [query, requestKey]);

  // Countdown tick and periodic refresh (status changes are decided by the server).
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const refresh = setInterval(() => {
      if (document.visibilityState === "visible") setReloadKey((k) => k + 1);
    }, REFRESH_MS);
    return () => {
      clearInterval(tick);
      clearInterval(refresh);
    };
  }, []);

  const data = result?.data ?? null;
  const loading = result?.key !== requestKey;
  const loadError = !loading ? (result?.error ?? null) : null;
  const filtered = !!(query.orderId || query.search || query.status || query.from || query.to);
  const n = (v: number | undefined) => (v === undefined ? "—" : v.toLocaleString("pt-BR"));

  return (
    <div>
      <Link href="/admin/estoque" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900">
        <ArrowLeft className="size-4" aria-hidden />
        Estoque
      </Link>
      <PageHeader
        title="Reservas de estoque"
        description="Reservas criadas na finalização dos pedidos, válidas por 30 minutos. Expiram automaticamente e liberam as peças; a validade final é sempre conferida pelo servidor."
      />

      <section aria-label="Indicadores de reservas" className="mb-5 grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Indicator label="Reservas ativas" value={n(summary?.activeReservations)} hint={summary ? `${n(summary.activeOrders)} pedido(s)` : undefined} />
        <Indicator label="Peças reservadas" value={n(summary?.reservedPieces)} />
        <Indicator
          label="Próximas do vencimento"
          value={n(summary?.expiringSoon)}
          hint={summary ? `em até ${summary.expiringSoonMinutes} min${summary.overdueAwaiting ? ` · ${n(summary.overdueAwaiting)} vencida(s) aguardando liberação` : ""}` : undefined}
          tone={summary?.expiringSoon || summary?.overdueAwaiting ? "amber" : undefined}
        />
        <Indicator label="Expiradas hoje" value={n(summary?.expiredToday)} />
      </section>

      <div className="mb-4 grid gap-2 rounded-lg border border-slate-200 bg-white p-3 shadow-sm sm:grid-cols-2 lg:grid-cols-[9rem_minmax(0,2fr)_repeat(3,minmax(0,1fr))]">
        <div>
          <label htmlFor="res-order" className="sr-only">
            Número do pedido
          </label>
          <input
            id="res-order"
            inputMode="numeric"
            value={orderText}
            onChange={(e) => setOrderText(e.target.value.replace(/\D/g, "").slice(0, 9))}
            placeholder="Pedido nº"
            className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-sm tabular-nums focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
          />
        </div>
        <div className="relative">
          <label htmlFor="res-search" className="sr-only">
            Pesquisar por produto, SKU ou código de barras
          </label>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <input
            id="res-search"
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Produto, SKU ou código de barras"
            className="h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
          />
        </div>
        <Select label="Situação" hideLabel value={params.get("situacao") ?? ""} onChange={(e) => setParam({ situacao: e.target.value || null })}>
          <option value="">Todas as situações</option>
          {STATES.map((s) => (
            <option key={s} value={s}>
              {RESERVATION_LABEL[s]}
            </option>
          ))}
        </Select>
        <div>
          <label htmlFor="res-from" className="sr-only">
            Reservadas a partir de
          </label>
          <input id="res-from" type="date" value={params.get("de") ?? ""} onChange={(e) => setParam({ de: e.target.value || null })} title="Reservadas a partir de" className="h-10 w-full rounded-md border border-slate-300 bg-white px-2 text-sm" />
        </div>
        <div>
          <label htmlFor="res-to" className="sr-only">
            Reservadas até
          </label>
          <input id="res-to" type="date" value={params.get("ate") ?? ""} onChange={(e) => setParam({ ate: e.target.value || null })} title="Reservadas até" className="h-10 w-full rounded-md border border-slate-300 bg-white px-2 text-sm" />
        </div>
      </div>

      {loadError && !data ? (
        <ErrorState title="Não foi possível carregar as reservas" description={loadError} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : !data ? (
        <div className="flex justify-center py-16">
          <Spinner />
        </div>
      ) : data.items.length === 0 ? (
        <EmptyState
          icon={Timer}
          title={filtered ? "Nenhuma reserva encontrada" : "Nenhuma reserva registrada"}
          description={filtered ? "Ajuste os filtros ou o período." : "As reservas aparecem aqui quando um pedido é finalizado."}
        />
      ) : (
        <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm" aria-busy={loading}>
          {loadError && (
            <div className="p-3">
              <Alert>{loadError}</Alert>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1040px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                  <th className="px-3 py-2">Pedido</th>
                  <th className="px-2 py-2">Produto</th>
                  <th className="px-2 py-2">Cor</th>
                  <th className="px-2 py-2">Tamanho</th>
                  <th className="px-2 py-2">SKU</th>
                  <th className="px-2 py-2 text-right">Qtd.</th>
                  <th className="px-2 py-2">Reservada em</th>
                  <th className="px-2 py-2">Expira às</th>
                  <th className="px-2 py-2">Tempo restante</th>
                  <th className="px-2 py-2">Situação</th>
                  <th className="w-10 px-2 py-2">
                    <span className="sr-only">Histórico</span>
                  </th>
                </tr>
              </thead>
              <tbody className={`divide-y divide-slate-100 ${loading ? "opacity-60" : ""}`}>
                {data.items.map((r) => (
                  <tr key={r.id} className={r.status === "ACTIVE" ? "" : "text-slate-500"}>
                    <td className="whitespace-nowrap px-3 py-1.5">
                      <span className="font-semibold tabular-nums text-slate-800">#{r.orderId}</span>
                      <span className="block text-xs text-slate-500">{CHANNEL[r.channel]}</span>
                    </td>
                    <td className="px-2 py-1.5">
                      <span className="flex items-center gap-2">
                        <Thumb url={r.product.imageUrl} alt={r.product.name} size="sm" />
                        <Link href={`/admin/produtos/${r.product.id}`} className="font-medium text-slate-800 hover:underline">
                          {r.product.name}
                        </Link>
                      </span>
                    </td>
                    <td className="px-2 py-1.5">{r.variant.color}</td>
                    <td className="px-2 py-1.5">{r.variant.size}</td>
                    <td className="px-2 py-1.5 font-mono text-xs">{r.variant.sku}</td>
                    <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{r.quantity}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 tabular-nums">{dateTime.format(new Date(r.createdAt))}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 tabular-nums">{time.format(new Date(r.expiresAt))}</td>
                    <td className="whitespace-nowrap px-2 py-1.5">
                      <Remaining r={r} offset={result?.offset ?? 0} now={now} />
                    </td>
                    <td className="px-2 py-1.5">
                      <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[r.status]}`}>{RESERVATION_LABEL[r.status]}</span>
                      {r.resolvedAt && <span className="mt-0.5 block text-[11px] text-slate-500">em {dateTime.format(new Date(r.resolvedAt))}</span>}
                    </td>
                    <td className="px-2 py-1.5">
                      <Link
                        href={`/admin/estoque/historico?pedido=${r.orderId}`}
                        className="inline-flex rounded p-1 text-slate-500 hover:bg-indigo-50 hover:text-indigo-700"
                        aria-label={`Histórico de estoque do pedido ${r.orderId}`}
                        title="Histórico do pedido"
                      >
                        <History className="size-4" aria-hidden />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="border-t border-slate-100 px-3 py-2">
            <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={(p) => setParam({ pagina: p > 1 ? String(p) : null }, false)} disabled={loading} />
          </div>
        </div>
      )}
    </div>
  );
}
