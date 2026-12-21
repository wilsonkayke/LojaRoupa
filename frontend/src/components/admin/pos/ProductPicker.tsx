"use client";

import { useEffect, useMemo, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { errorMessage } from "../../../lib/errors";
import { formatBRL } from "../../../lib/money";
import { posApi, type PosProductDetail, type PosVariant } from "../../../lib/pos";
import { parseQuantity, type CartLineInput } from "../../../lib/pos-cart";
import { Thumb } from "../catalog/shared";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Alert, Spinner } from "../ui/States";

/** Color → size → variant choice. Sizes without stock stay visible but cannot be picked. */
function VariantChooser({ variants, value, onChange, label }: { variants: PosVariant[]; value: number | null; onChange: (id: number) => void; label: string }) {
  const colors = useMemo(() => [...new Set(variants.map((v) => v.color))], [variants]);
  const selected = variants.find((v) => v.id === value) ?? null;
  const [color, setColor] = useState<string | null>(selected?.color ?? (colors.length === 1 ? colors[0]! : null));
  const sizes = variants.filter((v) => v.color === color);

  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium text-slate-800">{label}</legend>
      {!variants.length && <p className="text-sm text-red-700">Nenhuma variação ativa disponível.</p>}
      {colors.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Cor — ${label}`}>
          {colors.map((c) => {
            const stock = variants.filter((v) => v.color === c).reduce((n, v) => n + v.availableStock, 0);
            return (
              <button
                key={c}
                type="button"
                aria-pressed={color === c}
                onClick={() => setColor(c)}
                className={`rounded-md border px-2.5 py-1.5 text-sm transition-colors ${
                  color === c ? "border-indigo-600 bg-indigo-50 font-medium text-indigo-800" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                } ${stock === 0 ? "opacity-60" : ""}`}
              >
                {c}
              </button>
            );
          })}
        </div>
      )}
      {color && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Tamanho — ${label}`}>
          {sizes.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={value === v.id}
              disabled={v.availableStock <= 0}
              onClick={() => onChange(v.id)}
              title={v.availableStock <= 0 ? "Sem estoque disponível" : `${v.availableStock} disponível(is) · ${v.sku}`}
              className={`flex min-w-14 flex-col items-center rounded-md border px-2.5 py-1 text-sm transition-colors disabled:cursor-not-allowed disabled:border-dashed disabled:text-slate-400 ${
                value === v.id ? "border-indigo-600 bg-indigo-600 text-white" : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
              }`}
            >
              <span className="font-semibold">{v.size}</span>
              <span className={`text-[11px] ${value === v.id ? "text-indigo-100" : "text-slate-500"}`}>{v.availableStock > 0 ? `${v.availableStock} un.` : "esgotado"}</span>
            </button>
          ))}
        </div>
      )}
    </fieldset>
  );
}

/**
 * Picks color/size (or, for a kit, one variant per component) and the
 * quantity. Availability shown here is informative: the server validates the
 * whole cart (shared SKUs included) when the line is added.
 */
