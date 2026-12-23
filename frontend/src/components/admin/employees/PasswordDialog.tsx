"use client";

import { useRef, useState } from "react";
import { ApiError } from "../../../lib/api";
import { passwordErrors } from "../../../lib/employee-form";
import { employeesApi, type Employee } from "../../../lib/employees";
import { errorMessage } from "../../../lib/errors";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Alert } from "../ui/States";
import { PasswordField } from "./PasswordField";

/** Owner resets an employee's password. Every session of the employee ends; no password is ever shown back. */
export function PasswordDialog({ employee, onClose, onDone }: { employee: Employee; onClose: () => void; onDone: (e: Employee) => void }) {
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [errors, setErrors] = useState<{ password?: string; confirmation?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function submit() {
    if (inFlight.current) return;
    const e = passwordErrors(password, confirmation);
    setErrors(e);
    setError(null);
    if (e.password || e.confirmation) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const saved = await employeesApi.resetPassword(employee.id, { password, passwordConfirmation: confirmation });
      setPassword("");
      setConfirmation("");
      onDone(saved);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      if (code === "INVALID_PASSWORD") setErrors({ password: errorMessage(err) });
      else if (code === "PASSWORD_MISMATCH") setErrors({ confirmation: errorMessage(err) });
      else setError(errorMessage(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      size="sm"
      title={`Redefinir senha de ${employee.name}`}
      description="Todas as sessões abertas do funcionário serão encerradas e ele precisará entrar com a nova senha."
      onClose={() => !busy && onClose()}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" form="password-form" loading={busy}>
            Redefinir senha
          </Button>
        </>
      }
    >
      <form
        id="password-form"
        noValidate
        className="space-y-4"
        onSubmit={(ev) => {
          ev.preventDefault();
          void submit();
        }}
      >
        {error && <Alert>{error}</Alert>}
        <PasswordField label="Nova senha" value={password} onChange={setPassword} error={errors.password} disabled={busy} autoFocus />
        <PasswordField label="Confirmação da nova senha" value={confirmation} onChange={setConfirmation} error={errors.confirmation} disabled={busy} />
        <p className="text-xs text-slate-500">Mínimo de 12 caracteres, sem espaços no início ou no fim. A senha anterior não é exibida nem recuperável.</p>
      </form>
    </Dialog>
  );
}
