"use client";

import { useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { ApiError } from "../../../lib/api";
import { collapseName, loginError, nameError, normalizeLogin, passwordErrors, ROLE_HELP } from "../../../lib/employee-form";
import { employeesApi, type Employee, type EmployeeRole } from "../../../lib/employees";
import { errorMessage } from "../../../lib/errors";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Alert } from "../ui/States";
import { TextField } from "../ui/TextField";
import { PasswordField } from "./PasswordField";
import { EMPLOYEE_ROLE_LABEL } from "./shared";

type Step = "form" | "confirmRole" | "discard";
type Errors = Partial<Record<"name" | "login" | "password" | "confirmation", string>>;

/**
 * Create (with password) or edit (name, login, profile — no password) an
 * employee. A profile change asks for an explicit confirmation step; closing
 * with unsaved changes asks before discarding. Passwords stay only in this
 * component's state and are dropped when it unmounts.
 */
export function EmployeeFormDialog({ employee, onClose, onSaved }: { employee: Employee | null; onClose: () => void; onSaved: (e: Employee, created: boolean) => void }) {
  const editing = employee !== null;
  const [base, setBase] = useState(employee);
  const [name, setName] = useState(employee?.name ?? "");
  const [login, setLogin] = useState(employee?.login ?? "");
  const [role, setRole] = useState<EmployeeRole>(employee?.role ?? "SELLER");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [step, setStep] = useState<Step>("form");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const dirty = editing
    ? collapseName(name) !== base!.name || normalizeLogin(login) !== base!.login || role !== base!.role
    : !!(name.trim() || login.trim() || password || confirmation || role !== "SELLER");
  const roleChanged = editing && role !== base!.role;

  function requestClose() {
    if (busy) return;
    if (dirty && step === "form") setStep("discard");
    else onClose();
  }

  function validate(): boolean {
    const e: Errors = { name: nameError(name), login: loginError(login) };
    if (!editing) {
      const p = passwordErrors(password, confirmation);
      e.password = p.password;
      e.confirmation = p.confirmation;
    }
    setErrors(e);
    return !Object.values(e).some(Boolean);
  }

  async function submit(confirmed = false) {
    if (inFlight.current) return; // double click / Enter repeat
    setError(null);
    if (!validate()) return;
    if (roleChanged && !confirmed) return setStep("confirmRole");
    inFlight.current = true;
    setBusy(true);
    try {
      const body = { name: collapseName(name), login: normalizeLogin(login), role };
      const saved = editing
        ? await employeesApi.update(base!.id, { ...body, version: base!.version, ...(roleChanged ? { confirmRoleChange: true } : {}) })
        : await employeesApi.create({ ...body, password, passwordConfirmation: confirmation });
      setPassword("");
      setConfirmation("");
      onSaved(saved, !editing);
    } catch (err) {
      setStep("form");
      const code = err instanceof ApiError ? err.code : undefined;
      if (code === "LOGIN_TAKEN") setErrors((e) => ({ ...e, login: "Este login já está em uso. Escolha outro." }));
      else if (code === "PASSWORD_MISMATCH") setErrors((e) => ({ ...e, confirmation: errorMessage(err) }));
      else if (code === "INVALID_PASSWORD") setErrors((e) => ({ ...e, password: errorMessage(err) }));
      else {
        setStale(code === "EMPLOYEE_STALE");
        setError(errorMessage(err));
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function reloadCurrent() {
    if (!base) return;
    setBusy(true);
    try {
      const fresh = await employeesApi.get(base.id);
      setBase(fresh);
      setName(fresh.name);
      setLogin(fresh.login);
      setRole(fresh.role);
      setStale(false);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const title = editing ? `Editar ${base!.name}` : "Novo funcionário";

  if (step === "discard") {
    return (
      <Dialog
        open
        size="sm"
        title="Descartar alterações?"
        description="As informações digitadas neste formulário serão perdidas."
        onClose={() => setStep("form")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setStep("form")} autoFocus>
              Continuar editando
            </Button>
            <Button variant="danger" onClick={onClose}>
              Descartar
            </Button>
          </>
        }
      />
    );
  }

  if (step === "confirmRole") {
    return (
      <Dialog
        open
        size="sm"
        title="Confirmar mudança de perfil?"
        onClose={() => setStep("form")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setStep("form")} disabled={busy}>
              Voltar
            </Button>
            <Button onClick={() => void submit(true)} loading={busy} autoFocus>
              Confirmar mudança
            </Button>
          </>
        }
      >
        <div className="space-y-2 text-sm text-slate-700">
          <p>
            <strong>{collapseName(name)}</strong> passará de <strong>{EMPLOYEE_ROLE_LABEL[base!.role]}</strong> para <strong>{EMPLOYEE_ROLE_LABEL[role]}</strong>.
          </p>
          <p>{ROLE_HELP[role]}</p>
          <p>Todas as sessões abertas do funcionário serão encerradas: ele precisará entrar novamente para usar o novo perfil.</p>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      title={title}
      description={editing ? "Altere os dados de acesso. A senha não é alterada aqui." : "Crie o acesso de um gerente ou vendedor."}
      onClose={requestClose}
      footer={
        <>
          <Button variant="secondary" onClick={requestClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" form="employee-form" loading={busy} disabled={editing && !dirty}>
            {editing ? "Salvar alterações" : "Criar funcionário"}
          </Button>
        </>
      }
    >
      <form
        id="employee-form"
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {error && (
          <Alert>
            {error}
            {stale && (
              <button type="button" onClick={() => void reloadCurrent()} className="ml-1 font-semibold underline">
                Recarregar dados atuais
              </button>
            )}
          </Alert>
        )}
        <TextField label="Nome completo" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="off" error={errors.name} disabled={busy} autoFocus />
        <TextField
          label="Login"
          value={login}
          onChange={(e) => setLogin(e.target.value)}
          onBlur={() => setLogin((l) => normalizeLogin(l))}
          maxLength={64}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          error={errors.login}
          disabled={busy}
        />
        <p className="-mt-2 text-xs text-slate-500">Letras minúsculas sem acento, números, ponto, hífen ou sublinhado (3 a 64). Maiúsculas e espaços nas pontas são ajustados.</p>

        <fieldset>
          <legend className="mb-1.5 block text-sm font-medium text-slate-700">Perfil</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {(["SELLER", "MANAGER"] as const).map((r) => (
              <label
                key={r}
                className={`flex cursor-pointer gap-2 rounded-md border p-3 text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-indigo-600 ${role === r ? "border-indigo-500 bg-indigo-50/60" : "border-slate-200 hover:border-slate-300"}`}
              >
                <input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} disabled={busy} className="mt-0.5 accent-indigo-600" />
                <span>
                  <span className="block font-medium text-slate-900">{EMPLOYEE_ROLE_LABEL[r]}</span>
                  <span className="mt-0.5 block text-xs text-slate-500">{ROLE_HELP[r]}</span>
                </span>
              </label>
            ))}
          </div>
          <p className="mt-2 flex items-center gap-1 text-xs text-slate-500">
            <ShieldCheck className="size-3.5" aria-hidden /> O perfil de proprietário não pode ser atribuído por esta tela.
          </p>
        </fieldset>

        {!editing && (
          <div className="grid gap-4 sm:grid-cols-2">
            <PasswordField label="Senha" value={password} onChange={setPassword} error={errors.password} disabled={busy} />
            <PasswordField label="Confirmação da senha" value={confirmation} onChange={setConfirmation} error={errors.confirmation} disabled={busy} />
            <p className="-mt-2 text-xs text-slate-500 sm:col-span-2">Mínimo de 12 caracteres, sem espaços no início ou no fim. Informe a senha ao funcionário pessoalmente.</p>
          </div>
        )}
      </form>
    </Dialog>
  );
}
