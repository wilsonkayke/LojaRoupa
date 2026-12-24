"use client";

import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { ApiError } from "../../../lib/api";
import { roleLabel } from "../../../lib/auth";
import { errorMessage } from "../../../lib/errors";
import { formatBRL } from "../../../lib/money";
import { posApi, type AuthorizationGrant } from "../../../lib/pos";
import type { CartLineInput, DiscountInput } from "../../../lib/pos-cart";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Alert } from "../ui/States";
import { TextField } from "../ui/TextField";

/**
 * Manager authorization of a discount above the operator's limit, inside the
 * PDV. The authorizer's login and password are sent once to the server and
 * wiped from memory right after; they are never stored (no storage, no
 * autofill save) and no session is created or replaced: the operator stays
 * logged in. The answer is a single-use token valid for 2 minutes, bound to
 * this exact cart, seller and cash session.
 */
export function AuthorizationDialog({
  open,
  items,
  discount,
  sellerId,
  requestedAmount,
  requiredRole,
  onClose,
  onGranted,
}: {
  open: boolean;
  items: CartLineInput[];
  discount: DiscountInput;
  sellerId: number | null;
  requestedAmount: string | null;
  requiredRole: string | null;
  onClose: () => void;
  onGranted: (g: AuthorizationGrant) => void;
}) {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function close() {
    setPassword("");
    setLogin("");
    setError(null);
    onClose();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!sellerId) return setError("Selecione o vendedor antes de solicitar a autorização.");
    if (!login.trim() || !password) return setError("Informe o login e a senha de quem autoriza.");
    setBusy(true);
    setError(null);
    const secret = password;
    setPassword(""); // never kept after the request leaves
    try {
      const g = await posApi.authorize({ items, discount, sellerId, login: login.trim(), password: secret });
      setLogin("");
      onGranted(g);
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "AUTHORIZATION_DENIED"
          ? "Autorização recusada: credenciais inválidas ou perfil sem permissão para este desconto."
          : err instanceof ApiError && err.code === "AUTHORIZATION_RATE_LIMITED"
            ? "Muitas tentativas de autorização. Aguarde alguns minutos."
            : errorMessage(err),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      size="sm"
      title="Autorização de desconto"
      description="Quem autoriza digita o próprio login e senha. A sessão do operador continua a mesma."
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" form="pos-authorize" loading={busy}>
            <ShieldCheck className="size-4" aria-hidden /> Autorizar
          </Button>
        </>
      }
    >
      <form id="pos-authorize" onSubmit={submit} className="space-y-3" autoComplete="off">
        <p className="text-sm text-slate-700">
          Desconto solicitado: <strong>{requestedAmount ? formatBRL(requestedAmount) : "—"}</strong>
          {requiredRole ? (
            <>
              {" "}
              · exige <strong>{roleLabel(requiredRole)}</strong>
              {requiredRole === "OWNER" ? " (acima de 20%)" : ""}.
            </>
          ) : null}
        </p>
        <TextField label="Login de quem autoriza" value={login} onChange={(e) => setLogin(e.target.value.slice(0, 100))} autoComplete="off" autoFocus name="pdv-authorizer" />
        <TextField
          label="Senha"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value.slice(0, 200))}
          autoComplete="new-password"
          name="pdv-authorizer-secret"
        />
        <p className="text-xs text-slate-500">Vale por 2 minutos e uma única venda. Qualquer mudança no carrinho, desconto ou vendedor exige nova autorização.</p>
        {error && <Alert>{error}</Alert>}
      </form>
    </Dialog>
  );
}
