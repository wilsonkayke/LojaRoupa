import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Tx } from '../../prisma/db-types.js';
import { exec, intCsv, opt } from '../shared/catalog-db.js';
import { centsToMoney, moneyToCents } from './average-cost.js';
import { ReservationService, type OrderReservationResult } from './reservation.service.js';

export interface DraftItem {
  productId: number;
  quantity: number;
  /** SIMPLE product: the chosen variant. */
  variantId?: number;
  /** KIT: one chosen variant per kit component (color/size independent per component). */
  components?: { kitComponentId: number; variantId: number }[];
}

export interface DraftOrder {
  channel: 'SITE' | 'WHATSAPP' | 'PDV';
  /** Idempotency key of the finalization request (same key + same items = same order). */
  idempotencyKey: string;
  customerName?: string | null;
  customerPhone?: string | null;
  sellerId?: number | null;
  items: DraftItem[];
}

export const MAX_ORDER_ITEMS = 100;
export const MAX_ITEM_QUANTITY = 1_000;

const KEY = /^[A-Za-z0-9_-]{16,100}$/;

/** Normalized item list used to compare a repeated request with the stored order. */
type Signature = [productId: number, quantity: number, variantId: number | null, components: [number, number][]][];

/**
 * INTERNAL building block of the future checkout / orders module (no HTTP
 * endpoint): creates a PENDING order with its items, OrderItemVariant lines
 * and stock reservations in the caller's transaction. Prices, costs and
 * product data come from the database, never from the client; the
 * composition is re-validated by ReservationService.reserveOrder. If any
 * SKU is unavailable the caller's transaction fails as a whole.
 * Carts never reserve: this runs only at order finalization.
 */
@Injectable()
export class OrderDraftService {
  constructor(@Inject(ReservationService) private readonly reservations: ReservationService) {}

