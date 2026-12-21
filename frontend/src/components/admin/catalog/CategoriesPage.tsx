"use client";

import { useCallback, useEffect, useState } from "react";
import { Pencil, Plus, Power, Search, Tags } from "lucide-react";
import { catalogApi, type Category } from "../../../lib/catalog";
import { errorMessage } from "../../../lib/errors";
import { useAuth } from "../AuthProvider";
import { Button } from "../ui/Button";
import { ConfirmDialog, Dialog } from "../ui/Dialog";
import { Select } from "../ui/Fields";
import { ActionMenu, Card, EmptyState, PageHeader } from "../ui/Misc";
import { Alert, ErrorState, Spinner } from "../ui/States";
import { TextField } from "../ui/TextField";
import { StatusBadge } from "./shared";

type Status = "active" | "inactive" | "all";

export function CategoriesPage() {
  const { state } = useAuth();
  const canManage = state.status === "authenticated" && state.user.role !== "SELLER";
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<Status>("all");
  const [rows, setRows] = useState<Category[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<Category | "new" | null>(null);
  const [confirming, setConfirming] = useState<Category | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      catalogApi
        .listCategories({ search: search.trim() || undefined, status })
        .then((data) => {
          if (!alive) return;
          setRows(data);
          setLoadError(null);
        })
        .catch((err: unknown) => alive && setLoadError(errorMessage(err)));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [search, status, reloadKey]);

  async function toggle(cat: Category) {
    setBusy(true);
    setActionError(null);
    try {
      await catalogApi.setCategoryActive(cat.id, !cat.active);
      setNotice(cat.active ? `Categoria "${cat.name}" inativada.` : `Categoria "${cat.name}" reativada.`);
      setConfirming(null);
      reload();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <PageHeader
        title="Categorias"
        description="Organize os produtos da loja. Categorias inativas deixam de ser oferecidas no cadastro, mas mantêm os vínculos existentes."
        actions={
          canManage && (
            <Button onClick={() => setEditing("new")}>
              <Plus className="size-4" aria-hidden />
              Nova categoria
            </Button>
          )
        }
      />
      {notice && (
        <div className="mb-4">
          <Alert tone="info">{notice}</Alert>
        </div>
      )}
      <Card>
        <div className="mb-4 flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
            <label htmlFor="category-search" className="sr-only">
              Pesquisar categorias
            </label>
            <input
              id="category-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Pesquisar por nome"
              className="h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
            />
          </div>
          {canManage && (
            <Select label="Situação" hideLabel value={status} onChange={(e) => setStatus(e.target.value as Status)} className="sm:w-44">
              <option value="all">Todas as situações</option>
              <option value="active">Ativas</option>
              <option value="inactive">Inativas</option>
            </Select>
          )}
        </div>

        {loadError ? (
          <div className="py-8">
            <ErrorState title="Não foi possível carregar as categorias" description={loadError} onRetry={reload} />
          </div>
        ) : rows === null ? (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Tags}
            title={search || status !== "all" ? "Nenhuma categoria encontrada" : "Nenhuma categoria cadastrada"}
            description={search || status !== "all" ? "Ajuste a pesquisa ou o filtro." : canManage ? "Crie a primeira categoria para organizar o catálogo." : undefined}
          />
        ) : (
          <div className="-mx-4 overflow-x-auto lg:-mx-5">
            <table className="w-full min-w-[520px] text-sm">
              <thead>
                <tr className="border-y border-slate-100 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                  <th className="px-4 py-2.5 lg:px-5">Nome</th>
                  <th className="px-4 py-2.5">Produtos</th>
                  <th className="px-4 py-2.5">Situação</th>
                  {canManage && <th className="w-12 px-4 py-2.5 lg:pr-5"><span className="sr-only">Ações</span></th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((c) => (
                  <tr key={c.id} className={c.active ? "" : "bg-slate-50/60 text-slate-500"}>
                    <td className="px-4 py-3 font-medium text-slate-900 lg:px-5">{c.name}</td>
                    <td className="px-4 py-3 tabular-nums">{c.productCount}</td>
                    <td className="px-4 py-3">
                      <StatusBadge active={c.active} />
                    </td>
                    {canManage && (
                      <td className="px-4 py-3 text-right lg:pr-5">
                        <ActionMenu
                          label={`Ações da categoria ${c.name}`}
                          actions={[
                            { label: "Editar nome", icon: Pencil, onSelect: () => setEditing(c) },
                            c.active
                              ? { label: "Inativar", icon: Power, tone: "danger", onSelect: () => setConfirming(c) }
                              : { label: "Reativar", icon: Power, onSelect: () => toggle(c) },
                          ]}
                        />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {editing && (
        <CategoryForm
          category={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(c, created) => {
            setEditing(null);
            setNotice(created ? `Categoria "${c.name}" criada.` : `Categoria renomeada para "${c.name}".`);
            reload();
          }}
        />
      )}
      <ConfirmDialog
        open={confirming !== null}
        title="Inativar categoria?"
        description={
          confirming
            ? `"${confirming.name}" deixará de ser oferecida no cadastro de produtos. Os ${confirming.productCount} vínculo(s) existentes serão mantidos.`
            : ""
        }
        confirmLabel="Inativar"
        loading={busy}
        onClose={() => {
          setConfirming(null);
          setActionError(null);
        }}
        onConfirm={() => confirming && toggle(confirming)}
      />
      {actionError && !confirming && (
        <div className="mt-4">
          <Alert>{actionError}</Alert>
        </div>
      )}
    </div>
  );
}

export function CategoryForm({ category, onClose, onSaved }: { category: Category | null; onClose: () => void; onSaved: (c: Category, created: boolean) => void }) {
  const [name, setName] = useState(category?.name ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const value = name.trim().replace(/\s+/g, " ");
    if (!value) {
      setError("Informe o nome da categoria.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = category ? await catalogApi.renameCategory(category.id, value) : await catalogApi.createCategory(value);
      onSaved(saved, !category);
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      title={category ? "Editar categoria" : "Nova categoria"}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" form="category-form" loading={saving}>
            Salvar
          </Button>
        </>
      }
    >
      <form id="category-form" onSubmit={submit} noValidate>
        <TextField label="Nome" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoFocus required error={error ?? undefined} />
        <p className="mt-2 text-xs text-slate-500">Nomes iguais com diferença apenas de maiúsculas ou espaços não são permitidos.</p>
      </form>
    </Dialog>
  );
}
