"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { catalogApi, type Category, type Product, type ProductInput, type ProductType, type VariantChange, type VariantInput } from "../../../lib/catalog";
import { errorMessage } from "../../../lib/errors";
import { compareMoney, formatBRL, moneyToInput, parseMoneyInput } from "../../../lib/money";
import { effectivePriceCents, toCents } from "../../../lib/pricing";
import { useAuth } from "../AuthProvider";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Checkbox, Switch, TextArea } from "../ui/Fields";
import { CategoryForm } from "./CategoriesPage";
import { PriceIndicators, ProductSummary, variantCosts } from "./ProductPricing";
import { Card, PageHeader } from "../ui/Misc";
import { Alert, ErrorState, Spinner } from "../ui/States";
import { TextField } from "../ui/TextField";
import { useUnsavedChanges } from "../useUnsavedChanges";
import { applyDefaultCost, cellKey, DEFAULT_MINIMUM_STOCK, emptyGrid, individualCostCount, isInt, presentCells, type GridState } from "./grid";
import { ImagesEditor, imageUrlError, IMAGE_RULES, type ImageDraft } from "./ImagesEditor";
import { KitComponentsEditor, type ComponentDraft } from "./KitComponentsEditor";
import { PRODUCT_TYPE_LABEL } from "./shared";
import { VariantDetails, VariantGrid } from "./VariantGrid";

interface FormState {
  type: ProductType;
  name: string;
  description: string;
  style: string;
  sleeveType: string;
  fabric: string;
  salePrice: string;
  promotionalPrice: string;
  /** Cost used for new variants; variants that follow it are updated with it. */
  defaultCost: string;
  categoryIds: number[];
  images: ImageDraft[];
  mainImageKey: string | null;
  grid: GridState;
  components: ComponentDraft[];
  active: boolean;
  visibleOnSite: boolean;
}

const SKU = /^[A-Z0-9][A-Z0-9._-]{0,63}$/;
const BARCODE = /^[0-9A-Z-]{1,64}$/;

function initialState(product?: Product): FormState {
  if (!product) {
    return {
      type: "SIMPLE", name: "", description: "", style: "", sleeveType: "", fabric: "", salePrice: "", promotionalPrice: "", defaultCost: "",
      categoryIds: [], images: [], mainImageKey: null, grid: emptyGrid(), components: [], active: true, visibleOnSite: false,
    };
  }
  const grid: GridState = { colors: [], sizes: [], cells: {} };
  for (const v of product.variants) {
    if (!grid.colors.includes(v.color)) grid.colors.push(v.color);
    if (!grid.sizes.includes(v.size)) grid.sizes.push(v.size);
    grid.cells[cellKey(v.color, v.size)] = {
      variantId: v.id, stock: v.availableStock, hasHistory: v.hasHistory, initialStock: "0", sku: v.sku, barcode: v.barcode ?? "",
      costPrice: moneyToInput(v.costPrice), minimumStock: String(v.minimumStock), active: v.active,
    };
  }
  const costs = [...new Set(product.variants.map((v) => v.costPrice ?? ""))];
  const images = product.images.map((i) => ({ key: `existing-${i.id}`, id: i.id, url: i.url, altText: i.altText ?? "", color: i.color ?? "" }));
  return {
    type: product.type, name: product.name, description: product.description ?? "", style: product.style ?? "", sleeveType: product.sleeveType ?? "",
    fabric: product.fabric ?? "", salePrice: moneyToInput(product.salePrice), promotionalPrice: moneyToInput(product.promotionalPrice),
    defaultCost: costs.length === 1 ? moneyToInput(costs[0]) : "",
    categoryIds: product.categories.map((c) => c.id), images, mainImageKey: images.find((_, i) => product.images[i]!.isMain)?.key ?? images[0]?.key ?? null,
    grid, components: product.kitComponents.map((c) => ({ productId: c.componentProductId, name: c.name, quantity: String(c.quantity) })),
    active: product.active, visibleOnSite: product.visibleOnSite,
  };
}