  async createPendingOrder(tx: Tx, input: DraftOrder, ctx: { userId: number | null } = { userId: null }): Promise<OrderReservationResult> {
    if (!KEY.test(input.idempotencyKey ?? '')) {
      throw new BadRequestException({ code: 'INVALID_IDEMPOTENCY_KEY', message: 'Chave de idempotência inválida.' });
    }
    if (!Array.isArray(input.items) || !input.items.length || input.items.length > MAX_ORDER_ITEMS) {
      throw new BadRequestException({ code: 'ITEMS_REQUIRED', message: `Informe de 1 a ${MAX_ORDER_ITEMS} itens.` });
    }
    for (const it of input.items) {
      if (!Number.isSafeInteger(it.quantity) || it.quantity < 1 || it.quantity > MAX_ITEM_QUANTITY) {
        throw new BadRequestException({ code: 'INVALID_STOCK_QUANTITY', message: `A quantidade de cada item deve ser um número inteiro entre 1 e ${MAX_ITEM_QUANTITY}.` });
      }
    }
    const signature = this.requestSignature(input.items);

    const productIds = [...new Set(input.items.map((i) => i.productId))];
    const products = new Map(
      (
        await tx.query(
          tx.raw.sql`SELECT id, type::text AS type, name, "salePrice"::text AS "salePrice", "promotionalPrice"::text AS "promotionalPrice"
            FROM "Product" WHERE id = ANY(string_to_array(${intCsv(productIds)}, ',')::int[])`
            .returnsRow({ id: 'pg/int4@1', type: 'pg/text@1', name: 'pg/text@1', salePrice: 'pg/text@1', promotionalPrice: 'pg/text@1' })
            .build(),
        ).toArray()
      ).map((p) => [p.id, p]),
    );
    const missing = productIds.filter((id) => !products.has(id));
    if (missing.length) throw new NotFoundException({ code: 'PRODUCT_NOT_FOUND', message: `Produto não encontrado (id ${missing.join(', ')}).` });

    const kitIds = productIds.filter((id) => products.get(id)!.type === 'KIT');
    const components = kitIds.length
      ? await tx.query(
          tx.raw.sql`SELECT k.id, k."kitProductId", k.quantity, cp."salePrice"::text AS "salePrice" FROM "KitComponent" k JOIN "Product" cp ON cp.id = k."componentProductId"
            WHERE k."kitProductId" = ANY(string_to_array(${intCsv(kitIds)}, ',')::int[]) AND k."removedAt" IS NULL`
            .returnsRow({ id: 'pg/int4@1', kitProductId: 'pg/int4@1', quantity: 'pg/int4@1', salePrice: 'pg/text@1' })
            .build(),
        ).toArray()
      : [];
    const componentById = new Map(components.map((c) => [c.id, c]));

    const variantIds = [...new Set(input.items.flatMap((i) => [...(i.variantId ? [i.variantId] : []), ...(i.components ?? []).map((c) => c.variantId)]))];
    // FOR KEY SHARE, ascending id, before any line is written: the lines take this same lock (FK) one by one in
    // the customer's order, which could deadlock with an edit of the product locking the same variants. It also
    // keeps the SKU copied to the order equal to the variant's until the commit.
    const variants = new Map(
      variantIds.length
        ? (
            await tx.query(
              tx.raw.sql`SELECT v.id, v.sku, v.color, v.size, v."costPrice"::text AS "costPrice", p.name AS "productName"
                FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId" WHERE v.id = ANY(string_to_array(${intCsv(variantIds)}, ',')::int[])
                ORDER BY v.id FOR KEY SHARE OF v`
                .returnsRow({ id: 'pg/int4@1', sku: 'pg/text@1', color: 'pg/text@1', size: 'pg/text@1', costPrice: 'pg/text@1', productName: 'pg/text@1' })
                .build(),
            ).toArray()
          ).map((v) => [v.id, v])
        : [],
    );
    const unknown = variantIds.filter((id) => !variants.has(id));
    if (unknown.length) throw new NotFoundException({ code: 'VARIANT_NOT_FOUND', message: `Variação não encontrada (id ${unknown.join(', ')}).` });

    // Prices from the catalog (promotional price when set), integer cents.
    const lines = input.items.map((it) => {
      const p = products.get(it.productId)!;
      const unit = moneyToCents(p.promotionalPrice ?? p.salePrice);
      const total = unit * BigInt(it.quantity);
      if (p.type === 'SIMPLE') {
        if (!it.variantId || it.components?.length) {
          throw new BadRequestException({ code: 'ORDER_COMPOSITION_INVALID', message: `Selecione a cor e o tamanho de "${p.name}".` });
        }
        return { it, p, unit, total, parts: [{ variantId: it.variantId, quantity: it.quantity, kitComponentId: null as number | null, allocated: total }] };
      }
      const chosen = it.components ?? [];
      if (it.variantId) throw new BadRequestException({ code: 'ORDER_COMPOSITION_INVALID', message: `Selecione as variações dos componentes de "${p.name}".` });
      const comps = chosen.map((c) => {
        const k = componentById.get(c.kitComponentId);
        if (!k || k.kitProductId !== p.id) {
          throw new BadRequestException({ code: 'ORDER_COMPOSITION_INVALID', message: `Componente inválido no conjunto "${p.name}".` });
        }
        return { c, k, weight: moneyToCents(k.salePrice) * BigInt(k.quantity) };
      });
      // The kit price is allocated to its components proportionally to their sale prices (remainder on the last one).
      const weightSum = comps.reduce((s, x) => s + x.weight, BigInt(0));
      let rest = total;
      const parts = comps.map((x, idx) => {
        const share = idx === comps.length - 1 ? rest : weightSum > BigInt(0) ? (total * x.weight) / weightSum : BigInt(0);
        rest -= share;
        return { variantId: x.c.variantId, quantity: it.quantity * x.k.quantity, kitComponentId: x.k.id as number | null, allocated: share };
      });
      return { it, p, unit, total, parts };
    });
    const subtotal = centsToMoney(lines.reduce((s, l) => s + l.total, BigInt(0)));

    const [created] = await tx.query(
      tx.raw.sql`INSERT INTO "Order"(channel, "idempotencyKey", "customerName", "customerPhone", "sellerId", subtotal, total, "updatedAt")
          VALUES (${input.channel}, ${input.idempotencyKey}, ${opt(input.customerName?.trim() || null, 'pg/text@1')}::text,
            ${opt(input.customerPhone?.trim() || null, 'pg/text@1')}::text, ${opt(input.sellerId ?? null, 'pg/int4@1')}::int, ${subtotal}::numeric, ${subtotal}::numeric, now())
        ON CONFLICT ("idempotencyKey") DO NOTHING RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    if (!created) return this.replay(tx, input, signature);
    const orderId = created.id;

    for (const l of lines) {
      const [item] = await tx.query(
        tx.raw.sql`INSERT INTO "OrderItem"(type, quantity, "unitPrice", "totalPrice", "productName", "orderId", "productId")
            VALUES (${l.p.type}, ${l.it.quantity}, ${centsToMoney(l.unit)}::numeric, ${centsToMoney(l.total)}::numeric, ${l.p.name}, ${orderId}, ${l.p.id}) RETURNING id`
          .returnsRow({ id: 'pg/int4@1' })
          .build(),
      );
      for (const part of l.parts) {
        const v = variants.get(part.variantId)!;
        await exec(
          tx,
          tx.raw.sql`INSERT INTO "OrderItemVariant"(quantity, sku, "productName", color, size, "unitCost", "allocatedTotal", "orderItemId", "variantId", "kitComponentId")
            VALUES (${part.quantity}, ${v.sku}, ${v.productName}, ${v.color}, ${v.size}, ${v.costPrice}::numeric, ${centsToMoney(part.allocated)}::numeric,
              ${item!.id}, ${v.id}, ${opt(part.kitComponentId, 'pg/int4@1')}::int)`,
        );
      }
    }
    return this.reservations.reserveOrder(tx, orderId, ctx);
  }

  private requestSignature(items: DraftItem[]): Signature {
    return items.map((i) => [
      i.productId,
      i.quantity,
      i.components?.length ? null : (i.variantId ?? null),
      (i.components ?? []).map((c): [number, number] => [c.kitComponentId, c.variantId]).sort((a, b) => a[0] - b[0]),
    ]);
  }

  /** Same idempotency key: same request → the stored order; different request → conflict. */
  private async replay(tx: Tx, input: DraftOrder, signature: Signature): Promise<OrderReservationResult> {
    const [row] = await tx.query(
      tx.raw.sql`SELECT o.id, o.channel::text AS channel, coalesce((SELECT json_agg(json_build_array(i."productId", i.quantity,
              CASE WHEN i.type = 'SIMPLE' THEN (SELECT min(iv."variantId") FROM "OrderItemVariant" iv WHERE iv."orderItemId" = i.id) END,
              CASE WHEN i.type = 'KIT' THEN (SELECT coalesce(json_agg(json_build_array(iv."kitComponentId", iv."variantId") ORDER BY iv."kitComponentId"), '[]'::json)
                FROM "OrderItemVariant" iv WHERE iv."orderItemId" = i.id) ELSE '[]'::json END) ORDER BY i.id)
            FROM "OrderItem" i WHERE i."orderId" = o.id), '[]'::json)::text AS items
        FROM "Order" o WHERE o."idempotencyKey" = ${input.idempotencyKey}`
        .returnsRow({ id: 'pg/int4@1', channel: 'pg/text@1', items: 'pg/text@1' })
        .build(),
    );
    if (!row || row.channel !== input.channel || JSON.stringify(JSON.parse(row.items)) !== JSON.stringify(signature)) {
      throw new ConflictException({ code: 'IDEMPOTENCY_KEY_CONFLICT', message: 'Esta chave de idempotência já foi usada em outro pedido.' });
    }
    return this.reservations.current(tx, row.id);
  }
}
