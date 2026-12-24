"use client";

import { useState } from "react";
import { amountError, differencePreview, exceedsBalance, parseCashInput, textError } from "../../../lib/cash-form";
import { cashApi, isFullSession, type CashSession, type CashSessionBasic } from "../../../lib/cash";
import { formatBRL } from "../../../lib/money";
import { Button } from "../ui/Button";
import { TextArea } from "../ui/Fields";
import { Dialog } from "../ui/Dialog";
import { Alert } from "../ui/States";
import { TextField } from "../ui/TextField";
import { STALE_CODES, useCashSubmit } from "./shared";

type Step = "form" | "confirm";

function Footer({ step, busy, onBack, onCancel, confirmLabel, nextLabel, form }: { step: Step; busy: boolean; onBack: () => void; onCancel: () => void; confirmLabel: string; nextLabel: string; form: string }) {
  return step === "form" ? (
    <>
      <Button variant="secondary" onClick={onCancel} disabled={busy}>
        Cancelar
      </Button>
      <Button type="submit" form={form}>
        {nextLabel}
      </Button>
    </>
  ) : (
    <>
      <Button variant="secondary" onClick={onBack} disabled={busy}>
        Voltar
      </Button>
      <Button type="submit" form={form} loading={busy} autoFocus>
        {confirmLabel}
      </Button>
    </>
  );
}

function ErrorBox({ error, onStale }: { error: { message: string; code?: string } | null; onStale: () => void }) {
  if (!error) return null;
  return (
    <Alert>
      {error.message}
      {error.code && STALE_CODES.has(error.code) && (
        <button type="button" onClick={onStale} className="ml-1 font-semibold underline">
          Atualizar caixa
        </button>
      )}
    </Alert>
  );
}

// ------------------------------------------------------------------ open

export function OpenCashDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [step, setStep] = useState<Step>("form");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<{ amount?: string; note?: string }>({});
  const parsed = parseCashInput(amount);
  const op = useCashSubmit((idempotencyKey) => cashApi.open({ idempotencyKey, openingAmount: parsed!, ...(note.trim() ? { note: note.trim() } : {}) }));

  async function onSubmit() {
    if (step === "form") {
      const e = { amount: amountError(amount), note: textError(note, "a observação", false) };
      setErrors(e);
      if (!e.amount && !e.note) setStep("confirm");
      return;
    }
    const r = await op.submit();
    if (r && r.session.status === "OPEN") onDone();
    else if (r) op.setError({ code: "CASH_SESSION_CLOSED", message: "Esta abertura já tinha sido registrada e o caixa foi fechado depois. Atualize para ver o caixa atual." });
    else setStep("form");
  }

  return (
    <Dialog
      open
      size="sm"
      title={step === "form" ? "Abrir caixa" : "Confirmar abertura do caixa?"}
      description={step === "form" ? "Informe o dinheiro físico que está na gaveta agora. O responsável será você." : undefined}
      onClose={() => !op.busy && onClose()}
      footer={<Footer step={step} busy={op.busy} onBack={() => setStep("form")} onCancel={onClose} nextLabel="Continuar" confirmLabel="Abrir caixa" form="cash-open" />}
    >
      <form id="cash-open" noValidate className="space-y-4" onSubmit={(e) => (e.preventDefault(), void onSubmit())}>
        <ErrorBox error={op.error} onStale={onDone} />
        {step === "form" ? (
          <>
            <TextField label="Saldo inicial em dinheiro (R$)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" error={errors.amount} autoFocus />
            <TextArea label="Observação (opcional)" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} error={errors.note} />
          </>
        ) : (
          <p className="text-sm text-slate-700">
            O caixa será aberto com <strong>{formatBRL(parsed)}</strong> em dinheiro. Ele continua aberto após o logout e a troca de funcionário, até ser fechado.
          </p>
        )}
      </form>
    </Dialog>
  );
}

// ------------------------------------------------------- supply/withdraw

export function MovementDialog({ type, session, onClose, onDone }: { type: "SUPPLY" | "WITHDRAWAL"; session: CashSession; onClose: () => void; onDone: () => void }) {
  const supply = type === "SUPPLY";
  const [step, setStep] = useState<Step>("form");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<{ amount?: string; reason?: string }>({});
  const parsed = parseCashInput(amount);
  const op = useCashSubmit((idempotencyKey) => {
    const body = { idempotencyKey, amount: parsed!, reason: reason.trim() };
    return supply ? cashApi.supply(session.id, body) : cashApi.withdraw(session.id, body);
  });
  const label = supply ? "suprimento" : "sangria";

  async function onSubmit() {
    if (step === "form") {
      const e = {
        amount: amountError(amount, { positive: true }) ?? (!supply && exceedsBalance(parsed, session.expectedAmount) ? `A sangria não pode passar do saldo esperado (${formatBRL(session.expectedAmount)}).` : undefined),
        reason: textError(reason, "a justificativa", true),
      };
      setErrors(e);
      if (!e.amount && !e.reason) setStep("confirm");
      return;
    }
    if (await op.submit()) onDone();
    else setStep("form");
  }

  return (
    <Dialog
      open
      size="sm"
      title={step === "form" ? (supply ? "Registrar suprimento" : "Registrar sangria") : `Confirmar ${label}?`}
      description={step === "form" ? (supply ? "Entrada de dinheiro físico na gaveta." : `Retirada de dinheiro físico. Saldo esperado agora: ${formatBRL(session.expectedAmount)}.`) : undefined}
      onClose={() => !op.busy && onClose()}
      footer={<Footer step={step} busy={op.busy} onBack={() => setStep("form")} onCancel={onClose} nextLabel="Continuar" confirmLabel={supply ? "Registrar suprimento" : "Registrar sangria"} form="cash-move" />}
    >
      <form id="cash-move" noValidate className="space-y-4" onSubmit={(e) => (e.preventDefault(), void onSubmit())}>
        <ErrorBox error={op.error} onStale={onDone} />
        {step === "form" ? (
          <>
            <TextField label="Valor (R$)" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" error={errors.amount} autoFocus />
            <TextArea label="Justificativa" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} error={errors.reason} />
          </>
        ) : (
          <p className="text-sm text-slate-700">
            {supply ? "Entrada" : "Retirada"} de <strong>{formatBRL(parsed)}</strong> no caixa #{session.id}. Motivo: “{reason.trim()}”. O registro não pode ser editado nem excluído.
          </p>
        )}
      </form>
    </Dialog>
  );
}