function validate(s: FormState, mode: "create" | "edit"): Record<string, string> {
  const e: Record<string, string> = {};
  if (!s.name.trim()) e.name = "Informe o nome do produto.";
  const sale = parseMoneyInput(s.salePrice);
  if (!sale) e.salePrice = "Informe um preço válido, por exemplo 129,90.";
  if (s.promotionalPrice.trim()) {
    const promo = parseMoneyInput(s.promotionalPrice);
    if (!promo) e.promotionalPrice = "Informe um valor válido.";
    else if (compareMoney(promo, "0.00") <= 0) e.promotionalPrice = "O preço promocional deve ser maior que zero.";
    else if (sale && compareMoney(promo, sale) >= 0) e.promotionalPrice = "O preço promocional deve ser menor que o preço de venda.";
  }
  if (s.images.length > IMAGE_RULES.max) e.images = `Máximo de ${IMAGE_RULES.max} imagens.`;
  for (const img of s.images) if (imageUrlError(img.url)) e.images = `Imagem inválida: ${img.url}`;

  if (s.type === "SIMPLE") {
    const cells = presentCells(s.grid);
    if (s.defaultCost.trim() && !parseMoneyInput(s.defaultCost)) e.defaultCost = "Informe um valor válido, por exemplo 45,00.";
    else if (cells.some(({ cell }) => !parseMoneyInput(cell.costPrice))) e.defaultCost = "Informe o custo padrão ou o custo de cada variação.";
    if (!cells.length) e.grid = "Cadastre ao menos uma combinação de cor e tamanho.";
    const skus = new Map<string, string>();
    const barcodes = new Map<string, string>();
    for (const { color, size, cell } of cells) {
      const k = cellKey(color, size);
      if (mode === "create" && !isInt(cell.initialStock)) e[k] = "Quantidade inválida.";
      if (!parseMoneyInput(cell.costPrice)) e[`${k}:cost`] = "Custo obrigatório.";
      if (!isInt(cell.minimumStock)) e[`${k}:min`] = "Inválido.";
      const sku = cell.sku.trim().replace(/\s+/g, "-");
      if (sku) {
        if (!SKU.test(sku)) e[`${k}:sku`] = "Use letras, números, . - _";
        else if (skus.has(sku)) e[`${k}:sku`] = `Repetido em ${skus.get(sku)}.`;
        else skus.set(sku, `${color} / ${size}`);
      }
      const bc = cell.barcode.trim();
      if (bc) {
        if (!BARCODE.test(bc)) e[`${k}:barcode`] = "Use dígitos, letras e hífen.";
        else if (barcodes.has(bc)) e[`${k}:barcode`] = `Repetido em ${barcodes.get(bc)}.`;
        else barcodes.set(bc, `${color} / ${size}`);
      }
    }
    if (Object.keys(e).some((k) => k.includes("\u0000"))) e.grid ??= "Revise os campos destacados nas variações.";
  } else {
    if (!s.components.length) e.components = "Selecione ao menos um produto componente.";
    if (s.components.some((c) => !isInt(c.quantity) || Number(c.quantity) < 1 || Number(c.quantity) > 99)) e.components = "Quantidade de cada componente: 1 a 99.";
  }
  return e;
}

function productInput(s: FormState): ProductInput {
  const opt = (v: string) => (v.trim() ? v.trim() : null);
  return {
    name: s.name.trim(),
    description: opt(s.description),
    style: opt(s.style),
    sleeveType: opt(s.sleeveType),
    fabric: opt(s.fabric),
    salePrice: parseMoneyInput(s.salePrice)!,
    promotionalPrice: s.promotionalPrice.trim() ? parseMoneyInput(s.promotionalPrice) : null,
    active: s.active,
    visibleOnSite: s.visibleOnSite,
    categoryIds: s.categoryIds,
    images: s.images.map((i) => ({ id: i.id, url: i.url.trim(), altText: opt(i.altText), color: i.color || null, isMain: i.key === s.mainImageKey })),
    kitComponents: s.type === "KIT" ? s.components.map((c) => ({ componentProductId: c.productId, quantity: Number(c.quantity) })) : undefined,
  };
}

