"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowDownCircle, ArrowUpCircle, Eye, Landmark, Lock, Unlock } from "lucide-react";
import { DATETIME_FORMAT, formatBusinessDate, TIME_FORMAT } from "../../../lib/cash-form";
import { cashApi, isFullSession, type CashMovement, type CashSession, type CashSessionPage, type CashSessionQuery } from "../../../lib/cash";
import { errorMessage } from "../../../lib/errors";
import { formatBRL } from "../../../lib/money";
import { useAuth } from "../AuthProvider";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Select } from "../ui/Fields";
import { Card, EmptyState, PageHeader, Pagination } from "../ui/Misc";
import { Alert, ErrorState, Spinner } from "../ui/States";
import { TextField } from "../ui/TextField";
import { CloseCashDialog, MovementDialog, OpenCashDialog } from "./CashDialogs";
import { CashStatusBadge } from "./shared";
import { useCurrentCash } from "./useCurrentCash";

const dt = (iso: string | null) => (iso ? DATETIME_FORMAT.format(new Date(iso)) : "—");

function Indicator({ label, value, tone }: { label: string; value: string; tone?: "strong" }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className={`mt-1 tabular-nums text-slate-900 ${tone === "strong" ? "text-2xl font-bold" : "text-xl font-semibold"}`}>{value}</p>
    </div>
  );
}

function DifferenceText({ value }: { value: string | null }) {
  if (value === null) return <span className="text-slate-400">—</span>;
  if (value === "0.00") return <span className="text-emerald-700">Sem divergência</span>;
  const shortage = value.startsWith("-");
  return <span className={shortage ? "font-medium text-red-700" : "font-medium text-amber-700"}>{`${shortage ? "Falta" : "Sobra"} ${formatBRL(value.replace("-", ""))}`}</span>;
}

