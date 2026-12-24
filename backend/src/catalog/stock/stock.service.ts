import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Tx } from '../../prisma/db-types.js';
import { rethrowCatalogDbError } from '../shared/db-errors.js';
import { intCsv, opt } from '../shared/catalog-db.js';
import { movingAverageCost } from './average-cost.js';

export type StockMovementType = 'INITIAL' | 'PURCHASE' | 'MANUAL_OUT' | 'SALE' | 'RETURN' | 'ADJUSTMENT' | 'LOSS' | 'RESERVE' | 'RELEASE';
export type StockOutReason = 'DAMAGE' | 'LOSS' | 'THEFT' | 'INTERNAL_USE' | 'GIFT' | 'OTHER';
export type StockEntryType = 'INITIAL' | 'PURCHASE';

/** Locked balance snapshot of a variant (kept in sync by every write of this service). */
export interface VariantStock {
  id: number;
  productId: number;
  productName: string;
  productType: 'SIMPLE' | 'KIT';
  sku: string;
  color: string;
  size: string;
  physicalStock: number;
  reservedStock: number;
  /** Current moving average cost (ProductVariant.costPrice). */
  costPrice: string;
  /**
   * Id of the last movement that changed the PHYSICAL stock (0 = none):
   * optimistic token for inventory counts. RESERVE/RELEASE do not change
   * physical pieces, so they never make a count stale (the count is still
   * checked against the reserved balance under the row lock).
   */
  lastMovementId: number;
}

/**
 * Who/why of a movement. userId always comes from the authenticated session;
 * null only for system actions (site reservations, automatic expiration).
 */
export interface MovementContext {
  userId: number | null;
  reason: string;
  note?: string | null;
  operationId?: number | null;
  orderId?: number | null;
  reservationId?: number | null;
}

export interface MovementRecord {
  id: number;
  variantId: number;
  type: StockMovementType;
  quantity: number;
  physicalStockBefore: number;
  physicalStockAfter: number;
  reservedStockBefore: number;
  reservedStockAfter: number;
  unitCost: string | null;
  averageCostBefore: string;
  averageCostAfter: string;
  outReason: StockOutReason | null;
}

export const MAX_STOCK_QUANTITY = 100_000;

/** Kept for the catalog (initial stock at registration). */
export interface StockEntry {
  variantId: number;
  quantity: number;
  type: 'INITIAL';
  reason: string;
  userId: number;
}

function positiveQuantity(q: number, what = 'A quantidade') {
  if (!Number.isSafeInteger(q) || q <= 0 || q > MAX_STOCK_QUANTITY) {
    throw new BadRequestException({
      code: 'INVALID_STOCK_QUANTITY',
      message: `${what} deve ser um número inteiro entre 1 e ${MAX_STOCK_QUANTITY.toLocaleString('pt-BR')}.`,
    });
  }
}

const pieces = (n: number) => `${n} ${n === 1 ? 'peça' : 'peças'}`;

/**
 * The ONLY layer that changes stock balances (physicalStock, reservedStock)
 * and the moving average cost. Every change writes an immutable StockMovement
 * with balances and costs before/after.
 *
 * All methods run inside the CALLER's transaction (catalog registration,
 * manual stock operations, and later orders/POS), so a failure anywhere rolls
 * everything back. Concurrency: rows are locked with SELECT … FOR NO KEY UPDATE
 * in ascending id order (deterministic, no deadlocks between multi-SKU
 * operations); each UPDATE is additionally conditional on the locked balances.
 * NO KEY UPDATE (not FOR UPDATE): only non-key columns change, and it does not
 * conflict with the FOR KEY SHARE that FK inserts (OrderItemVariant,
 * StockMovement, StockReservation) take on the variant. FOR UPDATE would make
 * two orders sharing a SKU deadlock (each waiting on the other's KEY SHARE).
 * It still conflicts with itself, so stock operations remain serialized.
 * Balances and costs are always computed here, never taken from the client.
 */
