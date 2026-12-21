"use client";

import { Boxes, CalendarDays, ClipboardList, Package, ShoppingCart, TrendingUp, TriangleAlert, type LucideIcon } from "lucide-react";
import { roleLabel } from "../../lib/auth";
import { useAuth } from "./AuthProvider";

function greeting(hour: number): string {
  if (hour < 12) return "Bom dia";
  if (hour < 18) return "Boa tarde";
  return "Boa noite";
}

const INDICATORS: { title: string; icon: LucideIcon; hint: string }[] = [
  { title: "Vendas do dia", icon: TrendingUp, hint: "Disponível com o módulo de PDV." },
  { title: "Pedidos pendentes", icon: ClipboardList, hint: "Disponível com o módulo de pedidos." },
  { title: "Estoque baixo", icon: TriangleAlert, hint: "Disponível com o módulo de estoque." },
];

const QUICK_ACTIONS: { label: string; icon: LucideIcon }[] = [
  { label: "Abrir PDV", icon: ShoppingCart },
  { label: "Cadastrar produto", icon: Package },
  { label: "Consultar estoque", icon: Boxes },
];

export function Dashboard() {
  const { state } = useAuth();
  if (state.status !== "authenticated") return null; // the guard never renders this without a session
  const { user } = state;
  const now = new Date();
  const firstName = user.name.trim().split(/\s+/)[0] || user.name;
  const today = new Intl.DateTimeFormat("pt-BR", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(now);

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">
            {greeting(now.getHours())}, {firstName}
          </h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-500">
            <span className="inline-flex items-center rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">
              {roleLabel(user.role)}
            </span>
            <span className="inline-flex items-center gap-1.5 first-letter:uppercase">
              <CalendarDays className="size-4" aria-hidden />
              <time dateTime={now.toISOString().slice(0, 10)}>{today}</time>
            </span>
          </p>
        </div>
      </section>

      <section aria-labelledby="indicadores">
        <h2 id="indicadores" className="mb-3 text-sm font-semibold text-slate-700">
          Indicadores
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {INDICATORS.map(({ title, icon: Icon, hint }) => (
            <div key={title} className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium text-slate-600">{title}</p>
                <Icon className="size-4 text-slate-400" aria-hidden />
              </div>
              <p className="mt-3 text-sm font-medium text-slate-400">Sem dados</p>
              <p className="mt-1 text-xs text-slate-500">{hint}</p>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="acoes-rapidas">
        <h2 id="acoes-rapidas" className="mb-3 text-sm font-semibold text-slate-700">
          Ações rápidas
        </h2>
        <div className="grid gap-3 sm:grid-cols-3">
          {QUICK_ACTIONS.map(({ label, icon: Icon }) => (
            <div
              key={label}
              aria-disabled="true"
              className="flex items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-white px-4 py-3 text-sm text-slate-500"
            >
              <Icon className="size-4 shrink-0" aria-hidden />
              <span className="flex-1">{label}</span>
              <span className="rounded border border-slate-200 px-1.5 py-px text-[10px] font-medium uppercase tracking-wide">Em breve</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
