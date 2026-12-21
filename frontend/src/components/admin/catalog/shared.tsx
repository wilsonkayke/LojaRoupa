"use client";

import { ImageOff } from "lucide-react";
import { useState } from "react";
import type { StockStatus } from "../../../lib/catalog";
import { formatBRL } from "../../../lib/money";
import { Badge } from "../ui/Misc";

export function StockBadge({ status, available }: { status: StockStatus; available: number }) {
  if (status === "out_of_stock") return <Badge tone="red">Esgotado</Badge>;
  if (status === "low_stock") return <Badge tone="amber">Estoque baixo · {available}</Badge>;
  return <Badge tone="green">{available} disponíveis</Badge>;
}

export function StatusBadge({ active }: { active: boolean }) {
  return active ? <Badge tone="green">Ativo</Badge> : <Badge tone="slate">Inativo</Badge>;
}

/** "Site" or "Loja física" (active but hidden = sold only in the physical store / PDV). */
export function VisibilityBadge({ active, visibleOnSite }: { active: boolean; visibleOnSite: boolean }) {
  if (!active) return <Badge tone="slate">Indisponível</Badge>;
  return visibleOnSite ? <Badge tone="indigo">Site e loja</Badge> : <Badge tone="neutral">Só loja física</Badge>;
}

export function Price({ salePrice, promotionalPrice }: { salePrice: string; promotionalPrice: string | null }) {
  if (!promotionalPrice) return <span className="font-medium text-slate-900">{formatBRL(salePrice)}</span>;
  return (
    <span className="flex flex-col leading-tight">
      <span className="font-medium text-emerald-700">{formatBRL(promotionalPrice)}</span>
      <span className="text-xs text-slate-400 line-through">{formatBRL(salePrice)}</span>
    </span>
  );
}

/** Image preview for admin-provided URLs (arbitrary hosts, so next/image is not used). */
export function Thumb({ url, alt, size = "md" }: { url: string | null; alt: string; size?: "sm" | "md" | "lg" }) {
  const [failed, setFailed] = useState(false);
  const dim = size === "sm" ? "size-10" : size === "md" ? "size-14" : "size-24";
  if (!url || failed) {
    return (
      <span className={`flex ${dim} shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-slate-400`} title={url ? "Não foi possível carregar a imagem" : "Sem imagem"}>
        <ImageOff className="size-4" aria-hidden />
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- admin preview of arbitrary external URLs
    <img src={url} alt={alt} onError={() => setFailed(true)} className={`${dim} shrink-0 rounded-md border border-slate-200 bg-white object-cover`} loading="lazy" referrerPolicy="no-referrer" />
  );
}

export const PRODUCT_TYPE_LABEL = { SIMPLE: "Produto simples", KIT: "Conjunto" } as const;
