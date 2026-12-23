"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "./AuthProvider";
import { AdminShell } from "./AdminShell";
import { ErrorState, FullPageLoader } from "./ui/States";

/**
 * Renders the panel only after the backend confirmed the session, so protected
 * UI never flashes. This is a UX gate: every API call is authorized by the backend.
 */
export function AdminGuard({ children }: { children: React.ReactNode }) {
  const { state, refresh } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (state.status !== "unauthenticated") return;
    if (state.reason === "logout") {
      router.replace("/admin/login");
      return;
    }
    const params = new URLSearchParams();
    if (pathname !== "/admin") params.set("next", pathname);
    if (state.reason === "expired") params.set("motivo", "sessao-expirada");
    const qs = params.toString();
    router.replace(`/admin/login${qs ? `?${qs}` : ""}`);
  }, [state, pathname, router]);

  if (state.status === "authenticated") return <AdminShell user={state.user}>{children}</AdminShell>;
  if (state.status === "error") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-100">
        <ErrorState onRetry={refresh} />
      </div>
    );
  }
  return <FullPageLoader label={state.status === "loading" ? "Verificando sessão…" : "Redirecionando…"} />;
}
