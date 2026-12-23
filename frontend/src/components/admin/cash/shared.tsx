"use client";

import { useRef, useState } from "react";
import { ApiError } from "../../../lib/api";
import { errorMessage } from "../../../lib/errors";
import { newOperationKey } from "../../../lib/stock-math";
import { Badge } from "../ui/Misc";

export function CashStatusBadge({ status, fromPreviousDay }: { status: "OPEN" | "CLOSED"; fromPreviousDay?: boolean }) {
  if (status === "CLOSED") return <Badge tone="slate">Fechado</Badge>;
  return fromPreviousDay ? <Badge tone="amber">Aberto desde dia anterior</Badge> : <Badge tone="green">Aberto</Badge>;
}

/** Errors after which the drawer state on screen is outdated. */
export const STALE_CODES = new Set(["CASH_SESSION_CLOSED", "CASH_ALREADY_OPEN", "CASH_SESSION_NOT_FOUND"]);

/**
 * One idempotent submission per form: the key is created once and kept until
 * success, so a retry after a network failure repeats the SAME operation; a
 * second click while sending is ignored. The typed data is never cleared on error.
 */
export function useCashSubmit<T>(send: (key: string) => Promise<T>) {
  const [key] = useState(newOperationKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const inFlight = useRef(false);

  async function submit(): Promise<T | null> {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      return await send(key);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      setError({
        code,
        message:
          code === "IDEMPOTENCY_KEY_CONFLICT"
            ? "Uma tentativa anterior desta operação já foi registrada com outros dados. Feche e atualize a tela antes de registrar de novo."
            : errorMessage(err),
      });
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return { submit, busy, error, setError };
}
