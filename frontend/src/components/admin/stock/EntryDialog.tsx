"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { errorMessage } from "../../../lib/errors";
import { formatBRL, parseMoneyInput } from "../../../lib/money";
import { lineTotal, newOperationKey, previewAverageCost } from "../../../lib/stock-math";
import { stockApi, type StockOperationResult, type StockVariant } from "../../../lib/stock";
import { fromCents, toCents } from "../../../lib/pricing";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { TextArea } from "../ui/Fields";
import { Alert, Spinner } from "../ui/States";
import { TextField } from "../ui/TextField";
import { VariantSearch } from "./shared";

interface ProductBlock {
  productId: number;
  productName: string;
  variants: StockVariant[];
}

const input =
  "h-8 w-full rounded border border-slate-300 bg-white px-1.5 text-center text-sm tabular-nums focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20";

async function loadProduct(productId: number): Promise<ProductBlock> {
  const page = await stockApi.variants({ productId, status: "all", pageSize: 300 });
  return { productId, productName: page.items[0]?.productName ?? "Produto", variants: page.items };
}

/**
 * Entry of goods: one or more products, quantities in a color × size grid,
 * acquisition cost per variant. Everything goes in ONE request (one
 * transaction on the server). The previews are estimates; the server decides.
 */
export function EntryDialog({ initial, onClose, onDone }: { initial?: StockVariant | null; onClose: () => void; onDone: (r: StockOperationResult) => void }) {
  const [blocks, setBlocks] = useState<ProductBlock[]>([]);
  const [qty, setQty] = useState<Record<number, string>>(initial ? { [initial.variantId]: "1" } : {});
  const [cost, setCost] = useState<Record<number, string>>({});
  const [defaultCost, setDefaultCost] = useState("");
  const [note, setNote] = useState("");
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [loading, setLoading] = useState(!!initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const key = useRef(newOperationKey());

  useEffect(() => {
    if (!initial) return;
    let alive = true;
    loadProduct(initial.productId).then(
      (b) => {
        if (!alive) return;
        setBlocks([b]);
        setLoading(false);
      },
      (err: unknown) => {
        if (!alive) return;
        setError(errorMessage(err));
        setLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [initial]);

  async function addVariant(v: StockVariant) {
    setQty((q) => ({ ...q, [v.variantId]: q[v.variantId] || "1" }));
    if (blocks.some((b) => b.productId === v.productId)) return;
    setLoading(true);
    try {
      const b = await loadProduct(v.productId);
      setBlocks((list) => (list.some((x) => x.productId === b.productId) ? list : [...list, b]));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  const all = useMemo(() => blocks.flatMap((b) => b.variants), [blocks]);
  const lines = all
    .filter((v) => (qty[v.variantId] ?? "").trim() !== "")
    .map((v) => {
      const raw = qty[v.variantId]!.trim();
      const quantity = /^\d+$/.test(raw) ? Number(raw) : NaN;
      const unitCost = parseMoneyInput((cost[v.variantId] ?? "").trim() || defaultCost);
      const valid = Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 100000 && unitCost !== null;
      return {
        v,
        quantity,
        unitCost,
        valid,
        newPhysical: (v.physicalStock ?? 0) + (Number.isFinite(quantity) ? quantity : 0),
        newAverage: valid ? previewAverageCost(v.physicalStock ?? 0, v.costPrice ?? "0.00", quantity, unitCost!) : null,
        total: valid ? lineTotal(quantity, unitCost!) : null,
      };
    })
    .filter((l) => l.quantity !== 0);
  const invalid = lines.filter((l) => !l.valid);
  const pieces = lines.reduce((n, l) => n + (l.valid ? l.quantity : 0), 0);
  const totalValue = lines.reduce((s, l) => s + (l.total ? (toCents(l.total) ?? BigInt(0)) : BigInt(0)), BigInt(0));

  async function confirm() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await stockApi.entry({
        idempotencyKey: key.current,
        note: note.trim() || undefined,
        items: lines.map((l) => ({ variantId: l.v.variantId, quantity: l.quantity, unitCost: l.unitCost! })),
      });
      onDone(result);
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
      setStep("edit");
    }
  }

  const footer =
    step === "edit" ? (
      <>
        <Button variant="secondary" onClick={onClose}>
          Cancelar
        </Button>
        <Button onClick={() => setStep("review")} disabled={!lines.length || invalid.length > 0}>
          Revisar entrada
        </Button>
      </>
    ) : (
      <>
        <Button variant="secondary" onClick={() => setStep("edit")} disabled={saving}>
          Voltar
        </Button>
        <Button onClick={confirm} loading={saving}>
          Confirmar entrada
        </Button>
      </>
    );

  return (
    <Dialog open size="lg" title="Nova entrada de mercadoria" description="Reposição de produtos existentes. Conjuntos não recebem entrada: movimente os componentes." onClose={saving ? () => {} : onClose} footer={footer}>
      {error && (
        <div className="mb-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {step === "review" ? (
        <ReviewTable lines={lines} pieces={pieces} totalValue={fromCents(totalValue)} note={note} />
      ) : (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_12rem]">
            <VariantSearch onPick={addVariant} label="Adicionar produto (nome, SKU ou código de barras)" autoFocus={!initial} />
            <TextField label="Custo de aquisição padrão (R$)" inputMode="decimal" value={defaultCost} onChange={(e) => setDefaultCost(e.target.value)} placeholder="0,00" />
          </div>
          {loading && <Spinner />}
          {!blocks.length && !loading && <p className="rounded-md border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500">Pesquise um produto para montar a grade de entrada.</p>}
          {blocks.map((b) => (
            <EntryGrid
              key={b.productId}
              block={b}
              qty={qty}
              onQty={(id, value) => setQty((q) => ({ ...q, [id]: value.replace(/\D/g, "").slice(0, 6) }))}
              onRemove={() => {
                setBlocks((list) => list.filter((x) => x.productId !== b.productId));
                setQty((q) => Object.fromEntries(Object.entries(q).filter(([id]) => !b.variants.some((v) => v.variantId === Number(id)))));
              }}
            />
          ))}
          {lines.length > 0 && (
            <div className="overflow-x-auto rounded-md border border-slate-200">
              <table className="w-full min-w-[860px] text-sm">
                <thead>
                  <tr className="bg-slate-50 text-left text-xs font-medium uppercase tracking-wide text-slate-500">
                    <th className="px-3 py-2">Variação</th>
                    <th className="px-2 py-2 text-right">Atual</th>
                    <th className="px-2 py-2 text-right">Recebida</th>
                    <th className="px-2 py-2 text-right">Novo físico</th>
                    <th className="px-2 py-2 text-right">Custo atual</th>
                    <th className="w-32 px-2 py-2">Custo unitário</th>
                    <th className="px-2 py-2 text-right">Novo custo médio*</th>
                    <th className="px-3 py-2 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lines.map((l) => (
                    <tr key={l.v.variantId}>
                      <td className="px-3 py-1.5">
                        <span className="font-medium text-slate-800">{l.v.productName}</span>
                        <span className="block text-xs text-slate-500">
                          {l.v.color} / {l.v.size} · <span className="font-mono">{l.v.sku}</span>
                        </span>
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{l.v.physicalStock}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums text-emerald-700">{Number.isFinite(l.quantity) ? `+${l.quantity}` : "—"}</td>
                      <td className="px-2 py-1.5 text-right font-medium tabular-nums">{l.newPhysical}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{formatBRL(l.v.costPrice)}</td>
                      <td className="px-2 py-1.5">
                        <input
                          aria-label={`Custo unitário ${l.v.sku}`}
                          inputMode="decimal"
                          value={cost[l.v.variantId] ?? ""}
                          onChange={(e) => setCost((c) => ({ ...c, [l.v.variantId]: e.target.value }))}
                          placeholder={defaultCost || "0,00"}
                          className={`${input} ${l.unitCost === null ? "border-red-500" : ""}`}
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{l.newAverage ? formatBRL(l.newAverage) : "—"}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{l.total ? formatBRL(l.total) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-slate-200 bg-slate-50 text-sm font-semibold">
                    <td className="px-3 py-2">Total</td>
                    <td />
                    <td className="px-2 py-2 text-right tabular-nums">+{pieces}</td>
                    <td colSpan={4} />
                    <td className="px-3 py-2 text-right tabular-nums">{formatBRL(fromCents(totalValue))}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
          {invalid.length > 0 && <p className="text-sm text-red-600">Informe quantidade inteira (1 a 100.000) e custo unitário válido em todas as linhas.</p>}
          <p className="text-xs text-slate-500">
            * Estimativa: custo médio ponderado móvel = (físico atual × custo atual + recebida × custo unitário) ÷ novo físico, arredondado ao centavo. O valor definitivo é calculado pelo servidor.
          </p>
          <TextArea label="Observação (opcional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} placeholder="Ex.: nota fiscal 1234" />
        </div>
      )}
    </Dialog>
  );
}

function EntryGrid({ block, qty, onQty, onRemove }: { block: ProductBlock; qty: Record<number, string>; onQty: (id: number, v: string) => void; onRemove: () => void }) {
  const colors = [...new Set(block.variants.map((v) => v.color))];
  const sizes = [...new Set(block.variants.map((v) => v.size))];
  const byKey = new Map(block.variants.map((v) => [`${v.color}\u0000${v.size}`, v]));
  return (
    <section className="rounded-md border border-slate-200" aria-label={`Grade de entrada: ${block.productName}`}>
      <header className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-2">
        <h3 className="truncate text-sm font-semibold text-slate-800">{block.productName}</h3>
        <button type="button" onClick={onRemove} className="rounded p-1 text-slate-500 hover:bg-red-50 hover:text-red-700" aria-label={`Remover ${block.productName} da entrada`}>
          <Trash2 className="size-4" aria-hidden />
        </button>
      </header>
      <div className="overflow-x-auto">
        <table className="w-full min-w-max text-sm">
          <thead>
            <tr className="bg-slate-50 text-xs text-slate-600">
              <th scope="col" className="px-3 py-1.5 text-left font-medium">Cor \ Tamanho</th>
              {sizes.map((s) => (
                <th key={s} scope="col" className="min-w-20 px-2 py-1.5 font-semibold text-slate-800">{s}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {colors.map((c) => (
              <tr key={c} className="border-t border-slate-100">
                <th scope="row" className="px-3 py-1.5 text-left font-medium text-slate-800">{c}</th>
                {sizes.map((s) => {
                  const v = byKey.get(`${c}\u0000${s}`);
                  if (!v) return <td key={s} className="px-2 py-1.5 text-center text-slate-300" title="Combinação inexistente">—</td>;
                  return (
                    <td key={s} className="px-1.5 py-1">
                      <input
                        aria-label={`Quantidade recebida ${c} / ${s}`}
                        inputMode="numeric"
                        value={qty[v.variantId] ?? ""}
                        onChange={(e) => onQty(v.variantId, e.target.value)}
                        placeholder="0"
                        className={`${input} ${!v.variantActive || !v.productActive ? "bg-slate-50" : ""}`}
                      />
                      <span className="mt-0.5 block text-center text-[11px] text-slate-500">
                        atual {v.physicalStock}
                        {!v.variantActive || !v.productActive ? " · inativa" : ""}
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ReviewTable({
  lines,
  pieces,
  totalValue,
  note,
}: {
  lines: { v: StockVariant; quantity: number; unitCost: string | null; newPhysical: number; newAverage: string | null; total: string | null }[];
  pieces: number;
  totalValue: string;
  note: string;
}) {
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-3 gap-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
        <div>
          <dt className="text-xs text-slate-500">Variações</dt>
          <dd className="font-semibold tabular-nums">{lines.length}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Peças recebidas</dt>
          <dd className="font-semibold tabular-nums">{pieces}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-500">Valor total da entrada</dt>
          <dd className="font-semibold tabular-nums">{formatBRL(totalValue)}</dd>
        </div>
      </dl>
      <ul className="divide-y divide-slate-100 rounded-md border border-slate-200 text-sm">
        {lines.map((l) => (
          <li key={l.v.variantId} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2">
            <span className="min-w-48 flex-1 font-medium text-slate-800">
              {l.v.productName} — {l.v.color} / {l.v.size}
            </span>
            <span className="tabular-nums">
              {l.v.physicalStock} → <strong>{l.newPhysical}</strong> (+{l.quantity})
            </span>
            <span className="tabular-nums text-slate-600">
              custo {formatBRL(l.v.costPrice)} → {formatBRL(l.newAverage)}
            </span>
            <span className="tabular-nums">{formatBRL(l.total)}</span>
          </li>
        ))}
      </ul>
      {note.trim() && <p className="text-sm text-slate-600">Observação: {note.trim()}</p>}
      <p className="text-xs text-slate-500">Ao confirmar, todas as variações são registradas numa única operação: se alguma falhar, nada é gravado.</p>
    </div>
  );
}
