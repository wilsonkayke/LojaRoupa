"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogOut, PanelLeftClose, PanelLeftOpen, Store, X } from "lucide-react";
import { adminConfig } from "../../config/admin";
import { useAuth } from "./AuthProvider";
import { isNavActive, navForRole, type NavItem } from "./nav";

interface SidebarProps {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onLogout: () => void;
  loggingOut: boolean;
}

const itemBase = "flex h-9 w-full items-center gap-3 rounded-md px-2.5 text-sm transition-colors";

function NavEntry({ item, collapsed, active, onNavigate }: { item: NavItem; collapsed: boolean; active: boolean; onNavigate: () => void }) {
  const Icon = item.icon;
  const label = collapsed ? <span className="sr-only">{item.label}</span> : <span className="truncate">{item.label}</span>;

  if (!item.href) {
    return (
      <div
        aria-disabled="true"
        title={`${item.label} — em breve`}
        className={`${itemBase} cursor-not-allowed text-slate-500 ${collapsed ? "justify-center" : ""}`}
      >
        <Icon className="size-4 shrink-0" aria-hidden />
        {label}
        {!collapsed && (
          <span className="ml-auto rounded border border-slate-700 px-1.5 py-px text-[10px] font-medium uppercase tracking-wide text-slate-500">
            Em breve
          </span>
        )}
        {collapsed && <span className="sr-only"> (em breve)</span>}
      </div>
    );
  }

  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      title={collapsed ? item.label : undefined}
      className={`${itemBase} ${collapsed ? "justify-center" : ""} ${
        active ? "bg-indigo-600 text-white" : "text-slate-300 hover:bg-slate-800 hover:text-white"
      } focus-visible:outline-2 focus-visible:outline-indigo-400`}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {label}
    </Link>
  );
}

export function Sidebar({ collapsed, onToggleCollapsed, mobileOpen, onCloseMobile, onLogout, loggingOut }: SidebarProps) {
  const { state } = useAuth();
  const groups = navForRole(state.status === "authenticated" ? state.user.role : undefined);
  const pathname = usePathname();
  // Collapsing applies to desktop only; the mobile drawer always shows labels.
  const narrow = collapsed && !mobileOpen;

  return (
    <>
      {mobileOpen && <div className="fixed inset-0 z-30 bg-slate-900/50 lg:hidden" aria-hidden onClick={onCloseMobile} />}
      <aside
        id="admin-sidebar"
        aria-label="Menu administrativo"
        className={`fixed inset-y-0 left-0 z-40 flex flex-col bg-slate-900 text-slate-300 transition-[width,transform] duration-200 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        } ${narrow ? "w-16" : "w-60"}`}
      >
        <div className={`flex h-14 shrink-0 items-center border-b border-slate-800 ${narrow ? "justify-center px-2" : "gap-2.5 px-4"}`}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-indigo-600 text-white">
            <Store className="size-4" aria-hidden />
          </span>
          {!narrow && (
            <div className="min-w-0 leading-tight">
              <p className="truncate text-sm font-semibold text-white">{adminConfig.storeName}</p>
              <p className="text-xs text-slate-400">Painel administrativo</p>
            </div>
          )}
          <button
            type="button"
            onClick={onCloseMobile}
            className="ml-auto rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
            aria-label="Fechar menu"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-2 py-3" aria-label="Navegação principal">
          {groups.map((group) => (
            <div key={group.label} className="mb-3">
              {narrow ? (
                <div className="mx-2 mb-2 border-t border-slate-800" aria-hidden />
              ) : (
                <p className="px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{group.label}</p>
              )}
              <ul className="space-y-0.5">
                {group.items.map((item) => (
                  <li key={item.label}>
                    <NavEntry item={item} collapsed={narrow} active={!!item.href && isNavActive(item.href, pathname)} onNavigate={onCloseMobile} />
                  </li>
                ))}
                {group.label === "Sistema" && (
                  <li>
                    <button
                      type="button"
                      onClick={onLogout}
                      disabled={loggingOut}
                      title={narrow ? "Sair" : undefined}
                      className={`${itemBase} ${narrow ? "justify-center" : ""} text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-60`}
                    >
                      <LogOut className="size-4 shrink-0" aria-hidden />
                      {narrow ? <span className="sr-only">Sair</span> : <span>{loggingOut ? "Saindo…" : "Sair"}</span>}
                    </button>
                  </li>
                )}
              </ul>
            </div>
          ))}
        </nav>

        <div className="hidden shrink-0 border-t border-slate-800 p-2 lg:block">
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-expanded={!collapsed}
            aria-controls="admin-sidebar"
            className={`${itemBase} ${narrow ? "justify-center" : ""} text-slate-400 hover:bg-slate-800 hover:text-white`}
          >
            {collapsed ? <PanelLeftOpen className="size-4" aria-hidden /> : <PanelLeftClose className="size-4" aria-hidden />}
            {narrow ? <span className="sr-only">Expandir menu</span> : <span>Recolher menu</span>}
          </button>
        </div>
      </aside>
    </>
  );
}
