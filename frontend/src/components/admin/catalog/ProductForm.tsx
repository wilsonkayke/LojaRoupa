"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { catalogApi, type Category, type Product, type ProductInput, type ProductType, type VariantChange, type VariantInput } from "../../../lib/catalog";
import { errorMessage } from "../../../lib/errors";
import { compareMoney, moneyToInput, parseMoneyInput } from "../../../lib/money";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Checkbox, Switch, TextArea } from "../ui/Fields";
import { Card, PageHeader } from "../ui/Misc";
import { Alert, ErrorState, Spinner } from "../ui/States";
import { TextField } from "../ui/TextField";
import { useUnsavedChanges } from "../useUnsavedChanges";
import { cellKey, DEFAULT_MINIMUM_STOCK, emptyGrid, isInt, presentCells, type GridState } from "./grid";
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
      type: "SIMPLE", name: "", description: "", style: "", sleeveType: "", fabric: "", salePrice: "", promotionalPrice: "",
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
  const images = product.images.map((i) => ({ key: `existing-${i.id}`, id: i.id, url: i.url, altText: i.altText ?? "", color: i.color ?? "" }));
  return {
    type: product.type, name: product.name, description: product.description ?? "", style: product.style ?? "", sleeveType: product.sleeveType ?? "",
    fabric: product.fabric ?? "", salePrice: moneyToInput(product.salePrice), promotionalPrice: moneyToInput(product.promotionalPrice),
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

export function ProductForm({ productId }: { productId?: number }) {
  const mode = productId ? "edit" : "create";
  const router = useRouter();
  const params = useSearchParams();
  const [loaded, setLoaded] = useState<{ product?: Product; categories: Category[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(() => initialState());
  const [baseline, setBaseline] = useState(() => JSON.stringify(initialState()));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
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

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy.current) return;
    const found = validate(form, mode);
    setErrors(found);
    if (Object.keys(found).length) {
      setSubmitError("Revise os campos destacados antes de salvar.");
      topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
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

  const colors = form.grid.colors;
  const backHref = productId ? `/admin/produtos/${productId}` : "/admin/produtos";
  const kitHasVariants = form.type === "KIT";

  return (
    <form onSubmit={submit} noValidate aria-busy={saving}>
      <div ref={topRef} className="scroll-mt-20" />
      <PageHeader
        title={mode === "create" ? "Novo produto" : `Editar: ${loaded.product!.name}`}
        description={mode === "create" ? "Preencha as seções abaixo. Campos com * são obrigatórios." : "Saldos de estoque são somente leitura nesta tela."}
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

      <div className="space-y-5">
        <Card title="1. Informações gerais">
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
          <div className="grid gap-4 md:grid-cols-2">
            <TextField label="Nome *" value={form.name} onChange={(e) => set("name", e.target.value)} maxLength={120} error={errors.name} className="md:col-span-2" />
            <TextArea label="Descrição" value={form.description} onChange={(e) => set("description", e.target.value)} maxLength={2000} className="md:col-span-2" />
            <TextField label="Estilo" value={form.style} onChange={(e) => set("style", e.target.value)} maxLength={60} placeholder="Ex.: Casual" />
            <TextField label="Tipo de manga" value={form.sleeveType} onChange={(e) => set("sleeveType", e.target.value)} maxLength={60} placeholder="Ex.: Curta" />
            <TextField label="Tecido" value={form.fabric} onChange={(e) => set("fabric", e.target.value)} maxLength={60} placeholder="Ex.: Algodão" />
          </div>
        </Card>

        <Card title="2. Categorias" description="Um produto pode pertencer a várias categorias.">
          {categories.length === 0 ? (
            <p className="text-sm text-slate-500">Nenhuma categoria ativa. Cadastre categorias no menu Categorias.</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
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
        </Card>

        <Card title="3. Preços" description="Valores em reais. O preço de custo é informado por variação.">
          <div className="grid gap-4 sm:grid-cols-2 lg:max-w-xl">
            <TextField label="Preço de venda (R$) *" inputMode="decimal" value={form.salePrice} onChange={(e) => set("salePrice", e.target.value)} placeholder="0,00" error={errors.salePrice} />
            <TextField label="Preço promocional (R$)" inputMode="decimal" value={form.promotionalPrice} onChange={(e) => set("promotionalPrice", e.target.value)} placeholder="Opcional" error={errors.promotionalPrice} />
          </div>
        </Card>

        <Card title="4. Imagens" description="A primeira imagem marcada como principal aparece nas listagens.">
          <ImagesEditor images={form.images} mainKey={form.mainImageKey} colors={colors} error={errors.images} onChange={(images, mainImageKey) => setForm((f) => ({ ...f, images, mainImageKey }))} />
        </Card>

        {kitHasVariants ? (
          <Card title="5. Componentes do conjunto">
            <KitComponentsEditor kitId={productId} components={form.components} onChange={(c) => set("components", c)} error={errors.components} />
          </Card>
        ) : (
          <>
            <Card
              title={mode === "create" ? "5. Cores, tamanhos e 6. estoque inicial" : "5. Cores e tamanhos"}
              description={mode === "create" ? "Cada célula da grade é uma variação; o número é o estoque inicial (0 = sem estoque). Células tracejadas não existem." : "Novas combinações começam com saldo zero."}
            >
              <VariantGrid mode={mode} grid={form.grid} onChange={(g) => set("grid", g)} defaults={{ costPrice: "", minimumStock: DEFAULT_MINIMUM_STOCK }} errors={errors} />
            </Card>
            {presentCells(form.grid).length > 0 && (
              <Card title="Detalhes das variações" description="SKU em branco é gerado automaticamente. O código de barras é opcional e único.">
                <VariantDetails mode={mode} grid={form.grid} onChange={(g) => set("grid", g)} errors={errors} />
              </Card>
            )}
          </>
        )}

        <Card title={kitHasVariants ? "6. Visibilidade e situação" : "7. Visibilidade e situação"}>
          <div className="space-y-4">
            <Switch label="Produto ativo" description="Inativo: não é vendido no PDV nem exibido no site. Histórico e estoque são preservados." checked={form.active} onChange={(v) => set("active", v)} />
            <Switch label="Visível na loja virtual" description="Desligado com o produto ativo: exclusivo da loja física (continua disponível no PDV)." checked={form.visibleOnSite} onChange={(v) => set("visibleOnSite", v)} />
          </div>
        </Card>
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

      <ConfirmDialog
        open={guard.pendingHref !== null}
        title="Descartar alterações?"
        description="Existem alterações não salvas neste formulário. Se sair agora, elas serão perdidas."
        confirmLabel="Descartar e sair"
        onClose={guard.cancelLeave}
        onConfirm={guard.confirmLeave}
      />
    </form>
  );
}
