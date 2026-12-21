"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, Landmark, Lock } from "lucide-react";
import { formatBusinessDate } from "../../../lib/cash-form";
import type { CurrentCash } from "../../../lib/cash";
import { OpenCashDialog } from "./CashDialogs";

/**
 * Discreet cash status for the PDV header. Closed: offers the opening (the
 * PDV keeps working; only the future sale finalization will require it).
 */
export function CashIndicator({ cash, error, onChanged }: { cash: CurrentCash | null; error: string | null; onChanged: () => void }) {
  const [opening, setOpening] = useState(false);
  const base = "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium";

  let content: React.ReactNode;
  if (error) {
    content = (
      <button type="button" onClick={onChanged} className={`${base} border-slate-300 bg-white text-slate-600 hover:bg-slate-50`} title={error}>
        <Landmark className="size-3.5" aria-hidden /> Caixa: tentar de novo
      </button>
    );
  } else if (!cash) {
    content = <span className={`${base} border-slate-200 bg-slate-50 text-slate-400`}>Caixa…</span>;
  } else if (!cash.open) {
    content = (
      <button type="button" onClick={() => setOpening(true)} className={`${base} border-red-200 bg-red-50 text-red-700 hover:bg-red-100`} title="Caixa fechado: abra antes de finalizar vendas">
        <Lock className="size-3.5" aria-hidden /> Caixa fechado · Abrir
      </button>
    );
  } else if (cash.session.fromPreviousDay) {
    content = (
      <Link href="/admin/caixa" className={`${base} border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100`} title="Caixa aberto em dia anterior: confira e feche quando encerrar o expediente">
        <AlertTriangle className="size-3.5" aria-hidden /> Caixa aberto desde {formatBusinessDate(cash.session.businessDate)}
      </Link>
    );
  } else {
    content = (
      <Link href="/admin/caixa" className={`${base} border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100`} title={`Aberto por ${cash.session.openedBy.name}`}>
        <Landmark className="size-3.5" aria-hidden /> Caixa aberto
      </Link>
    );
  }

  return (
    <>
      <span aria-live="polite">{content}</span>
      {opening && (
        <OpenCashDialog
          onClose={() => setOpening(false)}
          onDone={() => {
            setOpening(false);
            onChanged();
          }}
        />
      )}
    </>
  );
}