export function ProductPicker({ productId, onClose, onAdd }: { productId: number | null; onClose: () => void; onAdd: (line: CartLineInput, label: string) => Promise<boolean> }) {
  const [loaded, setLoaded] = useState<{ id: number; data?: PosProductDetail; error?: string } | null>(null);
  const [variantId, setVariantId] = useState<number | null>(null);
  const [picks, setPicks] = useState<Record<number, number>>({});
  const [qtyText, setQtyText] = useState("1");
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (productId === null) return;
    let alive = true;
    posApi.product(productId).then(
      (data) => {
        if (!alive) return;
        setLoaded({ id: productId, data });
        setQtyText("1");
        setPicks({});
        const available = data.variants.filter((v) => v.availableStock > 0);
        setVariantId(data.variants.length === 1 && available.length === 1 ? available[0]!.id : null);
      },
      (err: unknown) => alive && setLoaded({ id: productId, error: errorMessage(err) }),
    );
    return () => {
      alive = false;
    };
  }, [productId]);

  const current = loaded && loaded.id === productId ? loaded : null;
  const p = current?.data;
  const quantity = parseQuantity(qtyText);
  const kitBlocked = p?.type === "KIT" && (!p.components.length || p.components.some((c) => !c.active || !c.variants.length));
  const complete = p ? (p.type === "SIMPLE" ? variantId !== null : !kitBlocked && p.components.every((c) => picks[c.kitComponentId])) : false;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!p || !complete || quantity === null || adding) return;
    setAdding(true);
    let label = p.name;
    let line: CartLineInput;
    if (p.type === "SIMPLE") {
      const v = p.variants.find((x) => x.id === variantId)!;
      label = `${p.name} — ${v.color} / ${v.size}`;
      line = { productId: p.id, variantId: v.id, quantity };
    } else {
      line = { productId: p.id, quantity, components: p.components.map((c) => ({ kitComponentId: c.kitComponentId, variantId: picks[c.kitComponentId]! })) };
    }
    const ok = await onAdd(line, label);
    setAdding(false);
    if (ok) onClose();
  }

  const image = p?.images.find((i) => i.isMain)?.url ?? p?.images[0]?.url ?? null;

  return (
    <Dialog open={productId !== null} onClose={onClose} title={p?.name ?? "Selecionar produto"} description={p ? (p.type === "KIT" ? "Conjunto: escolha cor e tamanho de cada peça." : "Escolha a cor e o tamanho.") : undefined}>
      {!current && <Spinner />}
      {current?.error && <Alert>{current.error}</Alert>}
      {p && (
        <form id="pos-picker" onSubmit={submit} className="space-y-4">
          <div className="flex items-center gap-3">
            <Thumb url={image} alt={p.name} size="md" />
            <div className="text-sm">
              {p.promotionalPrice && p.price !== p.salePrice ? (
                <p>
                  <span className="text-lg font-semibold text-emerald-700">{formatBRL(p.price)}</span>{" "}
                  <span className="text-slate-400 line-through">{formatBRL(p.salePrice)}</span>
                </p>
              ) : (
                <p className="text-lg font-semibold text-slate-900">{formatBRL(p.price)}</p>
              )}
              {p.type === "KIT" && <p className="text-xs text-slate-500">Preço do conjunto completo</p>}
            </div>
          </div>

          {p.type === "SIMPLE" ? (
            <VariantChooser variants={p.variants} value={variantId} onChange={setVariantId} label="Cor e tamanho" />
          ) : (
            <div className="space-y-4">
              {kitBlocked && <Alert tone="warning">Este conjunto possui componente inativo ou sem variações ativas e não pode ser vendido.</Alert>}
              {p.components.map((c) => (
                <VariantChooser
                  key={c.kitComponentId}
                  variants={c.variants}
                  value={picks[c.kitComponentId] ?? null}
                  onChange={(id) => setPicks((prev) => ({ ...prev, [c.kitComponentId]: id }))}
                  label={`${c.name}${c.quantity > 1 ? ` (${c.quantity} peças por conjunto)` : ""}`}
                />
              ))}
            </div>
          )}

          <div>
            <label htmlFor="pos-picker-qty" className="mb-1.5 block text-sm font-medium text-slate-700">
              Quantidade
            </label>
            <div className="flex items-center gap-1.5">
              <Button variant="secondary" className="w-10 px-0" aria-label="Diminuir" onClick={() => setQtyText(String(Math.max(1, (quantity ?? 1) - 1)))}>
                <Minus className="size-4" aria-hidden />
              </Button>
              <input
                id="pos-picker-qty"
                inputMode="numeric"
                value={qtyText}
                onChange={(e) => setQtyText(e.target.value.replace(/[^\d]/g, "").slice(0, 4))}
                className="h-10 w-20 rounded-md border border-slate-300 text-center text-sm tabular-nums focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                aria-invalid={quantity === null || undefined}
              />
              <Button variant="secondary" className="w-10 px-0" aria-label="Aumentar" onClick={() => setQtyText(String(Math.min(1000, (quantity ?? 0) + 1)))}>
                <Plus className="size-4" aria-hidden />
              </Button>
            </div>
            {quantity === null && <p className="mt-1.5 text-xs text-red-600">Informe um número inteiro maior que zero.</p>}
          </div>
        </form>
      )}
      {p && (
        <div className="mt-4 flex justify-end gap-2 border-t border-slate-100 pt-3">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="pos-picker" disabled={!complete || quantity === null} loading={adding}>
            Adicionar ao carrinho <kbd className="ml-1 rounded border border-indigo-400 px-1 text-[10px]">Enter</kbd>
          </Button>
        </div>
      )}
    </Dialog>
  );
}
