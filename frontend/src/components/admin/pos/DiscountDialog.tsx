"use client";

import { useState } from "react";
import { formatBRL } from "../../../lib/money";
import { toCents, fromCents } from "../../../lib/pricing";
import { parseDiscountValue, type DiscountInput } from "../../../lib/pos-cart";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Alert } from "../ui/States";

/**
 * One discount per sale, in % or R$, on the effective subtotal. The limit
 * shown is the authenticated operator's; the server enforces it (and the
 * subtotal) on every quote and when the sale is held.
 */
export function DiscountDialog({
  open,
  current,
  subtotal,
  limitPercent,
  onClose,
  onApply,
  onRemove,
}: {
  open: boolean;
  current: DiscountInput | null;
  subtotal: string;
  limitPercent: string;
  onClose: () => void;
  /** Resolves with the server's error message, or null when applied. */
  onApply: (d: DiscountInput) => Promise<string | null>;
  onRemove: () => void;
}) {
  const [type, setType] = useState<DiscountInput["type"]>(current?.type ?? "PERCENT");
  const [text, setText] = useState(current ? current.value.replace(".", ",") : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const limited = limitPercent !== "100.00";
  const subtotalCents = toCents(subtotal) ?? BigInt(0);
  const limitCents = (subtotalCents * BigInt(Math.round(Number(limitPercent) * 100))) / BigInt(10000);

  async function apply(e: React.FormEvent) {
    e.preventDefault();
    const value = parseDiscountValue(text);
    if (!value) {
      setError(type === "PERCENT" ? "Informe um percentual maior que zero, com até 2 casas decimais." : "Informe um valor em reais maior que zero, por exemplo 10,00.");
      return;
    }
    setBusy(true);
    setError(null);
    const err = await onApply({ type, value });
    setBusy(false);
    if (err) setError(err);
    else onClose();
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title="Desconto na venda"
      description="Aplicado sobre o subtotal com as promoções vigentes. Um único desconto por venda."
      footer={
        <>
          {current && (
            <Button
              variant="ghost"
              className="mr-auto text-red-700"
              onClick={() => {
                onRemove();
                onClose();
              }}
            >
              Remover desconto
            </Button>
          )}
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" form="pos-discount" loading={busy}>
            Aplicar
          </Button>
        </>
      }
    >
      <form id="pos-discount" onSubmit={apply} className="space-y-3">
        <div className="grid grid-cols-2 gap-1 rounded-md bg-slate-100 p-1" role="radiogroup" aria-label="Tipo de desconto">
          {(["PERCENT", "AMOUNT"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={type === t}
              onClick={() => {
                setType(t);
                setError(null);
              }}
              className={`h-9 rounded text-sm font-medium ${type === t ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}
            >
              {t === "PERCENT" ? "Percentual (%)" : "Valor (R$)"}
            </button>
          ))}
        </div>
        <div>
          <label htmlFor="pos-discount-value" className="mb-1.5 block text-sm font-medium text-slate-700">
            {type === "PERCENT" ? "Percentual" : "Valor em reais"}
          </label>
          <input
            id="pos-discount-value"
            autoFocus
            inputMode="decimal"
            value={text}
            onChange={(e) => setText(e.target.value.slice(0, 14))}
            placeholder={type === "PERCENT" ? "Ex.: 5" : "Ex.: 10,00"}
            className="block h-11 w-full rounded-md border border-slate-300 px-3 text-lg tabular-nums focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
          />
        </div>
        <p className="text-xs text-slate-500">
          Subtotal: <strong className="text-slate-700">{formatBRL(subtotal)}</strong>
          {limited && (
            <>
              {" "}
              · Seu limite: até {limitPercent.replace(".00", "")}% ({formatBRL(fromCents(limitCents))}). Acima disso é necessária autorização gerencial.
            </>
          )}
        </p>
        {error && <Alert>{error}</Alert>}
      </form>
    </Dialog>
  );
}
