"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Copy, Eye, EyeOff, Pencil, Power } from "lucide-react";
import { catalogApi, type Product } from "../../../lib/catalog";
import { errorMessage } from "../../../lib/errors";
import { formatBRL } from "../../../lib/money";
import { useAuth } from "../AuthProvider";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Badge, Card, PageHeader } from "../ui/Misc";
import { Alert, ErrorState, Spinner } from "../ui/States";
import { Price, PRODUCT_TYPE_LABEL, StatusBadge, StockBadge, Thumb, VisibilityBadge } from "./shared";

const NOTICES: Record<string, string> = {
  criado: "Produto cadastrado com sucesso.",
  salvo: "Alterações salvas.",
};

export function ProductDetail({ productId }: { productId: number }) {
  const { state } = useAuth();
  const canManage = state.status === "authenticated" && state.user.role !== "SELLER";
  const router = useRouter();
  const params = useSearchParams();
  const [result, setResult] = useState<{ product?: Product; error?: string; notFound?: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(NOTICES[params.get("aviso") ?? ""] ?? null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    catalogApi.getProduct(productId).then(
      (product) => alive && setResult({ product }),
      (err: unknown) => alive && setResult({ error: errorMessage(err), notFound: (err as { kind?: string }).kind === "not_found" }),
    );
    return () => {
      alive = false;
    };
  }, [productId, reloadKey]);

  async function act(action: () => Promise<Product>, message: string) {
    setBusy(true);
    setActionError(null);
    try {
      setResult({ product: await action() });
      setNotice(message);
      setConfirmOff(false);
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function duplicate() {
    setBusy(true);
    setActionError(null);
    try {
      const copy = await catalogApi.duplicateProduct(productId);
      router.push(`/admin/produtos/${copy.id}/editar?aviso=copia`);
    } catch (err) {
      setActionError(errorMessage(err));
      setBusy(false);
    }
  }

  if (!result) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }
  if (!result.product) {
    return (
      <div className="py-16">
        <ErrorState
          title={result.notFound ? "Produto não encontrado" : "Não foi possível carregar o produto"}
          description={result.notFound ? "Ele pode ter sido inativado ou não existir." : result.error}
          onRetry={result.notFound ? undefined : () => setReloadKey((k) => k + 1)}
        />
        <div className="mt-4 text-center">
          <Link href="/admin/produtos" className="text-sm font-medium text-indigo-700 hover:underline">
            Voltar para produtos
          </Link>
        </div>
      </div>
    );
  }

  const p = result.product;
  const colors = [...new Set(p.variants.map((v) => v.color))];
  const sizes = [...new Set(p.variants.map((v) => v.size))];
  const byKey = new Map(p.variants.map((v) => [`${v.color}\u0000${v.size}`, v]));
  const main = p.images.find((i) => i.isMain) ?? p.images[0];

  return (
    <div>
      <Link href="/admin/produtos" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900">
        <ArrowLeft className="size-4" aria-hidden />
        Produtos
      </Link>
      <PageHeader
        title={p.name}
        description={`${PRODUCT_TYPE_LABEL[p.type]} · atualizado em ${new Date(p.updatedAt).toLocaleString("pt-BR")}`}
        actions={
          canManage && (
            <>
              <Button variant="secondary" onClick={duplicate} disabled={busy}>
                <Copy className="size-4" aria-hidden />
                Duplicar
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => act(() => catalogApi.setProductVisibility(p.id, !p.visibleOnSite), p.visibleOnSite ? "Produto ocultado do site." : "Produto visível no site.")}
              >
                {p.visibleOnSite ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
                {p.visibleOnSite ? "Ocultar do site" : "Exibir no site"}
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => (p.active ? setConfirmOff(true) : act(() => catalogApi.setProductActive(p.id, true), "Produto reativado."))}
              >
                <Power className="size-4" aria-hidden />
                {p.active ? "Inativar" : "Reativar"}
              </Button>
              <Link href={`/admin/produtos/${p.id}/editar`} className="inline-flex h-10 items-center gap-2 rounded-md bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700">
                <Pencil className="size-4" aria-hidden />
                Editar
              </Link>
            </>
          )
        }
      />
      {notice && (
        <div className="mb-4">
          <Alert tone="info">{notice}</Alert>
        </div>
      )}
      {actionError && (
        <div className="mb-4">
          <Alert>{actionError}</Alert>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-3">
        <div className="space-y-5 xl:col-span-2">
          <Card title="Resumo">
            <div className="flex flex-col gap-4 sm:flex-row">
              <Thumb url={main?.url ?? null} alt={main?.altText ?? p.name} size="lg" />
              <dl className="grid flex-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs text-slate-500">Preço</dt>
                  <dd className="mt-0.5">
                    <Price salePrice={p.salePrice} promotionalPrice={p.promotionalPrice} />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Disponibilidade</dt>
                  <dd className="mt-0.5">
                    <StockBadge status={p.stockStatus} available={p.availableStock} />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Situação</dt>
                  <dd className="mt-0.5 flex flex-wrap gap-1.5">
                    <StatusBadge active={p.active} />
                    <VisibilityBadge active={p.active} visibleOnSite={p.visibleOnSite} />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-500">Categorias</dt>
                  <dd className="mt-0.5 flex flex-wrap gap-1">
                    {p.categories.length ? p.categories.map((c) => <Badge key={c.id} tone={c.active ? "neutral" : "slate"}>{c.name}</Badge>) : "—"}
                  </dd>
                </div>
                {[["Estilo", p.style], ["Manga", p.sleeveType], ["Tecido", p.fabric]].map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-xs text-slate-500">{label}</dt>
                    <dd className="mt-0.5 text-slate-800">{value || "—"}</dd>
                  </div>
                ))}
              </dl>
            </div>
            {p.description && <p className="mt-4 whitespace-pre-line border-t border-slate-100 pt-4 text-sm text-slate-700">{p.description}</p>}
          </Card>

          {p.type === "SIMPLE" ? (
            <Card title="Estoque por cor e tamanho" description="Disponível = físico − reservado. Alterações de estoque: módulo de estoque.">
              {p.variants.length === 0 ? (
                <p className="text-sm text-slate-500">Nenhuma variação {canManage ? "cadastrada" : "ativa"}.</p>
              ) : (
                <div className="overflow-x-auto rounded-md border border-slate-200">
                  <table className="w-full min-w-max text-sm">
                    <thead>
                      <tr className="bg-slate-50 text-xs text-slate-600">
                        <th scope="col" className="px-3 py-2 text-left font-medium">Cor \ Tamanho</th>
                        {sizes.map((s) => (
                          <th key={s} scope="col" className="min-w-16 px-2 py-2 font-semibold text-slate-800">{s}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {colors.map((c) => (
                        <tr key={c} className="border-t border-slate-100">
                          <th scope="row" className="px-3 py-1.5 text-left font-medium text-slate-800">{c}</th>
                          {sizes.map((s) => {
                            const v = byKey.get(`${c}\u0000${s}`);
                            if (!v) return <td key={s} className="px-2 py-1.5 text-center text-slate-300" aria-label="Combinação inexistente">·</td>;
                            const tone = !v.active ? "text-slate-400 line-through" : v.availableStock <= 0 ? "bg-red-50 text-red-700" : v.lowStock ? "bg-amber-50 text-amber-800" : "text-slate-800";
                            return (
                              <td key={s} className="px-1 py-1 text-center">
                                <span className={`block rounded px-2 py-1 tabular-nums ${tone}`} title={`${v.sku}${v.active ? "" : " (inativa)"}`}>{v.availableStock}</span>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          ) : (
            <Card title="Componentes do conjunto" description="Disponibilidade calculada pelos componentes; o conjunto não tem estoque próprio.">
              <ul className="divide-y divide-slate-100">
                {p.kitComponents.map((c) => (
                  <li key={c.componentProductId} className="flex items-center gap-3 py-2 text-sm">
                    <Link href={`/admin/produtos/${c.componentProductId}`} className="min-w-0 flex-1 truncate font-medium text-slate-800 hover:underline">{c.name}</Link>
                    <span className="text-slate-500">× {c.quantity}</span>
                    <span className="tabular-nums">{formatBRL(c.salePrice)}</span>
                    <Badge tone={c.availableStock > 0 ? "green" : "red"}>{c.availableStock} disp.</Badge>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {p.type === "SIMPLE" && p.variants.length > 0 && (
            <Card title="Variações">
              <div className="-mx-4 overflow-x-auto lg:-mx-5">
                <table className="w-full min-w-[640px] text-sm">
                  <thead>
                    <tr className="border-y border-slate-100 bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                      <th className="px-4 py-2 lg:px-5">Variação</th>
                      <th className="px-3 py-2">SKU</th>
                      <th className="px-3 py-2">Código de barras</th>
                      {canManage && <th className="px-3 py-2">Custo</th>}
                      <th className="px-3 py-2">Disponível</th>
                      <th className="px-3 py-2">Mínimo</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {p.variants.map((v) => (
                      <tr key={v.id} className={v.active ? "" : "text-slate-400"}>
                        <td className="px-4 py-2 font-medium lg:px-5">
                          {v.color} / {v.size} {!v.active && <Badge tone="slate">inativa</Badge>}
                        </td>
                        <td className="px-3 py-2 font-mono text-xs">{v.sku}</td>
                        <td className="px-3 py-2 font-mono text-xs">{v.barcode ?? "—"}</td>
                        {canManage && <td className="px-3 py-2 tabular-nums">{formatBRL(v.costPrice)}</td>}
                        <td className="px-3 py-2 tabular-nums">{v.availableStock}</td>
                        <td className="px-3 py-2 tabular-nums">{v.minimumStock}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>

        <Card title="Imagens" className="h-fit">
          {p.images.length === 0 ? (
            <p className="text-sm text-slate-500">Nenhuma imagem cadastrada.</p>
          ) : (
            <ul className="grid grid-cols-3 gap-2 xl:grid-cols-2">
              {p.images.map((i) => (
                <li key={i.id} className="space-y-1">
                  <Thumb url={i.url} alt={i.altText ?? p.name} size="lg" />
                  <p className="text-xs text-slate-500">
                    {i.isMain ? "Principal" : `#${i.position + 1}`}
                    {i.color ? ` · ${i.color}` : ""}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <ConfirmDialog
        open={confirmOff}
        title="Inativar produto?"
        description={`"${p.name}" deixará de ser vendido no PDV e no site. O histórico e o estoque são preservados.`}
        confirmLabel="Inativar"
        loading={busy}
        onClose={() => setConfirmOff(false)}
        onConfirm={() => act(() => catalogApi.setProductActive(p.id, false), "Produto inativado.")}
      />
    </div>
  );
}
