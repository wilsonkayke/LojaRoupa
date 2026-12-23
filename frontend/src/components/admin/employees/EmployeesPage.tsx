"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { KeyRound, Pencil, Plus, Power, Search, ShieldAlert, UserCog } from "lucide-react";
import { employeesApi, type Employee, type EmployeePage, type EmployeeRole } from "../../../lib/employees";
import { errorMessage } from "../../../lib/errors";
import { useAuth } from "../AuthProvider";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Select } from "../ui/Fields";
import { ActionMenu, Card, EmptyState, PageHeader, Pagination } from "../ui/Misc";
import { Alert, ErrorState, Spinner } from "../ui/States";
import { EmployeeFormDialog } from "./EmployeeFormDialog";
import { PasswordDialog } from "./PasswordDialog";
import { dateFormat, EmployeeStatusBadge, RoleBadge } from "./shared";

const PAGE_SIZE = 20;
type Status = "active" | "inactive" | "all";

/** UX gate: the API refuses every /employees request from MANAGER and SELLER as well. */
export function EmployeesRoute() {
  const { state } = useAuth();
  if (state.status !== "authenticated") return null;
  if (state.user.role !== "OWNER") {
    return (
      <EmptyState
        icon={ShieldAlert}
        title="Acesso restrito"
        description="Somente o proprietário pode gerenciar funcionários."
        action={
          <Link href="/admin" className="text-sm font-medium text-indigo-700 hover:underline">
            Voltar para a visão geral
          </Link>
        }
      />
    );
  }
  return <EmployeesPage />;
}

function Stat({ label, value, hint }: { label: string; value: number | undefined; hint?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{value ?? "—"}</p>
      {hint && <p className="text-[11px] text-slate-400">{hint}</p>}
    </div>
  );
}

