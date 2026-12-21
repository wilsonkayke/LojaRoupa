"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, ImagePlus, Trash2 } from "lucide-react";
import { Button } from "../ui/Button";
import { Thumb } from "./shared";

export interface ImageDraft {
  key: string;
  id?: number;
  url: string;
  altText: string;
  color: string;
}

export const IMAGE_RULES = { max: 12, extensions: ["jpg", "jpeg", "png", "webp", "avif"] } as const;

/** Mirrors the API policy: https, no credentials, allowed image extension. */
export function imageUrlError(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "Informe um endereço completo, começando com https://.";
  }
  if (url.protocol !== "https:") return "Use um endereço seguro (https://).";
  if (url.username || url.password) return "O endereço não pode conter usuário ou senha.";
  const ext = url.pathname.split(".").pop()?.toLowerCase() ?? "";
  if (!(IMAGE_RULES.extensions as readonly string[]).includes(ext)) return `Formato não aceito. Use ${IMAGE_RULES.extensions.join(", ")}.`;
  return null;
}

let seq = 0;
export const imageKey = () => `img-${Date.now().toString(36)}-${++seq}`;

/**
 * Images are referenced by URL (no storage service is configured yet). Order
 * = position; one main image; optional color association.
 */
export function ImagesEditor({
  images,
  mainKey,
  colors,
  onChange,
  error,
}: {
  images: ImageDraft[];
  mainKey: string | null;
  colors: string[];
  onChange: (images: ImageDraft[], mainKey: string | null) => void;
  error?: string;
}) {
  const [url, setUrl] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);

  function add() {
    const value = url.trim();
    const err = images.length >= IMAGE_RULES.max ? `Máximo de ${IMAGE_RULES.max} imagens por produto.` : imageUrlError(value);
    if (err) {
      setUrlError(err);
      return;
    }
    const draft: ImageDraft = { key: imageKey(), url: value, altText: "", color: "" };
    onChange([...images, draft], mainKey ?? draft.key);
    setUrl("");
    setUrlError(null);
  }

  const update = (key: string, p: Partial<ImageDraft>) => onChange(images.map((i) => (i.key === key ? { ...i, ...p } : i)), mainKey);
  const move = (index: number, delta: number) => {
    const next = [...images];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item!);
    onChange(next, mainKey);
  };
  const remove = (key: string) => {
    const next = images.filter((i) => i.key !== key);
    onChange(next, mainKey === key ? (next[0]?.key ?? null) : mainKey);
  };

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor="image-url" className="mb-1.5 block text-sm font-medium text-slate-700">
          Endereço da imagem
        </label>
        <div className="flex gap-2">
          <input
            id="image-url"
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
            placeholder="https://…/foto.webp"
            aria-invalid={urlError ? true : undefined}
            aria-describedby="image-url-help"
            className={`h-10 min-w-0 flex-1 rounded-md border bg-white px-3 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20 ${urlError ? "border-red-500" : "border-slate-300"}`}
          />
          <Button variant="secondary" onClick={add} disabled={!url.trim()}>
            <ImagePlus className="size-4" aria-hidden />
            Adicionar
          </Button>
        </div>
        <p id="image-url-help" className={`mt-1.5 text-xs ${urlError ? "text-red-600" : "text-slate-500"}`}>
          {urlError ?? `Até ${IMAGE_RULES.max} imagens, https, formatos ${IMAGE_RULES.extensions.join(", ")}. O envio de arquivos será disponibilizado futuramente.`}
        </p>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}

      {images.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-md border border-slate-200">
          {images.map((img, index) => (
            <li key={img.key} className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
              <Thumb url={imageUrlError(img.url) ? null : img.url} alt={img.altText || `Imagem ${index + 1}`} size="lg" />
              <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
                <p className="truncate text-xs text-slate-500 sm:col-span-2" title={img.url}>
                  {img.url}
                </p>
                <div>
                  <label htmlFor={`${img.key}-alt`} className="mb-1 block text-xs font-medium text-slate-600">
                    Texto alternativo
                  </label>
                  <input
                    id={`${img.key}-alt`}
                    value={img.altText}
                    onChange={(e) => update(img.key, { altText: e.target.value })}
                    maxLength={160}
                    placeholder="Descrição da imagem"
                    className="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                  />
                </div>
                <div>
                  <label htmlFor={`${img.key}-color`} className="mb-1 block text-xs font-medium text-slate-600">
                    Cor
                  </label>
                  <select
                    id={`${img.key}-color`}
                    value={img.color}
                    onChange={(e) => update(img.key, { color: e.target.value })}
                    className="h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600/20"
                  >
                    <option value="">Imagem geral (todas as cores)</option>
                    {colors.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                    {img.color && !colors.includes(img.color) && <option value={img.color}>{img.color} (cor removida)</option>}
                  </select>
                </div>
              </div>
              <div className="flex items-center gap-1 sm:flex-col sm:items-end">
                <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-700">
                  <input type="radio" name="main-image" checked={mainKey === img.key} onChange={() => onChange(images, img.key)} className="size-4 text-indigo-600 focus:ring-indigo-600" />
                  Principal
                </label>
                <div className="flex gap-1">
                  <button type="button" onClick={() => move(index, -1)} disabled={index === 0} className="rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label={`Mover imagem ${index + 1} para cima`}>
                    <ArrowUp className="size-4" aria-hidden />
                  </button>
                  <button type="button" onClick={() => move(index, 1)} disabled={index === images.length - 1} className="rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30" aria-label={`Mover imagem ${index + 1} para baixo`}>
                    <ArrowDown className="size-4" aria-hidden />
                  </button>
                  <button type="button" onClick={() => remove(img.key)} className="rounded p-1.5 text-red-600 hover:bg-red-50" aria-label={`Remover imagem ${index + 1}`}>
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