function MovementList({ movements }: { movements: CashMovement[] }) {
  if (!movements.length) return <p className="py-4 text-center text-sm text-slate-500">Nenhum suprimento ou sangria nesta sessão.</p>;
  return (
    <ul className="divide-y divide-slate-100 rounded-md border border-slate-200 text-sm">
      {movements.map((m) => (
        <li key={m.id} className="flex items-start gap-3 px-3 py-2">
          {m.type === "SUPPLY" ? <ArrowDownCircle className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden /> : <ArrowUpCircle className="mt-0.5 size-4 shrink-0 text-red-600" aria-hidden />}
          <div className="min-w-0 flex-1">
            <p className="font-medium text-slate-900">{m.type === "SUPPLY" ? "Suprimento" : "Sangria"}</p>
            <p className="break-words text-xs text-slate-600">{m.reason}</p>
            <p className="text-xs text-slate-400">
              {dt(m.createdAt)} · {m.user.name}
            </p>
          </div>
          <span className={`shrink-0 font-semibold tabular-nums ${m.type === "SUPPLY" ? "text-emerald-700" : "text-red-700"}`}>
            {m.type === "SUPPLY" ? "+" : "−"} {formatBRL(m.amount)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Cash drawer: current session for everyone; indicators, movements and history for OWNER/MANAGER only. */
export function CashPage() {
  const { state } = useAuth();
  const manager = state.status === "authenticated" && state.user.role !== "SELLER";
  const { data, error, reload } = useCurrentCash();
  const [dialog, setDialog] = useState<"open" | "supply" | "withdraw" | "close" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [historyKey, setHistoryKey] = useState(0);

  const session = data?.open ? data.session : null;
  const full = isFullSession(session) ? session : null;
  const done = (text: string) => {
    setDialog(null);
    setNotice(text);
    reload();
    setHistoryKey((k) => k + 1);
  };

  return (
    <div>
      <PageHeader
        title="Caixa"
        description={manager ? "Sessão financeira da gaveta de dinheiro: abertura, suprimentos, sangrias, fechamento e histórico." : "Abra o caixa no início do expediente e feche ao final, informando o dinheiro contado."}
        actions={
          data && !data.open ? (
            <Button onClick={() => setDialog("open")}>
              <Unlock className="size-4" aria-hidden /> Abrir caixa
            </Button>
          ) : session ? (
            <>
              {full && (
                <>
                  <Button variant="secondary" onClick={() => setDialog("supply")}>
                    <ArrowDownCircle className="size-4" aria-hidden /> Suprimento
                  </Button>
                  <Button variant="secondary" onClick={() => setDialog("withdraw")}>
                    <ArrowUpCircle className="size-4" aria-hidden /> Sangria
                  </Button>
                </>
              )}
              <Button onClick={() => setDialog("close")}>
                <Lock className="size-4" aria-hidden /> Fechar caixa
              </Button>
            </>
          ) : null
        }
      />

      {notice && (
        <div className="mb-4">
          <Alert tone="info">{notice}</Alert>
        </div>
      )}

      {error ? (
        <ErrorState title="Não foi possível carregar o caixa" description={error} onRetry={reload} />
      ) : !data ? (
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      ) : !session ? (
        <Card>
          <EmptyState
            icon={Landmark}
            title="Caixa fechado"
            description="O PDV continua disponível para montar carrinhos e vendas em espera. Abra o caixa antes de finalizar vendas (próxima etapa)."
            action={
              <Button onClick={() => setDialog("open")}>
                <Unlock className="size-4" aria-hidden /> Abrir caixa
              </Button>
            }
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {session.fromPreviousDay && (
            <Alert tone="warning">
              <span className="inline-flex items-center gap-1 font-medium">
                <AlertTriangle className="size-4" aria-hidden /> Caixa aberto desde {formatBusinessDate(session.businessDate)}.
              </span>{" "}
              Ele não fecha automaticamente: confira e feche ao encerrar o expediente.
            </Alert>
          )}
          <Card
            title={`Caixa #${session.id}`}
            description={`Aberto em ${dt(session.openedAt)} por ${session.openedBy.name}${session.openedBy.active === false ? " (inativo)" : ""}`}
            actions={<CashStatusBadge status="OPEN" fromPreviousDay={session.fromPreviousDay} />}
          >
            {full ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <Indicator label="Saldo inicial" value={formatBRL(full.openingAmount)} />
                  <Indicator label="Suprimentos" value={formatBRL(full.suppliesTotal)} />
                  <Indicator label="Sangrias" value={formatBRL(full.withdrawalsTotal)} />
                  <Indicator label="Saldo esperado em dinheiro" value={formatBRL(full.expectedAmount)} tone="strong" />
                </div>
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
                  <Indicator label="Vendas em dinheiro" value={formatBRL(full.cashSalesTotal)} />
                  <Indicator label="Pix" value={formatBRL(full.pixTotal)} />
                  <Indicator label="Débito" value={formatBRL(full.debitTotal)} />
                  <Indicator label="Crédito" value={formatBRL(full.creditTotal)} />
                  <Indicator label="Total vendido" value={formatBRL(full.salesTotal)} />
                  <Indicator label="Vendas" value={String(full.salesCount)} />
                </div>
                <p className="text-xs text-slate-500">
                  Abertura às {TIME_FORMAT.format(new Date(full.openedAt))} · responsável {full.openedBy.name}
                  {full.openingNote ? ` · “${full.openingNote}”` : ""}. Pix e cartões não entram no saldo da gaveta.
                </p>
                <MovementList movements={data.open && data.movements ? data.movements : []} />
              </div>
            ) : (
              <p className="text-sm text-slate-600">
                O caixa está aberto. Ao fechar, você informará o dinheiro contado e uma observação da conferência; os valores são conferidos pela gerência.
              </p>
            )}
          </Card>
        </div>
      )}

      {manager && <History key={historyKey} />}

      {dialog === "open" && <OpenCashDialog onClose={() => setDialog(null)} onDone={() => done("Caixa aberto.")} />}
      {(dialog === "supply" || dialog === "withdraw") && full && (
        <MovementDialog type={dialog === "supply" ? "SUPPLY" : "WITHDRAWAL"} session={full} onClose={() => setDialog(null)} onDone={() => done(dialog === "supply" ? "Suprimento registrado." : "Sangria registrada.")} />
      )}
      {dialog === "close" && session && <CloseCashDialog session={session} onClose={() => setDialog(null)} onDone={() => done(`Caixa #${session.id} fechado.`)} />}
    </div>
  );
}

// ---------------------------------------------------------------- history

function History() {
  const [query, setQuery] = useState<CashSessionQuery>({ status: "all", result: "all", page: 1, pageSize: 15 });
  const [data, setData] = useState<CashSessionPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [detail, setDetail] = useState<number | null>(null);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let alive = true;
    cashApi.sessions(query).then(
      (r) => {
        if (!alive) return;
        setData(r);
        setError(null);
      },
      (err: unknown) => alive && setError(errorMessage(err)),
    );
    return () => {
      alive = false;
    };
  }, [query, reloadKey]);

  const set = (patch: Partial<CashSessionQuery>) => setQuery((q) => ({ ...q, ...patch, page: patch.page ?? 1 }));

  return (
    <Card title="Histórico de caixas" description="Sessões abertas e encerradas, com valores registrados no fechamento." className="mt-6">
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Select label="Situação" value={query.status} onChange={(e) => set({ status: e.target.value as CashSessionQuery["status"] })}>
          <option value="all">Todas</option>
          <option value="OPEN">Abertos</option>
          <option value="CLOSED">Fechados</option>
        </Select>
        <Select label="Resultado" value={query.result} onChange={(e) => set({ result: e.target.value as CashSessionQuery["result"] })}>
          <option value="all">Todos</option>
          <option value="divergent">Com divergência</option>
          <option value="exact">Sem divergência</option>
        </Select>
        <TextField label="De" type="date" value={query.from ?? ""} onChange={(e) => set({ from: e.target.value || undefined })} />
        <TextField label="Até" type="date" value={query.to ?? ""} onChange={(e) => set({ to: e.target.value || undefined })} />
      </div>
      {error ? (
        <ErrorState title="Não foi possível carregar o histórico" description={error} onRetry={reload} />
      ) : !data ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : !data.items.length ? (
        <EmptyState icon={Landmark} title="Nenhum caixa encontrado" description="Ajuste os filtros." />
      ) : (
        <>
          <div className="-mx-4 overflow-x-auto lg:-mx-5">
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="border-y border-slate-100 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-2.5 lg:px-5">Caixa</th>
                  <th className="px-4 py-2.5">Abertura</th>
                  <th className="px-4 py-2.5">Fechamento</th>
                  <th className="px-4 py-2.5 text-right">Inicial</th>
                  <th className="px-4 py-2.5 text-right">Esperado</th>
                  <th className="px-4 py-2.5 text-right">Contado</th>
                  <th className="px-4 py-2.5">Divergência</th>
                  <th className="px-4 py-2.5">Situação</th>
                  <th className="w-12 px-4 py-2.5 lg:pr-5">
                    <span className="sr-only">Detalhes</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3 font-medium text-slate-900 lg:px-5">#{s.id}</td>
                    <td className="px-4 py-3">
                      {dt(s.openedAt)}
                      <span className="block text-xs text-slate-500">{s.openedBy.name}</span>
                    </td>
                    <td className="px-4 py-3">
                      {dt(s.closedAt)}
                      {s.closedBy && (
                        <span className="block text-xs text-slate-500">
                          {s.closedBy.name}
                          {s.blindClose ? " · às cegas" : ""}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatBRL(s.openingAmount)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatBRL(s.expectedAmount)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatBRL(s.countedAmount)}</td>
                    <td className="px-4 py-3">
                      <DifferenceText value={s.difference} />
                    </td>
                    <td className="px-4 py-3">
                      <CashStatusBadge status={s.status} fromPreviousDay={s.fromPreviousDay} />
                    </td>
                    <td className="px-4 py-3 text-right lg:pr-5">
                      <Button variant="ghost" className="h-8 px-2" aria-label={`Detalhes do caixa #${s.id}`} onClick={() => setDetail(s.id)}>
                        <Eye className="size-4" aria-hidden />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.totalPages > 1 && (
            <div className="-mx-4 -mb-4 mt-2 lg:-mx-5 lg:-mb-5">
              <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={(p) => set({ page: p })} />
            </div>
          )}
        </>
      )}
      {detail !== null && <SessionDetail id={detail} onClose={() => setDetail(null)} />}
    </Card>
  );
}

function SessionDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const [data, setData] = useState<{ session: CashSession; movements: CashMovement[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    cashApi.session(id).then(
      (r) => alive && setData(r),
      (err: unknown) => alive && setError(errorMessage(err)),
    );
    return () => {
      alive = false;
    };
  }, [id]);

  const s = data?.session;
  return (
    <Dialog open size="lg" title={`Caixa #${id}`} description={s ? `Dia comercial ${formatBusinessDate(s.businessDate)}` : undefined} onClose={onClose}>
      {error ? (
        <Alert>{error}</Alert>
      ) : !s ? (
        <Spinner />
      ) : (
        <div className="space-y-4">
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-slate-500">Abertura</dt>
              <dd>
                {dt(s.openedAt)} · {s.openedBy.name}
                {s.openingNote && <span className="block text-xs text-slate-500">“{s.openingNote}”</span>}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Fechamento</dt>
              <dd>
                {s.closedAt ? `${dt(s.closedAt)} · ${s.closedBy?.name ?? ""}${s.blindClose ? " (às cegas)" : ""}` : "Em aberto"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Saldo inicial · suprimentos · vendas em dinheiro · sangrias</dt>
              <dd className="tabular-nums">
                {formatBRL(s.openingAmount)} · + {formatBRL(s.suppliesTotal)} · + {formatBRL(s.cashSalesTotal)} · − {formatBRL(s.withdrawalsTotal)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Pix · débito · crédito (fora da gaveta)</dt>
              <dd className="tabular-nums">
                {formatBRL(s.pixTotal)} · {formatBRL(s.debitTotal)} · {formatBRL(s.creditTotal)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Total vendido · vendas</dt>
              <dd className="tabular-nums">
                {formatBRL(s.salesTotal)} · {s.salesCount}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">Esperado · contado · divergência</dt>
              <dd className="tabular-nums">
                {formatBRL(s.expectedAmount)} · {formatBRL(s.countedAmount)} · <DifferenceText value={s.difference} />
              </dd>
            </div>
            {s.closingNote && (
              <div className="sm:col-span-2">
                <dt className="text-xs text-slate-500">{s.blindClose ? "Observação da conferência" : "Justificativa"}</dt>
                <dd className="break-words">{s.closingNote}</dd>
              </div>
            )}
          </dl>
          <MovementList movements={data!.movements} />
        </div>
      )}
    </Dialog>
  );
}