@Injectable()
export class StockService {
  /**
   * Locks the variants (ascending id), then reads them in a SECOND statement.
   * READ COMMITTED: a statement that waited for the row lock re-reads the locked
   * row, but its subqueries keep the snapshot taken before the wait. Read together
   * with the lock, `lastMovementId` would miss the movement of the transaction it
   * waited for, and an adjustment with an outdated count would be accepted.
   */
  async lockVariants(tx: Tx, variantIds: readonly number[]): Promise<Map<number, VariantStock>> {
    const ids = [...new Set(variantIds)].sort((a, b) => a - b);
    if (!ids.length) return new Map();
    await tx.query(
      tx.raw.sql`SELECT id FROM "ProductVariant" WHERE id = ANY(string_to_array(${intCsv(ids)}, ',')::int[]) ORDER BY id FOR NO KEY UPDATE`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    const rows = await tx.query(
      tx.raw.sql`SELECT json_build_object(
            'id', v.id, 'productId', p.id, 'productName', p.name, 'productType', p.type,
            'sku', v.sku, 'color', v.color, 'size', v.size,
            'physicalStock', v."physicalStock", 'reservedStock', v."reservedStock", 'costPrice', v."costPrice"::text,
            'lastMovementId', (SELECT coalesce(max(m.id), 0) FROM "StockMovement" m WHERE m."variantId" = v.id AND m.type NOT IN ('RESERVE', 'RELEASE'))
          )::text AS doc
        FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId"
        WHERE v.id = ANY(string_to_array(${intCsv(ids)}, ',')::int[])
        ORDER BY v.id`
        .returnsRow({ doc: 'pg/text@1' })
        .build(),
    );
    const map = new Map<number, VariantStock>();
    for (const r of rows) {
      const v = JSON.parse(r.doc) as VariantStock;
      map.set(v.id, v);
    }
    const missing = ids.filter((id) => !map.has(id));
    if (missing.length) {
      throw new NotFoundException({ code: 'VARIANT_NOT_FOUND', message: `Variação não encontrada (id ${missing.join(', ')}).` });
    }
    for (const v of map.values()) {
      if (v.productType !== 'SIMPLE') {
        throw new BadRequestException({ code: 'KIT_HAS_NO_STOCK', message: 'Conjuntos não possuem estoque próprio: movimente os produtos componentes.' });
      }
    }
    return map;
  }

  /** Entry of goods (PURCHASE) or initial stock (INITIAL). PURCHASE recalculates the moving average cost. */
  async receive(tx: Tx, v: VariantStock, entry: { type: StockEntryType; quantity: number; unitCost: string }, ctx: MovementContext) {
    positiveQuantity(entry.quantity, 'A quantidade recebida');
    const newCost = movingAverageCost(v.physicalStock, v.costPrice, entry.quantity, entry.unitCost);
    return this.write(tx, v, { type: entry.type, physicalDelta: entry.quantity, reservedDelta: 0, newCost, unitCost: entry.unitCost, outReason: null }, ctx);
  }

  /**
   * Manual exit (MANUAL_OUT) or loss (LOSS). Only AVAILABLE pieces can leave:
   * reserved pieces belong to open orders. The average cost is not changed.
   */
  async withdraw(tx: Tx, v: VariantStock, exit: { type: 'MANUAL_OUT' | 'LOSS'; quantity: number; outReason: StockOutReason }, ctx: MovementContext) {
    positiveQuantity(exit.quantity);
    const available = v.physicalStock - v.reservedStock;
    if (exit.quantity > available) {
      throw new ConflictException({
        code: 'INSUFFICIENT_AVAILABLE_STOCK',
        message: `Quantidade indisponível para ${v.sku}: ${pieces(available)} disponível(is)${v.reservedStock ? `, ${pieces(v.reservedStock)} reservada(s) não podem ser retiradas` : ''}.`,
      });
    }
    return this.write(tx, v, { type: exit.type, physicalDelta: -exit.quantity, reservedDelta: 0, newCost: v.costPrice, unitCost: v.costPrice, outReason: exit.outReason }, ctx);
  }

  /**
   * Inventory count: sets the physical stock to the counted quantity (the
   * difference is computed here). No movement when there is no difference.
   * Positive adjustments keep the existing average cost.
   */
  async adjustTo(tx: Tx, v: VariantStock, counted: number, ctx: MovementContext): Promise<MovementRecord | null> {
    if (!Number.isSafeInteger(counted) || counted < 0 || counted > MAX_STOCK_QUANTITY) {
      throw new BadRequestException({ code: 'INVALID_STOCK_QUANTITY', message: `A quantidade contada deve ser um número inteiro entre 0 e ${MAX_STOCK_QUANTITY.toLocaleString('pt-BR')}.` });
    }
    if (counted < v.reservedStock) {
      throw new ConflictException({
        code: 'COUNT_BELOW_RESERVED',
        message: `A contagem de ${v.sku} (${counted}) é menor que o estoque reservado (${v.reservedStock}). Resolva as reservas antes de ajustar.`,
      });
    }
    const delta = counted - v.physicalStock;
    if (delta === 0) return null;
    return this.write(tx, v, { type: 'ADJUSTMENT', physicalDelta: delta, reservedDelta: 0, newCost: v.costPrice, unitCost: v.costPrice, outReason: null }, ctx);
  }

  /**
   * Reserve AVAILABLE pieces for an order (RESERVE, positive): physical stock
   * unchanged, reserved stock + quantity. Only the reservation service calls it.
   */
  async reserve(tx: Tx, v: VariantStock, quantity: number, ctx: MovementContext) {
    positiveQuantity(quantity, 'A quantidade reservada');
    const available = v.physicalStock - v.reservedStock;
    if (quantity > available) {
      throw new ConflictException({
        code: 'INSUFFICIENT_AVAILABLE_STOCK',
        message: `Estoque insuficiente para ${v.productName} ${v.color} / ${v.size} (${v.sku}): ${pieces(available)} disponível(is), ${pieces(quantity)} solicitada(s).`,
      });
    }
    return this.write(tx, v, { type: 'RESERVE', physicalDelta: 0, reservedDelta: quantity, newCost: v.costPrice, unitCost: null, outReason: null }, ctx);
  }

  /** Release reserved pieces (RELEASE, negative): physical stock unchanged. */
  async release(tx: Tx, v: VariantStock, quantity: number, ctx: MovementContext) {
    positiveQuantity(quantity, 'A quantidade liberada');
    return this.write(tx, v, { type: 'RELEASE', physicalDelta: 0, reservedDelta: -quantity, newCost: v.costPrice, unitCost: null, outReason: null }, ctx);
  }

  /**
   * Sale of reserved pieces (SALE, negative): physical AND reserved stock go
   * down by the quantity in one movement, so nothing is counted twice. The
   * average cost is kept; the movement records it as the cost of the sale.
   */
  async consumeReserved(tx: Tx, v: VariantStock, quantity: number, ctx: MovementContext) {
    positiveQuantity(quantity, 'A quantidade vendida');
    if (quantity > v.reservedStock) {
      throw new ConflictException({ code: 'RESERVATION_MISMATCH', message: `O estoque reservado de ${v.sku} é menor que a reserva do pedido.` });
    }
    return this.write(tx, v, { type: 'SALE', physicalDelta: -quantity, reservedDelta: -quantity, newCost: v.costPrice, unitCost: v.costPrice, outReason: null }, ctx);
  }

  /**
   * In-store sale (PDV) of AVAILABLE pieces (SALE, negative): physical stock
   * down, reserved stock untouched — pieces reserved for open orders of other
   * channels are never consumed. No reservation is created. The average cost
   * is kept and recorded as the cost of the sale.
   */
  async sellAvailable(tx: Tx, v: VariantStock, quantity: number, ctx: MovementContext) {
    positiveQuantity(quantity, 'A quantidade vendida');
    const available = v.physicalStock - v.reservedStock;
    if (quantity > available) {
      throw new ConflictException({
        code: 'INSUFFICIENT_AVAILABLE_STOCK',
        message: `Estoque insuficiente para ${v.productName} ${v.color} / ${v.size} (${v.sku}): ${pieces(Math.max(0, available))} disponível(is), ${pieces(quantity)} na venda.`,
        variants: [v.id],
      });
    }
    return this.write(tx, v, { type: 'SALE', physicalDelta: -quantity, reservedDelta: 0, newCost: v.costPrice, unitCost: v.costPrice, outReason: null }, ctx);
  }

  /** Catalog initial stock: the cost informed at registration becomes the average. */
  async registerEntry(tx: Tx, entry: StockEntry): Promise<{ physicalStock: number; reservedStock: number }> {
    positiveQuantity(entry.quantity, 'O estoque inicial');
    const v = (await this.lockVariants(tx, [entry.variantId])).get(entry.variantId)!;
    await this.receive(tx, v, { type: 'INITIAL', quantity: entry.quantity, unitCost: v.costPrice }, { userId: entry.userId, reason: entry.reason });
    return { physicalStock: v.physicalStock, reservedStock: v.reservedStock };
  }

  /** Commercial availability (physical − reserved) of the given variants. */
  async availability(tx: Tx, variantIds: readonly number[]): Promise<Map<number, number>> {
    const rows = await tx.query(
      tx.raw.sql`SELECT v.id, (v."physicalStock" - v."reservedStock")::int AS available FROM "ProductVariant" v
        WHERE v.id = ANY(string_to_array(${intCsv(variantIds)}, ',')::int[])`
        .returnsRow({ id: 'pg/int4@1', available: 'pg/int4@1' })
        .build(),
    );
    return new Map(rows.map((r) => [r.id, r.available]));
  }

  private async write(
    tx: Tx,
    v: VariantStock,
    m: { type: StockMovementType; physicalDelta: number; reservedDelta: number; newCost: string; unitCost: string | null; outReason: StockOutReason | null },
    ctx: MovementContext,
  ): Promise<MovementRecord> {
    if (m.physicalDelta === 0 && m.reservedDelta === 0) {
      throw new BadRequestException({ code: 'ZERO_MOVEMENT', message: 'Movimentações com quantidade zero não são permitidas.' });
    }
    const reason = ctx.reason.trim();
    if (!reason) throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Informe o motivo da movimentação.' });
    const physicalAfter = v.physicalStock + m.physicalDelta;
    const reservedAfter = v.reservedStock + m.reservedDelta;
    if (physicalAfter < 0 || reservedAfter < 0 || reservedAfter > physicalAfter) {
      throw new ConflictException({ code: 'INSUFFICIENT_STOCK', message: `Saldo insuficiente para ${v.sku}: o estoque não pode ficar negativo.` });
    }
    // Conditional on the locked snapshot: never applies over a balance this service did not read.
    const updated = await tx.query(
      tx.raw.sql`UPDATE "ProductVariant"
          SET "physicalStock" = ${physicalAfter}, "reservedStock" = ${reservedAfter}, "costPrice" = ${m.newCost}::numeric, "updatedAt" = now()
        WHERE id = ${v.id} AND "physicalStock" = ${v.physicalStock} AND "reservedStock" = ${v.reservedStock}
        RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    if (!updated.length) {
      throw new ConflictException({ code: 'STOCK_CHANGED', message: `O saldo de ${v.sku} foi alterado por outra operação. Atualize e tente novamente.` });
    }
    const quantity = m.type === 'RESERVE' || m.type === 'RELEASE' ? m.reservedDelta : m.physicalDelta;
    let id: number;
    try {
      const rows = await tx.query(
        tx.raw.sql`INSERT INTO "StockMovement"(type, quantity, "physicalStockBefore", "physicalStockAfter", "reservedStockBefore", "reservedStockAfter",
              "unitCost", "averageCostBefore", "averageCostAfter", "outReason", reason, note, "variantId", "userId", "operationId", "orderId", "reservationId")
            VALUES (${m.type}, ${quantity}, ${v.physicalStock}, ${physicalAfter}, ${v.reservedStock}, ${reservedAfter},
              ${opt(m.unitCost, 'pg/text@1')}::numeric, ${v.costPrice}::numeric, ${m.newCost}::numeric, ${opt(m.outReason, 'pg/text@1')}::text,
              ${reason}, ${opt(ctx.note?.trim() || null, 'pg/text@1')}::text, ${v.id}, ${opt(ctx.userId, 'pg/int4@1')}::int,
              ${opt(ctx.operationId, 'pg/int4@1')}::int, ${opt(ctx.orderId, 'pg/int4@1')}::int, ${opt(ctx.reservationId, 'pg/int4@1')}::int)
            RETURNING id`
          .returnsRow({ id: 'pg/int4@1' })
          .build(),
      );
      id = rows[0]!.id;
    } catch (e) {
      // e.g. a second INITIAL entry for the same variant: the whole transaction is undone.
      rethrowCatalogDbError(e);
    }
    const record: MovementRecord = {
      id,
      variantId: v.id,
      type: m.type,
      quantity,
      physicalStockBefore: v.physicalStock,
      physicalStockAfter: physicalAfter,
      reservedStockBefore: v.reservedStock,
      reservedStockAfter: reservedAfter,
      unitCost: m.unitCost,
      averageCostBefore: v.costPrice,
      averageCostAfter: m.newCost,
      outReason: m.outReason,
    };
    v.physicalStock = physicalAfter;
    v.reservedStock = reservedAfter;
    v.costPrice = m.newCost;
    if (m.type !== 'RESERVE' && m.type !== 'RELEASE') v.lastMovementId = id;
    return record;
  }
}
