import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { AuthenticatedUser, Role } from '../auth/auth.types.js';
import type { Tx } from '../prisma/db-types.js';
import { MAX_LINE_QUANTITY } from './pos.dto.js';
import {
  aggregateNeeds,
  bpToPercent,
  centsToMoney,
  DISCOUNT_LIMIT_PERCENT,
  effectiveUnitCents,
  evaluateDiscount,
  moneyLimitIssues,
  moneyToCents,
  type DiscountErrorCode,
  type DiscountInput,
} from './pos-pricing.js';
import { PosRepository, type PosComponentRow, type PosProductRow, type PosVariantRow } from './pos.repository.js';

/** What the client sends for a line: the choice, never a price. */
export interface CartLineInput {
  productId: number;
  quantity: number;
  variantId?: number;
  components?: { kitComponentId: number; variantId: number }[];
}

export type LineIssueCode =
  | 'PRODUCT_NOT_FOUND'
  | 'PRODUCT_INACTIVE'
  | 'COMPOSITION_INVALID'
  | 'VARIANT_INACTIVE'
  | 'COMPONENT_INACTIVE'
  | 'INSUFFICIENT_STOCK'
  | 'QUANTITY_LIMIT'
  /** The line total (or the cart total) does not fit a money column (see MAX_MONEY_CENTS). */
  | 'AMOUNT_LIMIT';

/** Issues that make the line itself meaningless (as opposed to temporarily unsellable). */
export const STRUCTURAL_ISSUES: ReadonlySet<LineIssueCode> = new Set(['PRODUCT_NOT_FOUND', 'COMPOSITION_INVALID', 'AMOUNT_LIMIT']);

export interface LineIssue {
  code: LineIssueCode;
  message: string;
}

interface VariantView {
  id: number;
  sku: string;
  color: string;
  size: string;
  availableStock: number;
}

export interface QuoteLine {
  /** Stable identity of the choice: identical choices are grouped under one key. */
  key: string;
  productId: number;
  type: 'SIMPLE' | 'KIT' | null;
  name: string;
  imageUrl: string | null;
  quantity: number;
  salePrice: string | null;
  promotionalPrice: string | null;
  /** Price actually charged per unit (promotion included). */
  unitPrice: string | null;
  lineTotal: string;
  onPromotion: boolean;
  /** Largest quantity this line can have, given what the other lines already take from the same SKUs. */
  maxQuantity: number;
  pieces: number;
  variant: VariantView | null;
  components: { kitComponentId: number; productId: number; name: string; quantityPerKit: number; variant: VariantView | null }[];
  issues: LineIssue[];
  /** The line as the client must send it back (grouped). */
  input: CartLineInput;
}

export interface CartQuote {
  lines: QuoteLine[];
  itemCount: number;
  pieceCount: number;
  subtotal: string;
  discount: {
    type: 'PERCENT' | 'AMOUNT';
    value: string;
    reason: string | null;
    amount: string;
    /** Amount the discount would have (shown while it waits for an authorization). */
    requestedAmount: string;
    percent: string;
    /** DISCOUNT_REQUIRES_AUTHORIZATION: smallest role able to authorize it. */
    requiredRole: Role | null;
    error: { code: DiscountErrorCode; message: string } | null;
  } | null;
  discountTotal: string;
  total: string;
  /** Limit of the AUTHENTICATED operator (not of the selected seller). */
  discountLimitPercent: string;
  /** true when every line can be sold as is and the discount is accepted. */
  valid: boolean;
  /**
   * SHA-256 of what the operator sees and confirms: lines (choice, quantity,
   * unit price, line total), subtotal, discount and total. The finalization
   * sends it back; any difference (price, promotion, composition) means the
   * operator must review the sale again.
   */
  fingerprint: string;
}

/** Quote plus the aggregated SKU needs of the sellable lines (kits expanded). */
export interface CartEvaluation {
  quote: CartQuote;
  needs: Map<number, number>;
}