// ----------------------------------------------------------------- close

/**
 * OWNER/MANAGER see the expected amount and a live difference preview.
 * SELLER closes blind: nothing about the expected amount is shown or
 * returned, and a conference note is always required.
 */
export function CloseCashDialog({ session, onClose, onDone }: { session: CashSessionBasic | CashSession; onClose: () => void; onDone: (s: CashSessionBasic | CashSession) => void }) {
  const full = isFullSession(session) ? session : null;
  const [step, setStep] = useState<Step>("form");
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<{ counted?: string; note?: string }>({});
  const parsed = parseCashInput(counted);
  const preview = full ? differencePreview(parsed, full.expectedAmount) : null;
  const noteRequired = !full || (preview !== null && preview.kind !== "exact");
  const op = useCashSubmit((idempotencyKey) => cashApi.close(session.id, { idempotencyKey, countedAmount: parsed!, ...(note.trim() ? { note: note.trim() } : {}) }));

  async function onSubmit() {
    if (step === "form") {
      const e = {
        counted: amountError(counted),
        note: textError(note, full ? "a justificativa da divergência" : "a observação da conferência", noteRequired),
      };
      setErrors(e);
      if (!e.counted && !e.note) setStep("confirm");
      return;
    }
    const r = await op.submit();
    if (r) onDone(r.session);
    else setStep("form");
  }

  return (
    <Dialog
      open
      title={step === "form" ? "Fechar caixa" : "Confirmar fechamento?"}
      description={step === "form" ? (full ? "Conte o dinheiro físico da gaveta (Pix e cartões não entram)." : "Conte o dinheiro físico da gaveta e informe o valor. Pix e cartões não entram na contagem.") : undefined}
      onClose={() => !op.busy && onClose()}
      footer={<Footer step={step} busy={op.busy} onBack={() => setStep("form")} onCancel={onClose} nextLabel="Continuar" confirmLabel="Fechar caixa" form="cash-close" />}
    >
      <form id="cash-close" noValidate className="space-y-4" onSubmit={(e) => (e.preventDefault(), void onSubmit())}>
        <ErrorBox error={op.error} onStale={() => onDone(session)} />
        {step === "form" ? (
          <>
            {full && (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
                <dt className="text-slate-500">Saldo inicial</dt>
                <dd className="text-right tabular-nums">{formatBRL(full.openingAmount)}</dd>
                <dt className="text-slate-500">Suprimentos</dt>
                <dd className="text-right tabular-nums">+ {formatBRL(full.suppliesTotal)}</dd>
                <dt className="text-slate-500">Vendas em dinheiro (líquido)</dt>
                <dd className="text-right tabular-nums">+ {formatBRL(full.cashSalesTotal)}</dd>
                <dt className="text-slate-500">Sangrias</dt>
                <dd className="text-right tabular-nums">− {formatBRL(full.withdrawalsTotal)}</dd>
                <dt className="font-medium text-slate-900">Saldo esperado</dt>
                <dd className="text-right font-semibold tabular-nums">{formatBRL(full.expectedAmount)}</dd>
              </dl>
            )}
            <TextField label="Dinheiro contado (R$)" inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} placeholder="0,00" error={errors.counted} autoFocus />
            {preview && (
              <Alert tone={preview.kind === "exact" ? "info" : "warning"}>
                {preview.kind === "exact" ? "Sem divergência." : `${preview.kind === "shortage" ? "Falta" : "Sobra"} de ${formatBRL(preview.difference.replace("-", ""))}: justifique abaixo.`}
              </Alert>
            )}
            <TextArea
              label={full ? `Justificativa${noteRequired ? "" : " (opcional)"}` : "Observação da conferência (obrigatória)"}
              rows={3}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={full ? undefined : "Ex.: contei duas vezes; notas e moedas conferidas."}
              error={errors.note}
            />
            {!full && <p className="text-xs text-slate-500">Fechamento às cegas: o valor esperado não é exibido. A conferência é feita depois pela gerência.</p>}
          </>
        ) : (
          <div className="space-y-2 text-sm text-slate-700">
            <p>
              Fechar o caixa #{session.id} com <strong>{formatBRL(parsed)}</strong> contados?
            </p>
            {preview && preview.kind !== "exact" && (
              <p>
                Será registrada uma {preview.kind === "shortage" ? "falta" : "sobra"} de <strong>{formatBRL(preview.difference.replace("-", ""))}</strong>.
              </p>
            )}
            <p>Depois de fechado, o caixa não pode ser reaberto nem receber movimentações.</p>
          </div>
        )}
      </form>
    </Dialog>
  );
}
