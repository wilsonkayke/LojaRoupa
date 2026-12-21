"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, Clock, PauseCircle, RotateCcw, Trash2, Undo2 } from "lucide-react";
import { errorMessage } from "../../../lib/errors";
import { formatBRL } from "../../../lib/money";
import { posApi, type Divergence, type HeldSaleRevalidation, type HeldSaleSummary } from "../../../lib/pos";
import { Button } from "../ui/Button";
import { ConfirmDialog, Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/Misc";
import { Alert, Spinner } from "../ui/States";

const time = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function divergenceText(d: Divergence): string {
  switch (d.kind) {
    case "PRICE_CHANGED":
      return `${d.name}: preço alterado de ${formatBRL(d.before)} para ${formatBRL(d.after)}.`;
    case "ITEM_UNAVAILABLE":
      return `${d.name}: ${d.message}`;
    case "TOTAL_CHANGED":
      return `Total alterado de ${formatBRL(d.before)} para ${formatBRL(d.after)}.`;
    default:
      return d.message;
  }
}

/**
 * Held sales: list (phones masked), revalidate (preview without claiming),
 * resume, delete with confirmation. Resuming replaces nothing: it requires an
 * empty cart, so no attendance in progress is ever lost.
 *
 * A sale whose recovery was interrupted (status RESUMING) is shown with who
 * is recovering it. Only that operator can take it back ("Retomar"); that
 * operator, the manager or the owner can give it back to the waiting list.
 * It is never opened automatically for anyone else.
 */
export function HeldSalesDialog({
  open,
  cartHasItems,
  userId,
  canRelease,
  onClose,
  onResume,
  onRelease,
}: {
  open: boolean;
  cartHasItems: boolean;
  userId: number;
  /** OWNER/MANAGER may release anyone's interrupted recovery. */
  canRelease: boolean;
  onClose: () => void;
  /** Claims the held sale on the server and loads it; resolves with an error message or null. */
  onResume: (id: number, retake: boolean) => Promise<string | null>;
  onRelease: (id: number) => Promise<string | null>;
}) {
  const [list, setList] = useState<{
    items?: HeldSaleSummary[];
    error?: string;
  } | null>(null);
  const [reload, setReload] = useState(0);
  const [preview, setPreview] = useState<{
    id: number;
    retake: boolean;
    data?: HeldSaleRevalidation;
    error?: string;
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<HeldSaleSummary | null>(null);
  const [confirmRelease, setConfirmRelease] = useState<HeldSaleSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    posApi.heldSales().then(
      (r) => alive && setList({ items: r.items }),
      (err: unknown) => alive && setList({ error: errorMessage(err) }),
    );
    return () => {
      alive = false;
    };
  }, [open, reload]);

  function close() {
    setPreview(null);
    setMessage(null);
    onClose();
  }

  async function openPreview(h: HeldSaleSummary) {
    setMessage(null);
    const retake = h.status === "RESUMING";
    setPreview({ id: h.id, retake });
    try {
      setPreview({ id: h.id, retake, data: await posApi.previewHeld(h.id) });
    } catch (err) {
      setPreview({ id: h.id, retake, error: errorMessage(err) });
    }
  }

  async function resume() {
    if (!preview?.data || busy) return;
    setBusy(true);
    const err = await onResume(preview.id, preview.retake);
    setBusy(false);
    if (err) {
      setMessage(err);
      setPreview(null);
      setReload((n) => n + 1);
      return;
    }
    close();
  }

  async function discard() {
    if (!confirmDelete) return;
    setBusy(true);
    try {
      await posApi.discardHeld(confirmDelete.id);
      setMessage(null);
    } catch (err) {
      setMessage(errorMessage(err));
    }
    setBusy(false);
    setConfirmDelete(null);
    setPreview(null);
    setReload((n) => n + 1);
  }

  async function release() {
    if (!confirmRelease) return;
    setBusy(true);
    const err = await onRelease(confirmRelease.id);
    setMessage(err);
    setBusy(false);
    setConfirmRelease(null);
    setReload((n) => n + 1);
  }

  const items = list?.items ?? [];

  return (
    <>
      <Dialog
        open={open}
        onClose={close}
        size="lg"
        title="Vendas em espera"
        description="Não reservam nem baixam estoque. Preços e disponibilidade são conferidos novamente ao recuperar."
      >
        {message && (
          <div className="mb-3">
            <Alert>{message}</Alert>
          </div>
        )}
        {preview ? (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setPreview(null)}
              className="inline-flex items-center gap-1 text-sm font-medium text-indigo-700 hover:underline"
            >
              <ArrowLeft className="size-4" aria-hidden /> Voltar para a lista
            </button>
            {!preview.data && !preview.error && <Spinner label="Conferindo preços e estoque…" />}
            {preview.error && <Alert>{preview.error}</Alert>}
            {preview.data && (
              <>
                <h3 className="text-sm font-semibold text-slate-900">
                  Venda em espera #{preview.data.heldSale.id} · vendedor {preview.data.heldSale.seller.name}
                </h3>
                {preview.data.divergences.length ? (
                  <Alert tone="warning">
                    <p className="font-medium">Divergências encontradas — confira antes de continuar:</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {preview.data.divergences.map((d, i) => (
                        <li key={i}>{divergenceText(d)}</li>
                      ))}
                    </ul>
                  </Alert>
                ) : (
                  <Alert tone="info">Preços e disponibilidade conferidos: nenhuma divergência.</Alert>
                )}
                <ul className="divide-y divide-slate-100 rounded-md border border-slate-200 text-sm">
                  {preview.data.quote.lines.map((l) => (
                    <li key={l.key} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="min-w-0">
                        <span className="font-medium text-slate-900">
                          {l.quantity}× {l.name}
                        </span>
                        {l.variant && (
                          <span className="text-slate-500">
                            {" "}
                            — {l.variant.color} / {l.variant.size}
                          </span>
                        )}
                        {l.issues.length > 0 && <span className="block text-xs text-red-700">{l.issues.map((i) => i.message).join(" ")}</span>}
                      </span>
                      <span className="shrink-0 tabular-nums">{formatBRL(l.lineTotal)}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-right text-sm">
                  Total atual: <strong className="text-base tabular-nums">{formatBRL(preview.data.quote.total)}</strong>
                </p>
                {cartHasItems && <Alert tone="warning">O carrinho atual tem itens. Coloque-o em espera (F4) ou limpe-o antes de recuperar outra venda.</Alert>}
                <div className="flex justify-end gap-2">
                  <Button variant="secondary" onClick={() => setPreview(null)}>
                    Voltar
                  </Button>
                  <Button onClick={resume} loading={busy} disabled={cartHasItems} autoFocus>
                    <RotateCcw className="size-4" aria-hidden /> {preview.retake ? "Retomar atendimento" : "Continuar atendimento"}
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : !list ? (
          <Spinner />
        ) : list.error ? (
          <Alert>{list.error}</Alert>
        ) : !items.length ? (
          <EmptyState icon={PauseCircle} title="Nenhuma venda em espera" description="Use F4 no PDV para colocar o atendimento atual em espera." />
        ) : (
          <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
            {items.map((h) => {
              const resuming = h.status === "RESUMING";
              const mine = resuming && h.claimedBy?.id === userId;
              return (
                <li key={h.id} className={`flex flex-wrap items-center gap-3 px-3 py-2.5 sm:flex-nowrap ${resuming ? "bg-amber-50/60" : ""}`}>
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="font-medium text-slate-900">
                      #{h.id} · {h.customerName ?? "Cliente não identificado"}
                      {h.customerPhoneMasked && <span className="font-normal text-slate-500"> · {h.customerPhoneMasked}</span>}
                    </p>
                    <p className="truncate text-xs text-slate-500">
                      {h.preview.map((p) => `${p.quantity}× ${p.name}`).join(", ")}
                      {h.itemCount > h.preview.length ? ` e mais ${h.itemCount - h.preview.length}` : ""}
                    </p>
                    <p className="mt-0.5 flex items-center gap-1 text-xs text-slate-500">
                      <Clock className="size-3" aria-hidden />
                      {time.format(new Date(h.createdAt))} · vendedor {h.seller.name}
                      {h.createdBy.id !== h.seller.id ? ` · por ${h.createdBy.name}` : ""}
                    </p>
                    {resuming && (
                      <p className="mt-0.5 text-xs font-medium text-amber-800">
                        Recuperação interrompida — {mine ? "iniciada por você" : `em andamento por ${h.claimedBy?.name ?? "outro operador"}`}
                        {h.claimedAt ? ` às ${time.format(new Date(h.claimedAt))}` : ""}
                      </p>
                    )}
                  </div>
                  <div className="text-right text-sm">
                    <p className="font-semibold tabular-nums text-slate-900">{formatBRL(h.total)}</p>
                    <p className="text-xs text-slate-500">{h.pieceCount} peça(s)</p>
                  </div>
                  <div className="flex gap-1.5">
                    {(!resuming || mine) && (
                      <Button variant="secondary" className="h-9" onClick={() => openPreview(h)}>
                        <RotateCcw className="size-4" aria-hidden /> {mine ? "Retomar" : "Recuperar"}
                      </Button>
                    )}
                    {resuming && (mine || canRelease) && (
                      <Button
                        variant="ghost"
                        className="h-9 px-2.5"
                        title="Devolver à espera"
                        aria-label={`Devolver venda #${h.id} à espera`}
                        onClick={() => setConfirmRelease(h)}
                      >
                        <Undo2 className="size-4" aria-hidden />
                      </Button>
                    )}
                    {!resuming && (
                      <Button
                        variant="ghost"
                        className="h-9 px-2.5 text-red-700"
                        aria-label={`Excluir venda em espera #${h.id}`}
                        onClick={() => setConfirmDelete(h)}
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Dialog>
      <ConfirmDialog
        open={!!confirmDelete}
        title={`Excluir venda em espera #${confirmDelete?.id ?? ""}?`}
        description="O atendimento será descartado. Nenhum estoque é alterado. Esta ação não pode ser desfeita."
        confirmLabel="Excluir"
        loading={busy}
        onConfirm={discard}
        onClose={() => setConfirmDelete(null)}
      />
      <ConfirmDialog
        open={!!confirmRelease}
        title={`Devolver a venda #${confirmRelease?.id ?? ""} à espera?`}
        description={
          confirmRelease?.claimedBy?.id === userId
            ? "A recuperação interrompida é cancelada e a venda volta para a lista. Nenhum estoque é alterado."
            : `A recuperação iniciada por ${confirmRelease?.claimedBy?.name ?? "outro operador"} é cancelada e a venda volta para a lista. Se esse operador ainda estiver com o carrinho aberto, a recuperação dele deixa de valer.`
        }
        confirmLabel="Devolver à espera"
        loading={busy}
        onConfirm={release}
        onClose={() => setConfirmRelease(null)}
      />
    </>
  );
}