const variantView = (v: PosVariantRow): VariantView => ({ id: v.id, sku: v.sku, color: v.color, size: v.size, availableStock: Math.max(0, v.available) });

/** See CartQuote.fingerprint. Availability is not part of it (a shortage is reported as an issue). */
export function quoteFingerprint(q: Pick<CartQuote, 'lines' | 'subtotal' | 'discount' | 'discountTotal' | 'total'>): string {
  const doc = {
    lines: q.lines.map((l) => [l.key, l.quantity, l.unitPrice, l.lineTotal]),
    subtotal: q.subtotal,
    discount: q.discount && !q.discount.error ? [q.discount.type, q.discount.value, q.discount.reason, q.discount.amount] : null,
    discountTotal: q.discountTotal,
    total: q.total,
  };
  return createHash('sha256').update(JSON.stringify(doc)).digest('hex');
}

/** Grouping key: same product + same variant (or same component choices) = same line. */
export function lineKey(l: CartLineInput): string {
  const comps = [...(l.components ?? [])].sort((a, b) => a.kitComponentId - b.kitComponentId).map((c) => `${c.kitComponentId}:${c.variantId}`);
  return `p${l.productId}|v${l.variantId ?? '-'}|k${comps.join(',')}`;
}

/** Groups identical choices, keeping the first occurrence order. */
export function groupLines(items: readonly CartLineInput[]): CartLineInput[] {
  const out = new Map<string, CartLineInput>();
  for (const it of items) {
    const key = lineKey(it);
    const prev = out.get(key);
    if (prev) prev.quantity += it.quantity;
    else
      out.set(key, {
        productId: it.productId,
        quantity: it.quantity,
        ...(it.variantId !== undefined ? { variantId: it.variantId } : {}),
        ...(it.components ? { components: [...it.components].sort((a, b) => a.kitComponentId - b.kitComponentId).map((c) => ({ ...c })) } : {}),
      });
  }
  return [...out.values()];
}

/**
 * Server-side cart: prices, availability and discount computed from the
 * database on every call. Read only — it never reserves, withdraws or
 * changes any stock balance (carts never reserve; only order finalization
 * does, in a later sprint).
 */
@Injectable()
export class PosCartService {
  constructor(@Inject(PosRepository) private readonly repo: PosRepository) {}

  async quote(tx: Tx, input: { items: readonly CartLineInput[]; discount?: DiscountInput | null }, user: AuthenticatedUser): Promise<CartQuote> {
    return (await this.evaluate(tx, input, user)).quote;
  }

