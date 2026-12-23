"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, Lock, Store } from "lucide-react";
import { adminConfig } from "../../config/admin";
import { ApiError } from "../../lib/api";
import { login, safeAdminPath } from "../../lib/auth";
import { useAuth } from "./AuthProvider";
import { Button } from "./ui/Button";
import { TextField } from "./ui/TextField";
import { Alert, FullPageLoader } from "./ui/States";

const LOGIN_MAX = 64;
const PASSWORD_MAX = 256;

function messageFor(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.kind) {
      case "unauthorized":
        return "Login ou senha incorretos.";
      case "rate_limited":
        return "Muitas tentativas de acesso. Aguarde alguns minutos e tente novamente.";
      case "validation":
      case "not_found":
      case "conflict":
        return "Verifique o login e a senha informados.";
      case "forbidden":
        return "Acesso recusado pela política de segurança do servidor.";
      case "server":
        return "O servidor encontrou um problema. Tente novamente em instantes.";
      case "network":
        break;
    }
  }
  return "Não foi possível conectar ao servidor. Verifique sua conexão e tente novamente.";
}

export function LoginForm() {
  const { state, signedIn } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const next = safeAdminPath(params.get("next"));
  const expired = params.get("motivo") === "sessao-expirada";

  const [loginName, setLoginName] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{ login?: string; password?: string }>({});
  const busy = useRef(false); // guards against double submission before React re-renders
  const loginRef = useRef<HTMLInputElement>(null);

  // Already signed in (or just signed in): go to the panel.
  useEffect(() => {
    if (state.status === "authenticated") router.replace(next);
  }, [state.status, next, router]);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy.current) return;

    const errors: typeof fieldErrors = {};
    if (!loginName.trim()) errors.login = "Informe o login.";
    if (!password) errors.password = "Informe a senha.";
    setFieldErrors(errors);
    if (errors.login || errors.password) return;

    busy.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const user = await login(loginName.trim(), password);
      setPassword("");
      signedIn(user); // the effect above redirects
    } catch (err) {
      setError(messageFor(err));
      setPassword("");
      busy.current = false;
      setSubmitting(false);
      loginRef.current?.focus();
    }
  }

  if (state.status === "loading" || state.status === "authenticated") {
    return <FullPageLoader label={state.status === "authenticated" ? "Entrando…" : "Carregando…"} />;
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <span className="mb-3 flex size-11 items-center justify-center rounded-lg bg-slate-900 text-white">
            <Store className="size-5" aria-hidden />
          </span>
          <h1 className="text-lg font-semibold text-slate-900">{adminConfig.storeName}</h1>
          <p className="text-sm text-slate-500">Acesso ao painel administrativo</p>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
          <form onSubmit={handleSubmit} method="post" noValidate aria-busy={submitting} className="space-y-4">
            {expired && !error && <Alert tone="info">Sua sessão expirou. Entre novamente para continuar.</Alert>}
            {state.status === "error" && !error && (
              <Alert tone="warning">Não foi possível verificar sua sessão. O servidor pode estar indisponível.</Alert>
            )}
            {error && <Alert>{error}</Alert>}

            <TextField
              ref={loginRef}
              label="Login"
              name="username"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              autoFocus
              required
              maxLength={LOGIN_MAX}
              value={loginName}
              onChange={(e) => setLoginName(e.target.value)}
              disabled={submitting}
              error={fieldErrors.login}
            />

            <TextField
              label="Senha"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              required
              maxLength={PASSWORD_MAX}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              error={fieldErrors.password}
              endAdornment={
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                  aria-pressed={showPassword}
                  className="rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-indigo-600"
                >
                  {showPassword ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
                </button>
              }
            />

            <Button type="submit" fullWidth loading={submitting}>
              {submitting ? "Entrando…" : "Entrar"}
            </Button>
          </form>
        </div>

        <p className="mt-6 flex items-center justify-center gap-1.5 text-xs text-slate-500">
          <Lock className="size-3.5" aria-hidden />
          Acesso restrito a funcionários autorizados.
        </p>
      </div>
    </main>
  );
}