function EmployeesPage() {
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState({ search: "", role: "all" as EmployeeRole | "all", status: "all" as Status, page: 1 });
  const [data, setData] = useState<EmployeePage | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string } | null>(null);
  const [editing, setEditing] = useState<Employee | "new" | null>(null);
  const [resetting, setResetting] = useState<Employee | null>(null);
  const [toggling, setToggling] = useState<Employee | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  // Debounced search: typing resets to the first page.
  useEffect(() => {
    const timer = setTimeout(() => setQuery((q) => (q.search === search.trim() ? q : { ...q, search: search.trim(), page: 1 })), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let alive = true;
    employeesApi
      .list({ search: query.search || undefined, role: query.role, status: query.status, page: query.page, pageSize: PAGE_SIZE })
      .then((page) => {
        if (!alive) return;
        setData(page);
        setLoadError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setLoadError(errorMessage(err));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [query, reloadKey]);

  function load(next: Partial<typeof query>) {
    setLoading(true);
    setQuery((q) => ({ ...q, ...next }));
  }

  async function toggle(e: Employee) {
    setBusy(true);
    try {
      const saved = e.active ? await employeesApi.deactivate(e) : await employeesApi.activate(e);
      setNotice({
        tone: "info",
        text: saved.active ? `${saved.name} foi reativado. Ele precisa entrar novamente.` : `${saved.name} foi desativado e todas as sessões dele foram encerradas.`,
      });
      setToggling(null);
      reload();
    } catch (err) {
      setNotice({ tone: "error", text: errorMessage(err) });
      setToggling(null);
      reload();
    } finally {
      setBusy(false);
    }
  }

  const filtered = !!query.search || query.role !== "all" || query.status !== "all";
  const stats = data?.stats;

  return (
    <div>
      <PageHeader
        title="Funcionários"
        description="Gerencie os acessos de gerentes e vendedores. Funcionários nunca são excluídos: desative para bloquear o acesso e preservar o histórico."
        actions={
          <Button onClick={() => setEditing("new")}>
            <Plus className="size-4" aria-hidden /> Novo funcionário
          </Button>
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="Funcionários" value={stats?.total} hint="Sem contar o proprietário" />
        <Stat label="Ativos" value={stats?.active} />
        <Stat label="Inativos" value={stats?.inactive} />
        <Stat label="Gerentes" value={stats?.managers} />
        <Stat label="Vendedores" value={stats?.sellers} />
      </div>

      {notice && (
        <div className="mb-4">
          <Alert tone={notice.tone}>{notice.text}</Alert>
        </div>
      )}

      <Card>
        <div className="mb-4 flex flex-col gap-3 md:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
            <label htmlFor="employee-search" className="sr-only">
              Pesquisar funcionários
            </label>
            <input
              id="employee-search"
              type="search"
              value={search}
              maxLength={120}
              onChange={(e) => {
                setSearch(e.target.value);
                setLoading(true);
              }}
              placeholder="Pesquisar por nome ou login"
              className="h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
            />
          </div>
          <Select label="Perfil" hideLabel value={query.role} onChange={(e) => load({ role: e.target.value as EmployeeRole | "all", page: 1 })} className="md:w-44">
            <option value="all">Todos os perfis</option>
            <option value="MANAGER">Gerentes</option>
            <option value="SELLER">Vendedores</option>
          </Select>
          <Select label="Situação" hideLabel value={query.status} onChange={(e) => load({ status: e.target.value as Status, page: 1 })} className="md:w-44">
            <option value="all">Todas as situações</option>
            <option value="active">Ativos</option>
            <option value="inactive">Inativos</option>
          </Select>
        </div>

        {loadError ? (
          <div className="py-8">
            <ErrorState title="Não foi possível carregar os funcionários" description={loadError} onRetry={reload} />
          </div>
        ) : !data ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={UserCog}
            title={filtered ? "Nenhum funcionário encontrado" : "Nenhum funcionário cadastrado"}
            description={filtered ? "Ajuste a pesquisa ou os filtros." : "Cadastre gerentes e vendedores para que acessem o sistema com o próprio login."}
            action={
              !filtered && (
                <Button onClick={() => setEditing("new")}>
                  <Plus className="size-4" aria-hidden /> Novo funcionário
                </Button>
              )
            }
          />
        ) : (
          <div aria-busy={loading} className={loading ? "opacity-60 transition-opacity" : ""}>
            <div className="-mx-4 overflow-x-auto lg:-mx-5">
              <table className="w-full min-w-[720px] text-sm">
                <thead>
                  <tr className="border-y border-slate-100 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                    <th className="px-4 py-2.5 lg:px-5">Nome</th>
                    <th className="px-4 py-2.5">Login</th>
                    <th className="px-4 py-2.5">Perfil</th>
                    <th className="px-4 py-2.5">Situação</th>
                    <th className="px-4 py-2.5">Cadastro</th>
                    <th className="w-12 px-4 py-2.5 lg:pr-5">
                      <span className="sr-only">Ações</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.map((e) => (
                    <tr key={e.id} className={e.active ? "" : "bg-slate-50/60 text-slate-500"}>
                      <td className="px-4 py-3 font-medium text-slate-900 lg:px-5">{e.name}</td>
                      <td className="px-4 py-3 font-mono text-[13px]">{e.login}</td>
                      <td className="px-4 py-3">
                        <RoleBadge role={e.role} />
                      </td>
                      <td className="px-4 py-3">
                        <EmployeeStatusBadge active={e.active} />
                      </td>
                      <td className="px-4 py-3 tabular-nums">{dateFormat.format(new Date(e.createdAt))}</td>
                      <td className="px-4 py-3 text-right lg:pr-5">
                        <ActionMenu
                          label={`Ações de ${e.name}`}
                          actions={[
                            { label: "Editar", icon: Pencil, onSelect: () => setEditing(e) },
                            { label: "Redefinir senha", icon: KeyRound, onSelect: () => setResetting(e) },
                            e.active
                              ? { label: "Desativar", icon: Power, tone: "danger", onSelect: () => setToggling(e) }
                              : { label: "Reativar", icon: Power, onSelect: () => setToggling(e) },
                          ]}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.totalPages > 1 && (
              <div className="-mx-4 -mb-4 mt-2 lg:-mx-5 lg:-mb-5">
                <Pagination page={data.page} totalPages={data.totalPages} total={data.total} onPage={(p) => load({ page: p })} disabled={loading} />
              </div>
            )}
          </div>
        )}
      </Card>

      {editing && (
        <EmployeeFormDialog
          employee={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(e, created) => {
            const wasEditing = editing !== "new" ? editing : null;
            setEditing(null);
            setNotice({
              tone: "info",
              text: created
                ? `${e.name} foi cadastrado como ${e.role === "MANAGER" ? "gerente" : "vendedor"}. Informe o login "${e.login}" e a senha a ele pessoalmente.`
                : wasEditing && wasEditing.role !== e.role
                  ? `Perfil de ${e.name} alterado. As sessões abertas dele foram encerradas.`
                  : `Cadastro de ${e.name} atualizado.`,
            });
            reload();
          }}
        />
      )}
      {resetting && (
        <PasswordDialog
          employee={resetting}
          onClose={() => setResetting(null)}
          onDone={(e) => {
            setResetting(null);
            setNotice({ tone: "info", text: `Senha de ${e.name} redefinida. Todas as sessões dele foram encerradas.` });
            reload();
          }}
        />
      )}
      <ConfirmDialog
        open={toggling !== null}
        tone={toggling?.active ? "danger" : "primary"}
        title={toggling?.active ? `Desativar ${toggling.name}?` : `Reativar ${toggling?.name ?? ""}?`}
        description={
          toggling?.active
            ? "O acesso é bloqueado imediatamente: as sessões abertas são encerradas e novos logins são recusados. Ele deixa de aparecer como vendedor no PDV; vendas em espera em nome dele pedirão a escolha de outro vendedor. Todo o histórico (vendas, movimentações e reservas) é preservado."
            : "O funcionário poderá entrar novamente com a senha atual. Sessões anteriores à desativação continuam inválidas."
        }
        confirmLabel={toggling?.active ? "Desativar" : "Reativar"}
        loading={busy}
        onClose={() => setToggling(null)}
        onConfirm={() => toggling && void toggle(toggling)}
      />
    </div>
  );
}
