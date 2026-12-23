"use client";

import { useRef, useState } from "react";
import { RefreshCw, Trash2 } from "lucide-react";
import { ApiError } from "../../../lib/api";
import { errorMessage } from "../../../lib/errors";
import { newOperationKey } from "../../../lib/stock-math";
import { OUT_REASON_LABEL, stockApi, type OutReason, type StockOperationResult, type StockVariant } from "../../../lib/stock";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Select, TextArea } from "../ui/Fields";
import { Alert } from "../ui/States";
import { TextField } from "../ui/TextField";
import { signed, VariantLabel, VariantSearch } from "./shared";

const input =
  "h-8 w-24 rounded border border-slate-300 bg-white px-2 text-center text-sm tabular-nums focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20";

const LOSS_REASONS: OutReason[] = ["DAMAGE", "LOSS", "THEFT"];
const OUT_REASONS: OutReason[] = ["INTERNAL_USE", "GIFT", "OTHER"];

function Footer({ step, canReview, saving, onCancel, onReview, onBack, onConfirm, confirmLabel, danger }: {
  step: "edit" | "review";
  canReview: boolean;
  saving: boolean;
  onCancel: () => void;
  onReview: () => void;
  onBack: () => void;
  onConfirm: () => void;
  confirmLabel: string;
  danger?: boolean;
}) {
  return step === "edit" ? (
    <>
      <Button variant="secondary" onClick={onCancel}>
        Cancelar
      </Button>
      <Button onClick={onReview} disabled={!canReview}>
        Revisar
      </Button>
    </>
  ) : (
    <>
      <Button variant="secondary" onClick={onBack} disabled={saving}>
        Voltar
      </Button>
      <Button variant={danger ? "danger" : "primary"} onClick={onConfirm} loading={saving}>
        {confirmLabel}
      </Button>
    </>
  );
}