  /**
   * `approverRole`: the limit used for the discount — the operator's own, or
   * the AUTHORIZER's once an authorization was verified by the caller.
   */
  async evaluate(
    tx: Tx,
    input: { items: readonly CartLineInput[]; discount?: DiscountInput | null },
    user: AuthenticatedUser,
    approverRole: Role = user.role,
  ): Promise<CartEvaluation> {
    const grouped = groupLines(input.items);
    const productIds = [...new Set(grouped.map((l) => l.productId))];
    const products = new Map((await this.repo.products(tx, productIds)).map((p) => [p.id, p]));
    const kitIds = [...products.values()].filter((p) => p.type === 'KIT').map((p) => p.id);
    const componentsByKit = new Map<number, PosComponentRow[]>();
    for (const c of await this.repo.components(tx, kitIds)) {
      componentsByKit.set(c.kitProductId, [...(componentsByKit.get(c.kitProductId) ?? []), c]);
    }
    const variantIds = [...new Set(grouped.flatMap((l) => [...(l.variantId ? [l.variantId] : []), ...(l.components ?? []).map((c) => c.variantId)]))];
    const variants = new Map((await this.repo.variants(tx, variantIds)).map((v) => [v.id, v]));

    const built = grouped.map((l) => this.buildLine(l, products.get(l.productId) ?? null, componentsByKit, variants));

    // Aggregated consumption of every SKU across ALL lines (simple products and kit components alike).
    const sellable = built.filter((b) => !b.line.issues.some((i) => STRUCTURAL_ISSUES.has(i.code)));
    const needs = aggregateNeeds(sellable.flatMap((b) => b.parts));
    const short = new Set([...needs].filter(([id, q]) => q > Math.max(0, variants.get(id)?.available ?? 0)).map(([id]) => id));

    for (const b of built) {
      const isSellable = sellable.includes(b);
      if (isSellable && b.parts.some((p) => short.has(p.variantId))) {
        const detail = b.parts
          .filter((p) => short.has(p.variantId))
          .map((p) => {
            const v = variants.get(p.variantId)!;
            return `${v.color} / ${v.size} (${v.sku}): ${Math.max(0, v.available)} disponível(is), ${needs.get(v.id)} no carrinho`;
          })
          .join('; ');
        b.line.issues.push({ code: 'INSUFFICIENT_STOCK', message: `Estoque insuficiente — ${detail}.` });
      }
      // Max quantity of this line given what the OTHER lines take from the same SKUs.
      if (isSellable && b.perUnit.length) {
        b.line.maxQuantity = Math.max(
          0,
          Math.min(
            MAX_LINE_QUANTITY,
            ...b.perUnit.map(({ variantId, perUnit }) => {
              const others = (needs.get(variantId) ?? 0) - perUnit * b.line.quantity;
              return Math.floor((Math.max(0, variants.get(variantId)?.available ?? 0) - others) / perUnit);
            }),
          ),
        );
      }
      if (b.line.quantity > MAX_LINE_QUANTITY) {
        b.line.issues.push({ code: 'QUANTITY_LIMIT', message: `A quantidade máxima por item é ${MAX_LINE_QUANTITY}.` });
      }
    }

    // Money limits (Numeric(12, 2)): an AMOUNT_LIMIT issue blocks hold, authorization and finalization.
    moneyLimitIssues(built.map((b) => b.totalCents)).forEach((message, i) => {
      if (message) built[i]!.line.issues.push({ code: 'AMOUNT_LIMIT', message });
    });

    const lines = built.map((b) => b.line);
    const subtotalCents = built.reduce((s, b) => s + b.totalCents, 0n);
    const discount = input.discount ? evaluateDiscount(subtotalCents, input.discount, approverRole) : null;
    const discountCents = discount?.amountCents ?? 0n;
    const quote: Omit<CartQuote, 'fingerprint'> = {
      lines,
      itemCount: lines.length,
      pieceCount: lines.reduce((n, l) => n + l.pieces, 0),
      subtotal: centsToMoney(subtotalCents),
      discount: discount
        ? {
            type: discount.type,
            value: discount.value,
            reason: discount.reason,
            amount: centsToMoney(discount.amountCents),
            requestedAmount: centsToMoney(discount.requestedCents),
            percent: bpToPercent(discount.percentBp),
            requiredRole: discount.requiredRole,
            error: discount.error,
          }
        : null,
      discountTotal: centsToMoney(discountCents),
      total: centsToMoney(subtotalCents - discountCents),
      discountLimitPercent: `${DISCOUNT_LIMIT_PERCENT[user.role]}.00`,
      valid: lines.length > 0 && lines.every((l) => !l.issues.length) && !discount?.error,
    };
    return { quote: { ...quote, fingerprint: quoteFingerprint(quote) }, needs };
  }

