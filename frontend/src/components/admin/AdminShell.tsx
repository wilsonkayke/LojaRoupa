"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "./AuthProvider";
import { Header } from "./Header";
import { Sidebar } from "./Sidebar";
import { Alert } from "./ui/States";
import type { AdminUser } from "../../lib/auth";

const COLLAPSED_KEY = "admin:sidebar-collapsed"; // UI preference only, never auth data.

export function AdminShell({ user, children }: { user: AdminUser; children: React.ReactNode }) {
  const { signOut } = useAuth();
  const router = useRouter();
  const [collapsed, setCollapsed] = useState(() => typeof window !== "undefined" && window.localStorage.getItem(COLLAPSED_KEY) === "1");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState(false);

  useEffect(() => {
    window.localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0");
  }, [collapsed]);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutError(false);
    const ok = await signOut();
    if (ok) {
      router.replace("/admin/login");
      return;
    }
    setLoggingOut(false);
    setLogoutError(true);
  }

  return (
    <div className="flex min-h-screen bg-slate-100">
      <Sidebar
        collapsed={collapsed}
        onToggleCollapsed={() => setCollapsed((v) => !v)}
        mobileOpen={mobileOpen}
        onCloseMobile={() => setMobileOpen(false)}
        onLogout={handleLogout}
        loggingOut={loggingOut}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header user={user} onOpenMobile={() => setMobileOpen(true)} onLogout={handleLogout} loggingOut={loggingOut} />
        <main id="conteudo" className="flex-1 px-4 py-5 lg:px-6 lg:py-6">
          {logoutError && (
            <div className="mb-4">
              <Alert>Não foi possível encerrar a sessão: o servidor não respondeu. Tente novamente.</Alert>
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