function variantInput(color: string, size: string, cell: GridState["cells"][string], withStock: boolean): VariantInput {
  const sku = cell.sku.trim().replace(/\s+/g, "-");
  const v: VariantInput = {
    color,
    size,
    costPrice: parseMoneyInput(cell.costPrice)!,
    minimumStock: Number(cell.minimumStock),
    barcode: cell.barcode.trim() || null,
    ...(sku ? { sku } : {}),
  };
  if (withStock && Number(cell.initialStock) > 0) v.initialStock = Number(cell.initialStock);
  return v;
}

const ADVANCED_ERROR = /\u0000.*:/;
const ADVANCED_CODES = new Set(["SKU_TAKEN", "BARCODE_TAKEN", "SKU_LOCKED", "DUPLICATE_SKU", "DUPLICATE_BARCODE"]);

export function ProductForm({ productId }: { productId?: number }) {
  const mode = productId ? "edit" : "create";
  const router = useRouter();
  const params = useSearchParams();
  const { state: auth } = useAuth();
  const canManage = auth.status === "authenticated" && auth.user.role !== "SELLER";
  const [loaded, setLoaded] = useState<{ product?: Product; categories: Category[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(() => initialState());
  const [baseline, setBaseline] = useState(() => JSON.stringify(initialState()));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [categoryModal, setCategoryModal] = useState(false);
  const [confirmMargin, setConfirmMargin] = useState<{ loss: number; breakEven: number } | null>(null);
  const [confirmApplyCost, setConfirmApplyCost] = useState(false);
  const busy = useRef(false);
  const topRef = useRef<HTMLDivElement>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let alive = true;
    Promise.all([productId ? catalogApi.getProduct(productId) : Promise.resolve(undefined), catalogApi.listCategories({ status: "all" })]).then(
      ([product, categories]) => {
        if (!alive) return;
        const state = initialState(product);
        setLoaded({ product, categories });
        setForm(state);
        setBaseline(JSON.stringify(state));
        setLoadError(null);
      },
      (err: unknown) => alive && setLoadError(errorMessage(err)),
    );
    return () => {
      alive = false;
    };
  }, [productId, reloadKey]);

  const dirty = !saved && loaded !== null && JSON.stringify(form) !== baseline;
  const guard = useUnsavedChanges(dirty);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

  const categories = useMemo(() => {
    const all = loaded?.categories ?? [];
    // Inactive categories are offered only if already linked (they can be unlinked, never newly linked).
    return all.filter((c) => c.active || form.categoryIds.includes(c.id));
  }, [loaded, form.categoryIds]);

  const sale = parseMoneyInput(form.salePrice);
  const promo = form.promotionalPrice.trim() ? parseMoneyInput(form.promotionalPrice) : null;
  const priceCents = effectivePriceCents(sale, promo);
  const promoApplied = priceCents !== null && promo !== null && priceCents === toCents(promo) && promo !== sale;
  const costs = variantCosts(form.grid);
  const individualCosts = individualCostCount(form.grid, form.defaultCost);
  const defaultCostValue = parseMoneyInput(form.defaultCost);

  function changeDefaultCost(value: string) {
    // Variants that followed the previous default move with it; individual costs stay.
    setForm((f) => ({ ...f, defaultCost: value, grid: applyDefaultCost(f.grid, f.defaultCost, value) }));
  }

  function failValidation(found: Record<string, string>) {
    setErrors(found);
    if (Object.keys(found).some((k) => ADVANCED_ERROR.test(k))) setAdvancedOpen(true);
    setSubmitError("Revise os campos destacados antes de salvar.");
    topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy.current) return;
    const found = validate(form, mode);
    if (Object.keys(found).length) return failValidation(found);
    setErrors({});
    if (form.type === "SIMPLE" && priceCents !== null) {
      const valid = costs.filter((c): c is bigint => c !== null);
      const loss = valid.filter((c) => c > priceCents).length;
      const breakEven = valid.filter((c) => c === priceCents).length;
      if (loss || breakEven) {
        setConfirmMargin({ loss, breakEven });
        return;
      }
    }
    void save();
  }

  async function save() {
    if (busy.current) return;
    setConfirmMargin(null);
    busy.current = true;
    setSaving(true);
    setSubmitError(null);
    try {
      const info = productInput(form);
      let id: number;
      if (mode === "create") {
        const variants = form.type === "SIMPLE" ? presentCells(form.grid).map(({ color, size, cell }) => variantInput(color, size, cell, true)) : undefined;
        id = (await catalogApi.createProduct({ ...info, type: form.type, variants })).id;
      } else {
        id = productId!;
        const original = initialState(loaded!.product);
        const variantChanges: VariantChange[] = [];
        const newVariants: VariantInput[] = [];
        if (form.type === "SIMPLE") {
          for (const { color, size, cell } of presentCells(form.grid)) {
            const before = original.grid.cells[cellKey(color, size)];
            if (!cell.variantId || !before) {
              newVariants.push(variantInput(color, size, cell, false));
              continue;
            }
            const change: VariantChange = { id: cell.variantId };
            const sku = cell.sku.trim().replace(/\s+/g, "-");
            if (sku && sku !== before.sku) change.sku = sku;
            if (cell.barcode.trim() !== before.barcode) change.barcode = cell.barcode.trim() || null;
            if (parseMoneyInput(cell.costPrice) !== parseMoneyInput(before.costPrice)) change.costPrice = parseMoneyInput(cell.costPrice)!;
            if (cell.minimumStock !== before.minimumStock) change.minimumStock = Number(cell.minimumStock);
            if (cell.active !== before.active) change.active = cell.active;
            if (Object.keys(change).length > 1) variantChanges.push(change);
          }
        }
        // Single request: the server applies everything in one transaction or nothing.
        await catalogApi.updateProduct(id, { ...info, variantChanges, newVariants });
      }
      setSaved(true);
      router.replace(`/admin/produtos/${id}?aviso=${mode === "create" ? "criado" : "salvo"}`);
    } catch (err) {
      busy.current = false;
      setSaving(false);
      if (ADVANCED_CODES.has((err as { code?: string }).code ?? "")) setAdvancedOpen(true);
      // Nothing was saved (atomic on the server): the form keeps the user's input.
      setSubmitError(`${errorMessage(err)} Nenhuma alteração foi salva.`);
      topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  if (loadError) {
    return (
      <div className="py-16">
        <ErrorState title="Não foi possível carregar o formulário" description={loadError} onRetry={() => setReloadKey((k) => k + 1)} />
      </div>
    );
  }
  if (!loaded) {
    return (
      <div className="flex justify-center py-16">
        <Spinner />
      </div>
    );
  }

  const isKit = form.type === "KIT";
  const backHref = productId ? `/admin/produtos/${productId}` : "/admin/produtos";
  const advancedErrors = Object.keys(errors).filter((k) => ADVANCED_ERROR.test(k)).length;
  const variantCount = presentCells(form.grid).length;

  return (
    <>
      <form onSubmit={submit} noValidate aria-busy={saving}>
        <div ref={topRef} className="scroll-mt-20" />
        <PageHeader
          title={mode === "create" ? "Novo produto" : `Editar: ${loaded.product!.name}`}
          description={mode === "create" ? "Campos com * são obrigatórios. O resumo ao lado é atualizado enquanto você preenche." : "Saldos de estoque são somente leitura nesta tela."}
        />
        {params.get("aviso") === "copia" && mode === "edit" && (
          <div className="mb-4">
            <Alert tone="info">Cópia criada inativa e oculta do site, sem estoque e sem códigos de barras. Revise os dados antes de ativá-la.</Alert>
          </div>
        )}
        {submitError && (
          <div className="mb-4">
            <Alert>{submitError}</Alert>
          </div>
        )}

        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_17rem]">
          <div className="min-w-0 space-y-5">
            <Card title="1. Informações gerais e categorias">
              {mode === "create" && (
                <fieldset className="mb-4">
                  <legend className="mb-1.5 text-sm font-medium text-slate-700">Tipo *</legend>
                  <div className="flex flex-wrap gap-2">
                    {(["SIMPLE", "KIT"] as const).map((t) => (
                      <label key={t} className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm ${form.type === t ? "border-indigo-600 bg-indigo-50 text-indigo-800" : "border-slate-300 text-slate-700"}`}>
                        <input type="radio" name="type" value={t} checked={form.type === t} onChange={() => set("type", t)} className="size-4 text-indigo-600 focus:ring-indigo-600" />
                        {PRODUCT_TYPE_LABEL[t]}
                        <span className="text-xs text-slate-500">{t === "SIMPLE" ? "com cores e tamanhos" : "composto por outros produtos"}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              <div className="grid gap-4 md:grid-cols-3">
                <TextField label="Nome *" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={120} error={errors.name} placeholder="Ex.: Camiseta básica algodão" className="md:col-span-3" />
                <TextField label="Estilo" value={form.style} onChange={(e) => set("style", e.target.value)} maxLength={60} placeholder="Ex.: Casual" />
                <TextField label="Tipo de manga" value={form.sleeveType} onChange={(e) => set("sleeveType", e.target.value)} maxLength={60} placeholder="Ex.: Curta" />
                <TextField label="Tecido" value={form.fabric} onChange={(e) => set("fabric", e.target.value)} maxLength={60} placeholder="Ex.: Algodão" />
                <TextArea label="Descrição" value={form.description} onChange={(e) => set("description", e.target.value)} maxLength={2000} rows={3} className="md:col-span-3" />
              </div>
              <fieldset className="mt-5 border-t border-slate-100 pt-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <legend className="text-sm font-medium text-slate-700">Categorias</legend>
                  {canManage && (
                    <Button variant="ghost" className="h-8 px-2 text-xs" onClick={() => setCategoryModal(true)}>
                      <Plus className="size-3.5" aria-hidden />
                      Nova categoria
                    </Button>
                  )}
                </div>
                {categories.length === 0 ? (
                  <p className="text-sm text-slate-500">Nenhuma categoria ativa ainda. Use “Nova categoria” para criar sem sair do cadastro.</p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                    {categories.map((c) => (
                      <Checkbox
                        key={c.id}
                        label={c.active ? c.name : `${c.name} (inativa)`}
                        checked={form.categoryIds.includes(c.id)}
                        onChange={(e) => set("categoryIds", e.target.checked ? [...form.categoryIds, c.id] : form.categoryIds.filter((id) => id !== c.id))}
                      />
                    ))}
                  </div>
                )}
                <p className="mt-2 text-xs text-slate-500">Um produto pode estar em várias categorias.</p>
              </fieldset>
            </Card>

            <Card
              title="2. Preços e custos"
              description={isKit ? "Valores em reais. A disponibilidade e o custo do conjunto dependem dos componentes." : "Valores em reais. O lucro e a margem usam o preço promocional quando ele é válido."}
            >
              <div className={`grid gap-4 ${isKit ? "sm:grid-cols-2 lg:max-w-xl" : "sm:grid-cols-3"}`}>
                {!isKit && (
                  <TextField
                    label="Custo padrão (R$) *"
                    inputMode="decimal"
                    value={form.defaultCost}
                    onChange={(e) => changeDefaultCost(e.target.value)}
                    placeholder="0,00"
                    error={errors.defaultCost}
                  />
                )}
                <TextField label="Preço de venda (R$) *" inputMode="decimal" value={form.salePrice} onChange={(e) => set("salePrice", e.target.value)} placeholder="0,00" error={errors.salePrice} />
                <TextField label="Preço promocional (R$)" inputMode="decimal" value={form.promotionalPrice} onChange={(e) => set("promotionalPrice", e.target.value)} placeholder="Opcional" error={errors.promotionalPrice} />
              </div>
              {!isKit && (
                <div className="mt-4 space-y-3">
                  <p className="text-xs text-slate-500">
                    O custo padrão é aplicado às variações novas e às que ainda seguem o padrão. Custos individuais ficam em “Configurações avançadas das variações”.
                  </p>
                  {individualCosts > 0 && defaultCostValue && (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                      <span>
                        {individualCosts} {individualCosts === 1 ? "variação tem custo individual" : "variações têm custo individual"}.
                      </span>
                      <Button variant="secondary" className="h-7 px-2 text-xs" onClick={() => setConfirmApplyCost(true)}>
                        Aplicar custo padrão a todas
                      </Button>
                    </div>
                  )}
                  {canManage && <PriceIndicators priceCents={priceCents} promoApplied={promoApplied} costs={costs} />}
                </div>
              )}
            </Card>

            {isKit ? (
              <Card title="3. Componentes do conjunto" description="Somente produtos simples e ativos. Cor e tamanho são escolhidos na venda.">
                <KitComponentsEditor kitId={productId} components={form.components} onChange={(c) => set("components", c)} error={errors.components} />
              </Card>
            ) : (
              <Card
                title={mode === "create" ? "3. Cores, tamanhos e estoque inicial" : "3. Cores, tamanhos e estoque"}
                description={
                  mode === "create"
                    ? "Cada célula é uma variação e o número é o estoque inicial (0 = sem estoque). Células tracejadas são combinações que não existem."
                    : "Saldos somente leitura. Novas combinações começam com saldo zero."
                }
              >
                <VariantGrid mode={mode} grid={form.grid} onChange={(g) => set("grid", g)} defaults={{ costPrice: form.defaultCost, minimumStock: DEFAULT_MINIMUM_STOCK }} errors={errors} />
                {variantCount > 0 && (
                  <details open={advancedOpen} onToggle={(e) => setAdvancedOpen(e.currentTarget.open)} className="group mt-5 rounded-md border border-slate-200">
                    <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-3 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-indigo-600 [&::-webkit-details-marker]:hidden">
                      <ChevronRight className="size-4 text-slate-500 transition-transform group-open:rotate-90" aria-hidden />
                      Configurações avançadas das variações
                      <span className="hidden text-xs font-normal text-slate-500 md:inline">SKU, código de barras, estoque mínimo e custos individuais</span>
                      {advancedErrors > 0 && (
                        <span className="ml-auto rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-700">
                          {advancedErrors} {advancedErrors === 1 ? "erro" : "erros"}
                        </span>
                      )}
                    </summary>
                    <div className="border-t border-slate-200 p-3">
                      <VariantDetails mode={mode} grid={form.grid} onChange={(g) => set("grid", g)} errors={errors} priceCents={canManage ? priceCents : null} />
                    </div>
                  </details>
                )}
              </Card>
            )}

            <Card title="4. Imagens" description="Informe endereços https de imagens já publicadas. A imagem principal aparece nas listagens.">
              <ImagesEditor images={form.images} mainKey={form.mainImageKey} colors={form.grid.colors} error={errors.images} onChange={(images, mainImageKey) => setForm((f) => ({ ...f, images, mainImageKey }))} />
            </Card>

            <Card title="5. Visibilidade e situação">
              <div className="grid gap-4 md:grid-cols-2">
                <Switch label="Produto ativo" description="Inativo: não é vendido no PDV nem exibido no site. Histórico e estoque são preservados." checked={form.active} onChange={(v) => set("active", v)} />
                <Switch label="Visível na loja virtual" description="Desligado com o produto ativo: exclusivo da loja física (continua disponível no PDV)." checked={form.visibleOnSite} onChange={(v) => set("visibleOnSite", v)} />
              </div>
            </Card>
          </div>

          <aside className="xl:sticky xl:top-4" aria-label="Resumo">
            {isKit ? (
              <section className="rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-sm">
                <h2 className="text-sm font-semibold text-slate-900">Resumo do cadastro</h2>
                <dl className="mt-3 space-y-2">
                  <div className="flex justify-between">
                    <dt className="text-xs text-slate-500">Componentes</dt>
                    <dd className="font-semibold tabular-nums">{form.components.length}</dd>
                  </div>
                  <div className="flex justify-between">
                    <dt className="text-xs text-slate-500">Preço efetivo</dt>
                    <dd className="font-semibold tabular-nums">{priceCents === null ? "—" : formatBRL(promoApplied ? promo : sale)}</dd>
                  </div>
                </dl>
              </section>
            ) : (
              <ProductSummary mode={mode} grid={form.grid} priceCents={priceCents} showFinancials={canManage} />
            )}
          </aside>
        </div>

        <div className="sticky bottom-0 z-10 -mx-4 mt-6 flex items-center justify-end gap-2 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur lg:-mx-6 lg:px-6">
          {dirty && <span className="mr-auto text-xs text-slate-500">Alterações não salvas</span>}
          <Button variant="secondary" onClick={() => guard.navigate(backHref)} disabled={saving}>
            Cancelar
          </Button>
          <Button type="submit" loading={saving}>
            {mode === "create" ? "Cadastrar produto" : "Salvar alterações"}
          </Button>
        </div>
      </form>

      {/* Dialogs live outside the product <form>: the category modal has a form of its own. */}
      {categoryModal && (
        <CategoryForm
          category={null}
          onClose={() => setCategoryModal(false)}
          onSaved={(c) => {
            setCategoryModal(false);
            setLoaded((l) => (l ? { ...l, categories: [...l.categories.filter((x) => x.id !== c.id), c].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")) } : l));
            setForm((f) => ({ ...f, categoryIds: f.categoryIds.includes(c.id) ? f.categoryIds : [...f.categoryIds, c.id] }));
          }}
        />
      )}
      <ConfirmDialog
        open={confirmMargin !== null}
        title="Salvar com margem zero ou negativa?"
        description={
          confirmMargin
            ? [
                confirmMargin.loss ? `${confirmMargin.loss} ${confirmMargin.loss === 1 ? "variação tem" : "variações têm"} custo maior que o preço efetivo (prejuízo).` : "",
                confirmMargin.breakEven ? `${confirmMargin.breakEven} ${confirmMargin.breakEven === 1 ? "variação tem" : "variações têm"} custo igual ao preço efetivo (sem lucro).` : "",
              ]
                .filter(Boolean)
                .join(" ")
            : ""
        }
        confirmLabel="Salvar mesmo assim"
        loading={saving}
        onClose={() => setConfirmMargin(null)}
        onConfirm={() => void save()}
      />
      <ConfirmDialog
        open={confirmApplyCost}
        tone="primary"
        title="Substituir custos individuais?"
        description={`${individualCosts} ${individualCosts === 1 ? "variação tem" : "variações têm"} custo diferente do padrão. Todas passarão a custar ${formatBRL(defaultCostValue)}.`}
        confirmLabel="Aplicar a todas"
        onClose={() => setConfirmApplyCost(false)}
        onConfirm={() => {
          setForm((f) => ({ ...f, grid: applyDefaultCost(f.grid, f.defaultCost, f.defaultCost, true) }));
          setConfirmApplyCost(false);
        }}
      />
      <ConfirmDialog
        open={guard.pendingHref !== null}
        title="Descartar alterações?"
        description="Existem alterações não salvas neste formulário. Se sair agora, elas serão perdidas."
        confirmLabel="Descartar e sair"
        onClose={guard.cancelLeave}
        onConfirm={guard.confirmLeave}
      />
    </>
  );
}