  private buildLine(
    l: CartLineInput,
    p: PosProductRow | null,
    componentsByKit: Map<number, PosComponentRow[]>,
    variants: Map<number, PosVariantRow>,
  ) {
    const issues: LineIssue[] = [];
    const parts: { variantId: number; quantity: number }[] = [];
    const perUnit: { variantId: number; perUnit: number }[] = [];
    const base: QuoteLine = {
      key: lineKey(l),
      productId: l.productId,
      type: p?.type ?? null,
      name: p?.name ?? `Produto #${l.productId}`,
      imageUrl: p?.imageUrl ?? null,
      quantity: l.quantity,
      salePrice: p?.salePrice ?? null,
      promotionalPrice: p?.promotionalPrice ?? null,
      unitPrice: null,
      lineTotal: '0.00',
      onPromotion: false,
      maxQuantity: 0,
      pieces: 0,
      variant: null,
      components: [],
      issues,
      input: l,
    };
    if (!p) {
      issues.push({ code: 'PRODUCT_NOT_FOUND', message: 'Produto não encontrado.' });
      return { line: base, parts, perUnit, totalCents: 0n };
    }
    if (!p.active) issues.push({ code: 'PRODUCT_INACTIVE', message: `O produto "${p.name}" está inativo e não pode ser vendido.` });

    const invalid = (message: string) => issues.push({ code: 'COMPOSITION_INVALID', message });
    if (p.type === 'SIMPLE') {
      const v = l.variantId ? variants.get(l.variantId) : undefined;
      if (l.components?.length) invalid(`"${p.name}" não é um conjunto.`);
      if (!v || v.productId !== p.id) invalid(`Selecione a cor e o tamanho de "${p.name}".`);
      else {
        base.variant = variantView(v);
        if (!v.active) issues.push({ code: 'VARIANT_INACTIVE', message: `A variação ${v.color} / ${v.size} (${v.sku}) está inativa.` });
        parts.push({ variantId: v.id, quantity: l.quantity });
        perUnit.push({ variantId: v.id, perUnit: 1 });
      }
    } else {
      const comps = componentsByKit.get(p.id) ?? [];
      const chosen = l.components ?? [];
      if (l.variantId) invalid(`Selecione as variações dos componentes de "${p.name}".`);
      if (!comps.length) invalid(`O conjunto "${p.name}" não possui componentes.`);
      if (chosen.length !== comps.length || new Set(chosen.map((c) => c.kitComponentId)).size !== chosen.length) {
        invalid(`Selecione uma variação para cada componente do conjunto "${p.name}".`);
      }
      for (const k of comps) {
        const pick = chosen.find((c) => c.kitComponentId === k.id);
        const v = pick ? variants.get(pick.variantId) : undefined;
        const ok = !!v && v.productId === k.componentProductId;
        base.components.push({ kitComponentId: k.id, productId: k.componentProductId, name: k.name, quantityPerKit: k.quantity, variant: ok ? variantView(v) : null });
        if (!k.active) issues.push({ code: 'COMPONENT_INACTIVE', message: `O componente "${k.name}" do conjunto está inativo.` });
        if (!ok) {
          if (pick) invalid(`Variação inválida para "${k.name}" no conjunto "${p.name}".`);
          continue;
        }
        if (!v.active) issues.push({ code: 'VARIANT_INACTIVE', message: `A variação ${v.color} / ${v.size} (${v.sku}) de "${k.name}" está inativa.` });
        parts.push({ variantId: v.id, quantity: l.quantity * k.quantity });
        perUnit.push({ variantId: v.id, perUnit: k.quantity });
      }
      if (chosen.some((c) => !comps.some((k) => k.id === c.kitComponentId))) invalid(`Componente inválido no conjunto "${p.name}".`);
    }

    // The same SKU may appear in two components of one kit: sum per unit.
    const merged = new Map<number, number>();
    for (const u of perUnit) merged.set(u.variantId, (merged.get(u.variantId) ?? 0) + u.perUnit);
    const unit = effectiveUnitCents(p.salePrice, p.promotionalPrice);
    const totalCents = unit * BigInt(l.quantity);
    base.unitPrice = centsToMoney(unit);
    base.lineTotal = centsToMoney(totalCents);
    base.onPromotion = unit < moneyToCents(p.salePrice);
    base.pieces = parts.reduce((n, x) => n + x.quantity, 0) || l.quantity;
    return { line: base, parts, perUnit: [...merged].map(([variantId, n]) => ({ variantId, perUnit: n })), totalCents };
  }
}