/** Manual exit or loss/damage. Only available pieces can leave; SALE is not offered here. */
export function ExitDialog({ mode, initial, onClose, onDone }: { mode: "exit" | "loss"; initial?: StockVariant | null; onClose: () => void; onDone: (r: StockOperationResult) => void }) {
  const [items, setItems] = useState<{ v: StockVariant; qty: string }[]>(initial ? [{ v: initial, qty: "1" }] : []);
  const [outReason, setOutReason] = useState<OutReason>(mode === "loss" ? "DAMAGE" : "INTERNAL_USE");
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const key = useRef(newOperationKey());

  const rows = items.map((i) => {
    const q = /^\d+$/.test(i.qty) ? Number(i.qty) : NaN;
    const err = !Number.isSafeInteger(q) || q < 1 ? "Quantidade inválida" : q > i.v.availableStock ? `Só ${i.v.availableStock} disponível(is)` : null;
    return { ...i, q, err };
  });
  const canReview = rows.length > 0 && rows.every((r) => !r.err) && reason.trim().length > 0;
  const total = rows.reduce((n, r) => n + (r.err ? 0 : r.q), 0);

  async function confirm() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      onDone(await stockApi.exit({ idempotencyKey: key.current, outReason, reason: reason.trim(), note: note.trim() || undefined, items: rows.map((r) => ({ variantId: r.v.variantId, quantity: r.q })) }));
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
      setStep("edit");
    }
  }

  return (
    <Dialog
      open
      size="lg"
      title={mode === "loss" ? "Registrar avaria ou perda" : "Registrar saída manual"}
      description="Somente peças disponíveis podem sair: peças reservadas pertencem a pedidos em aberto."
      onClose={saving ? () => {} : onClose}
      footer={<Footer step={step} canReview={canReview} saving={saving} onCancel={onClose} onReview={() => setStep("review")} onBack={() => setStep("edit")} onConfirm={confirm} confirmLabel="Confirmar saída" danger />}
    >
      {error && (
        <div className="mb-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {step === "review" ? (
        <div className="space-y-3 text-sm">
          <Alert tone="warning">
            Esta operação reduz o estoque em {total} {total === 1 ? "peça" : "peças"} ({OUT_REASON_LABEL[outReason]}). O registro não pode ser desfeito, apenas compensado por uma nova entrada ou ajuste.
          </Alert>
          <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
            {rows.map((r) => (
              <li key={r.v.variantId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <VariantLabel v={r.v} />
                <span className="tabular-nums">
                  disponível {r.v.availableStock} → <strong>{r.v.availableStock - r.q}</strong> <span className="text-red-700">({signed(-r.q)})</span>
                </span>
              </li>
            ))}
          </ul>
          <p>
            <span className="text-slate-500">Justificativa:</span> {reason.trim()}
          </p>
          {note.trim() && (
            <p>
              <span className="text-slate-500">Observação:</span> {note.trim()}
            </p>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <VariantSearch onPick={(v) => setItems((list) => [...list, { v, qty: "1" }])} exclude={items.map((i) => i.v.variantId)} autoFocus={!initial} />
          {items.length > 0 && (
            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                    <th className="px-3 py-2">Variação</th>
                    <th className="px-2 py-2 text-right">Físico</th>
                    <th className="px-2 py-2 text-right">Reservado</th>
                    <th className="px-2 py-2 text-right">Disponível</th>
                    <th className="px-2 py-2">Quantidade</th>
                    <th className="px-2 py-2 text-right">Disponível após</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((r, idx) => (
                    <tr key={r.v.variantId}>
                      <td className="px-3 py-1.5">
                        <VariantLabel v={r.v} />
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{r.v.physicalStock}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{r.v.reservedStock}</td>
                      <td className="px-2 py-1.5 text-right font-medium tabular-nums">{r.v.availableStock}</td>
                      <td className="px-2 py-1.5">
                        <input
                          aria-label={`Quantidade de saída ${r.v.sku}`}
                          inputMode="numeric"
                          value={r.qty}
                          onChange={(e) => setItems((list) => list.map((x, i) => (i === idx ? { ...x, qty: e.target.value.replace(/\D/g, "").slice(0, 6) } : x)))}
                          className={`${input} ${r.err ? "border-red-500" : ""}`}
                        />
                        {r.err && <p className="mt-0.5 text-xs text-red-600">{r.err}</p>}
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{r.err ? "—" : r.v.availableStock - r.q}</td>
                      <td className="px-2 py-1.5">
                        <button type="button" onClick={() => setItems((list) => list.filter((_, i) => i !== idx))} className="rounded p-1 text-slate-500 hover:bg-red-50 hover:text-red-700" aria-label={`Remover ${r.v.sku}`}>
                          <Trash2 className="size-4" aria-hidden />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="grid gap-3 md:grid-cols-[14rem_minmax(0,1fr)]">
            <Select label="Tipo *" value={outReason} onChange={(e) => setOutReason(e.target.value as OutReason)}>
              <optgroup label="Perdas">
                {LOSS_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {OUT_REASON_LABEL[r]}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Saídas manuais">
                {OUT_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {OUT_REASON_LABEL[r]}
                  </option>
                ))}
              </optgroup>
            </Select>
            <TextField label="Justificativa *" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Ex.: peça manchada no provador" />
          </div>
          <TextArea label="Observação (opcional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} />
        </div>
      )}
    </Dialog>
  );
}

interface CountItem {
  v: StockVariant;
  counted: string;
}

/**
 * Inventory count: the counted physical quantity is sent with the balance
 * version read when the item was added; the server computes the difference
 * and refuses the count if anything moved in the meantime.
 */
export function AdjustDialog({ initial, onClose, onDone }: { initial?: StockVariant | null; onClose: () => void; onDone: (r: StockOperationResult) => void }) {
  const [items, setItems] = useState<CountItem[]>(initial ? [{ v: initial, counted: "" }] : []);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const key = useRef(newOperationKey());

  const rows = items.map((i) => {
    const c = /^\d+$/.test(i.counted) ? Number(i.counted) : NaN;
    const physical = i.v.physicalStock ?? 0;
    const reserved = i.v.reservedStock ?? 0;
    const err = !Number.isSafeInteger(c) ? "Informe a contagem" : c < reserved ? `Menor que o reservado (${reserved})` : null;
    return { ...i, c, physical, reserved, diff: err ? 0 : c - physical, err };
  });
  const changes = rows.filter((r) => !r.err && r.diff !== 0);
  const canReview = rows.length > 0 && rows.every((r) => !r.err) && reason.trim().length > 0;

  async function refresh() {
    setRefreshing(true);
    try {
      const fresh = await Promise.all([...new Set(items.map((i) => i.v.productId))].map((productId) => stockApi.variants({ productId, status: "all", pageSize: 300 })));
      const byId = new Map(fresh.flatMap((p) => p.items).map((v) => [v.variantId, v]));
      setItems((list) => list.map((i) => ({ ...i, v: byId.get(i.v.variantId) ?? i.v })));
      setStale(false);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRefreshing(false);
    }
  }

  async function confirm() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      onDone(
        await stockApi.adjust({
          idempotencyKey: key.current,
          reason: reason.trim(),
          note: note.trim() || undefined,
          items: rows.map((r) => ({ variantId: r.v.variantId, countedQuantity: r.c, stockVersion: r.v.stockVersion ?? 0 })),
        }),
      );
    } catch (err) {
      setStale(err instanceof ApiError && err.code === "STOCK_CHANGED");
      setError(errorMessage(err));
      setSaving(false);
      setStep("edit");
    }
  }

  return (
    <Dialog
      open
      size="lg"
      title="Ajustar estoque (inventário)"
      description="Informe a quantidade física encontrada na contagem. A diferença é calculada e registrada pelo sistema."
      onClose={saving ? () => {} : onClose}
      footer={
        <Footer
          step={step}
          canReview={canReview && !stale}
          saving={saving}
          onCancel={onClose}
          onReview={() => setStep("review")}
          onBack={() => setStep("edit")}
          onConfirm={confirm}
          confirmLabel={changes.length ? "Confirmar ajuste" : "Confirmar contagem"}
          danger={changes.some((r) => r.diff < 0)}
        />
      }
    >
      {error && (
        <div className="mb-3 space-y-2">
          <Alert>{error}</Alert>
          {stale && (
            <Button variant="secondary" onClick={refresh} loading={refreshing}>
              <RefreshCw className="size-4" aria-hidden />
              Atualizar saldos (a contagem digitada é mantida)
            </Button>
          )}
        </div>
      )}
      {step === "review" ? (
        <div className="space-y-3 text-sm">
          {changes.length === 0 ? (
            <Alert tone="info">Nenhuma diferença encontrada: nenhuma movimentação será gerada.</Alert>
          ) : (
            changes.some((r) => r.diff < 0) && <Alert tone="warning">O ajuste reduz o estoque de {changes.filter((r) => r.diff < 0).length} variação(ões).</Alert>
          )}
          <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
            {rows.map((r) => (
              <li key={r.v.variantId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <VariantLabel v={r.v} />
                <span className="tabular-nums">
                  {r.physical} → <strong>{r.c}</strong>{" "}
                  <span className={r.diff > 0 ? "text-emerald-700" : r.diff < 0 ? "text-red-700" : "text-slate-500"}>({r.diff === 0 ? "sem diferença" : signed(r.diff)})</span>
                </span>
              </li>
            ))}
          </ul>
          <p>
            <span className="text-slate-500">Motivo:</span> {reason.trim()}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <VariantSearch onPick={(v) => setItems((list) => [...list, { v, counted: "" }])} exclude={items.map((i) => i.v.variantId)} autoFocus={!initial} />
          {items.length > 0 && (
            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                    <th className="px-3 py-2">Variação</th>
                    <th className="px-2 py-2 text-right">Físico registrado</th>
                    <th className="px-2 py-2 text-right">Reservado</th>
                    <th className="px-2 py-2">Contado</th>
                    <th className="px-2 py-2 text-right">Diferença</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((r, idx) => (
                    <tr key={r.v.variantId}>
                      <td className="px-3 py-1.5">
                        <VariantLabel v={r.v} />
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{r.physical}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{r.reserved}</td>
                      <td className="px-2 py-1.5">
                        <input
                          aria-label={`Quantidade contada ${r.v.sku}`}
                          inputMode="numeric"
                          value={r.counted}
                          onChange={(e) => setItems((list) => list.map((x, i) => (i === idx ? { ...x, counted: e.target.value.replace(/\D/g, "").slice(0, 6) } : x)))}
                          className={`${input} ${r.err && r.counted ? "border-red-500" : ""}`}
                        />
                        {r.err && r.counted && <p className="mt-0.5 text-xs text-red-600">{r.err}</p>}
                      </td>
                      <td className={`px-2 py-1.5 text-right font-medium tabular-nums ${r.diff > 0 ? "text-emerald-700" : r.diff < 0 ? "text-red-700" : "text-slate-500"}`}>
                        {r.err ? "—" : r.diff === 0 ? "0" : signed(r.diff)}
                      </td>
                      <td className="px-2 py-1.5">
                        <button type="button" onClick={() => setItems((list) => list.filter((_, i) => i !== idx))} className="rounded p-1 text-slate-500 hover:bg-red-50 hover:text-red-700" aria-label={`Remover ${r.v.sku}`}>
                          <Trash2 className="size-4" aria-hidden />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <TextField label="Motivo *" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Ex.: inventário mensal" />
          <TextArea label="Observação (opcional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} />
        </div>
      )}
    </Dialog>
  );
}
