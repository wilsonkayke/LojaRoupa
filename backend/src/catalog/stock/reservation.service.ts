import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Tx } from '../../prisma/db-types.js';
import { exec, intCsv } from '../shared/catalog-db.js';
import { rethrowCatalogDbError } from '../shared/db-errors.js';
import { StockService, type MovementRecord, type VariantStock } from './stock.service.js';

/** Reservation lifetime, applied by the server (PostgreSQL clock), never by the client. */
export const RESERVATION_MINUTES = 30;
/** Orders expired per batch (automatic job and in-transaction sweeps). */
export const EXPIRY_BATCH = 50;

export type OrderStatus = 'PENDING' | 'ACCEPTED' | 'PREPARING' | 'READY' | 'COMPLETED' | 'CANCELED' | 'EXPIRED';

export interface ReservationRow {
  id: number;
  variantId: number;
  quantity: number;
}

export interface OrderReservationResult {
  orderId: number;
  status: OrderStatus;
  /** Shared by every reservation of the order (ISO, server clock). */
  expiresAt: string | null;
  reservations: ReservationRow[];
  movements: MovementRecord[];
  /** true: the operation had already been done; nothing was written now. */
  replayed: boolean;
}

interface LockedOrder {
  id: number;
  status: OrderStatus;
  channel: 'SITE' | 'WHATSAPP' | 'PDV';
}

interface CompositionItem {
  id: number;
  type: 'SIMPLE' | 'KIT';
  quantity: number;
  productId: number;
  productName: string;
  productType: 'SIMPLE' | 'KIT';
  productActive: boolean;
  visibleOnSite: boolean;
  components: { id: number; productId: number; quantity: number; active: boolean; name: string }[];
  lines: {
    variantId: number;
    quantity: number;
    kitComponentId: number | null;
    variantProductId: number;
    variantActive: boolean;
    sku: string;
    color: string;
    size: string;
  }[];
}

const STATUS_TEXT: Record<OrderStatus, string> = {
  PENDING: 'pendente',
  ACCEPTED: 'aceito',
  PREPARING: 'em preparação',
  READY: 'pronto',
  COMPLETED: 'concluído',
  CANCELED: 'cancelado',
  EXPIRED: 'expirado',
};

function notPending(o: LockedOrder): never {
  throw new ConflictException({
    code: o.status === 'EXPIRED' ? 'ORDER_EXPIRED' : o.status === 'CANCELED' ? 'ORDER_CANCELED' : 'ORDER_NOT_PENDING',
    message: `O pedido #${o.id} está ${STATUS_TEXT[o.status]} e não pode ser alterado por esta operação.`,
  });
}

function sameNeeds(a: Map<number, number>, b: Map<number, number>) {
  return a.size === b.size && [...a].every(([k, q]) => b.get(k) === q);
}

/**
 * Stock reservations of orders: creation (at order finalization), automatic
 * expiration, cancellation and consumption (order acceptance).
 *
 * Every method runs in the CALLER's transaction (future checkout / orders
 * module), so order, items and reservations commit or roll back together.
 * Balances are changed only through StockService.
 *
 * Lock order, everywhere: Order → StockReservation → ProductVariant (the
 * variants in ascending id, in ONE lockVariants call). Sweeps of overdue
 * reservations lock other orders with SKIP LOCKED, so they never wait on an
 * order held by another transaction. State changes are conditional
 * (`WHERE status = 'ACTIVE'` / `'PENDING'`) and checked, so a repeated or
 * racing operation can never release or consume the same quantity twice.
 * Expiry is always compared with clock_timestamp() (real database time).
 */
@Injectable()
export class ReservationService {
  constructor(@Inject(StockService) private readonly stock: StockService) {}

  /**
   * Reserves the whole order (all SKUs, kits expanded into their components)
   * or nothing. The order, its items and OrderItemVariant lines must already
   * exist in this transaction; the composition is re-validated here against
   * the real catalog. Calling it again for an already reserved order returns
   * the existing reservations (no new movement).
   */
  async reserveOrder(tx: Tx, orderId: number, ctx: { userId: number | null } = { userId: null }): Promise<OrderReservationResult> {
    const order = await this.lockOrder(tx, orderId);
    const needs = this.validateComposition(order, await this.composition(tx, orderId));

    const existing = await this.orderReservations(tx, orderId);
    if (existing.length) {
      const active = existing.filter((r) => r.status === 'ACTIVE');
      const activeNeeds = new Map(active.map((r) => [r.variantId, r.quantity]));
      if (order.status === 'PENDING' && active.length === existing.length && sameNeeds(activeNeeds, needs)) {
        return { orderId, status: order.status, expiresAt: active[0]!.expiresAt, reservations: active, movements: [], replayed: true };
      }
      throw new ConflictException({ code: 'ORDER_ALREADY_RESERVED', message: `O pedido #${orderId} já possui reservas registradas.` });
    }
    if (order.status !== 'PENDING') notPending(order);

    const ids = [...needs.keys()].sort((a, b) => a - b);
    const variants = await this.sweepAndLock(tx, ids);
    const short = ids
      .map((id) => ({ v: variants.get(id)!, q: needs.get(id)! }))
      .filter(({ v, q }) => q > v.physicalStock - v.reservedStock);
    if (short.length) {
      throw new ConflictException({
        code: 'INSUFFICIENT_AVAILABLE_STOCK',
        message: `Estoque insuficiente: ${short
          .map(({ v, q }) => `${v.productName} ${v.color} / ${v.size} (${v.sku}): ${Math.max(0, v.physicalStock - v.reservedStock)} disponível(is), ${q} solicitada(s)`)
          .join('; ')}.`,
        variants: short.map(({ v }) => v.id),
      });
    }

    // One expiry for the whole order, from the database clock.
    const [clock] = await tx.query(
      tx.raw.sql`SELECT (clock_timestamp() + make_interval(mins => ${RESERVATION_MINUTES}))::text AS "expiresAt"`.returnsRow({ expiresAt: 'pg/text@1' }).build(),
    );
    const expiresAt = clock!.expiresAt;
    const reservations: ReservationRow[] = [];
    const movements: MovementRecord[] = [];
    for (const id of ids) {
      const quantity = needs.get(id)!;
      let reservationId: number;
      try {
        const [row] = await tx.query(
          tx.raw.sql`INSERT INTO "StockReservation"(quantity, "expiresAt", "orderId", "variantId") VALUES (${quantity}, ${expiresAt}::timestamptz, ${orderId}, ${id}) RETURNING id`
            .returnsRow({ id: 'pg/int4@1' })
            .build(),
        );
        reservationId = row!.id;
      } catch (e) {
        rethrowCatalogDbError(e);
      }
      movements.push(await this.stock.reserve(tx, variants.get(id)!, quantity, { userId: ctx.userId, reason: `Reserva do pedido #${orderId}`, orderId, reservationId }));
      reservations.push({ id: reservationId, variantId: id, quantity });
    }
    return { orderId, status: 'PENDING', expiresAt: new Date(expiresAt).toISOString(), reservations, movements, replayed: false };
  }

  /**
   * Order acceptance by the shop: consumes every reservation atomically
   * (SALE: physical and reserved stock down by the same quantity), keeps the
   * average cost and records it as the cost of the sale. Payment status is
   * NOT changed. Overdue, canceled or expired orders are refused.
   */
  async acceptOrder(tx: Tx, orderId: number, userId: number): Promise<OrderReservationResult> {
    const order = await this.lockOrder(tx, orderId);
    if (order.status === 'ACCEPTED') return this.replay(tx, order);
    if (order.status !== 'PENDING') notPending(order);

    const active = await this.lockActiveReservations(tx, [orderId]);
    if (!active.length) {
      throw new ConflictException({ code: 'RESERVATIONS_MISSING', message: `O pedido #${orderId} não possui reservas ativas.` });
    }
    if (active.some((r) => r.overdue)) {
      throw new ConflictException({
        code: 'RESERVATION_EXPIRED',
        message: `As reservas do pedido #${orderId} venceram. O pedido não pode ser aceito: os itens serão liberados automaticamente.`,
      });
    }
    const needs = this.validateComposition(order, await this.composition(tx, orderId), { requireActive: false });
    if (!sameNeeds(new Map(active.map((r) => [r.variantId, r.quantity])), needs)) {
      throw new ConflictException({ code: 'RESERVATION_MISMATCH', message: `As reservas do pedido #${orderId} não correspondem aos itens do pedido.` });
    }

    const variants = await this.stock.lockVariants(tx, active.map((r) => r.variantId));
    const movements: MovementRecord[] = [];
    for (const r of active) {
      const v = variants.get(r.variantId)!;
      movements.push(await this.stock.consumeReserved(tx, v, r.quantity, { userId, reason: `Venda do pedido #${orderId}`, orderId, reservationId: r.id }));
      await this.resolve(tx, r.id, 'CONSUMED');
      // Cost of the sale = average cost at consumption (kept on the order line too).
      await exec(
        tx,
        tx.raw.sql`UPDATE "OrderItemVariant" iv SET "unitCost" = ${v.costPrice}::numeric
          FROM "OrderItem" i WHERE i.id = iv."orderItemId" AND i."orderId" = ${orderId} AND iv."variantId" = ${r.variantId}`,
      );
    }
    await this.transition(tx, orderId, 'ACCEPTED', userId);
    return { orderId, status: 'ACCEPTED', expiresAt: null, reservations: active.map(({ id, variantId, quantity }) => ({ id, variantId, quantity })), movements, replayed: false };
  }

  /** Cancels a PENDING order, releasing its active reservations (RELEASED). Reason and user are mandatory. */
  async cancelOrder(tx: Tx, orderId: number, userId: number, reason: string): Promise<OrderReservationResult> {
    const why = reason?.trim() ?? '';
    if (!why || why.length > 500) {
      throw new BadRequestException({ code: 'REASON_REQUIRED', message: 'Informe o motivo do cancelamento (até 500 caracteres).' });
    }
    const order = await this.lockOrder(tx, orderId);
    if (order.status === 'CANCELED') return this.replay(tx, order);
    if (order.status !== 'PENDING') notPending(order);

    const active = await this.lockActiveReservations(tx, [orderId]);
    const variants = await this.stock.lockVariants(tx, active.map((r) => r.variantId));
    const movements: MovementRecord[] = [];
    for (const r of active) {
      movements.push(
        await this.stock.release(tx, variants.get(r.variantId)!, r.quantity, { userId, reason: `Pedido #${orderId} cancelado: ${why}`, orderId, reservationId: r.id }),
      );
      await this.resolve(tx, r.id, 'RELEASED');
    }
    await this.transition(tx, orderId, 'CANCELED', userId);
    return { orderId, status: 'CANCELED', expiresAt: null, reservations: active.map(({ id, variantId, quantity }) => ({ id, variantId, quantity })), movements, replayed: false };
  }

  /**
   * Expires PENDING orders that have an overdue ACTIVE reservation (all
   * their active reservations become EXPIRED, reserved stock is released and
   * the order becomes EXPIRED). Orders locked by another transaction are
   * skipped (SKIP LOCKED): they are being accepted, canceled or expired
   * elsewhere, and are picked up by a later run if still overdue.
   *
   * `variantIds` limits the sweep to reservations of those variants and
   * also locks them, together with the released ones, in one ordered call.
   */
  async expireOverdue(tx: Tx, opts: { limit?: number; variantIds?: readonly number[] } = {}) {
    const limit = opts.limit ?? EXPIRY_BATCH;
    const filter = opts.variantIds?.length ? intCsv(opts.variantIds) : null;
    const candidates = await tx.query(
      (filter
        ? tx.raw.sql`SELECT o.id FROM "Order" o WHERE o.status = 'PENDING' AND EXISTS (
              SELECT 1 FROM "StockReservation" r WHERE r."orderId" = o.id AND r.status = 'ACTIVE' AND r."expiresAt" <= clock_timestamp()
                AND r."variantId" = ANY(string_to_array(${filter}, ',')::int[]))
            ORDER BY o.id LIMIT ${limit} FOR UPDATE OF o SKIP LOCKED`
        : tx.raw.sql`SELECT o.id FROM "Order" o WHERE o.status = 'PENDING' AND EXISTS (
              SELECT 1 FROM "StockReservation" r WHERE r."orderId" = o.id AND r.status = 'ACTIVE' AND r."expiresAt" <= clock_timestamp())
            ORDER BY o.id LIMIT ${limit} FOR UPDATE OF o SKIP LOCKED`
      )
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    let orderIds = candidates.map((r) => r.id);
    if (orderIds.length) {
      // Re-read under the lock (fresh statement): another transaction may have resolved them meanwhile.
      const fresh = await tx.query(
        tx.raw.sql`SELECT id FROM "Order" WHERE id = ANY(string_to_array(${intCsv(orderIds)}, ',')::int[]) AND status = 'PENDING' ORDER BY id`.returnsRow({ id: 'pg/int4@1' }).build(),
      );
      orderIds = fresh.map((r) => r.id);
    }
    const active = orderIds.length ? await this.lockActiveReservations(tx, orderIds) : [];
    const overdueOrders = new Set(active.filter((r) => r.overdue).map((r) => r.orderId));
    const toRelease = active.filter((r) => overdueOrders.has(r.orderId));

    const variants = await this.stock.lockVariants(tx, [...toRelease.map((r) => r.variantId), ...(opts.variantIds ?? [])]);
    const movements: MovementRecord[] = [];
    for (const r of toRelease) {
      movements.push(
        await this.stock.release(tx, variants.get(r.variantId)!, r.quantity, { userId: null, reason: `Reserva expirada (pedido #${r.orderId})`, orderId: r.orderId, reservationId: r.id }),
      );
      await this.resolve(tx, r.id, 'EXPIRED');
    }
    const expired = [...overdueOrders].sort((a, b) => a - b);
    for (const id of expired) await this.transition(tx, id, 'EXPIRED', null);
    return { expiredOrders: expired, movements, variants };
  }

  /**
   * Locks variants for a stock operation after expiring overdue, not yet
   * processed reservations of those variants in the same transaction, so a
   * vencida reservation never blocks available pieces.
   */
  async sweepAndLock(tx: Tx, variantIds: readonly number[]): Promise<Map<number, VariantStock>> {
    return (await this.expireOverdue(tx, { limit: EXPIRY_BATCH, variantIds })).variants;
  }

  // ---------------------------------------------------------------------------

  private async lockOrder(tx: Tx, orderId: number): Promise<LockedOrder> {
    const [o] = await tx.query(
      tx.raw.sql`SELECT id, status::text AS status, channel::text AS channel FROM "Order" WHERE id = ${orderId} FOR UPDATE`
        .returnsRow({ id: 'pg/int4@1', status: 'pg/text@1', channel: 'pg/text@1' })
        .build(),
    );
    if (!o) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: `Pedido #${orderId} não encontrado.` });
    return o as LockedOrder;
  }

  private async lockActiveReservations(tx: Tx, orderIds: readonly number[]) {
    return tx.query(
      tx.raw.sql`SELECT id, "orderId", "variantId", quantity, ("expiresAt" <= clock_timestamp()) AS overdue
        FROM "StockReservation"
        WHERE "orderId" = ANY(string_to_array(${intCsv(orderIds)}, ',')::int[]) AND status = 'ACTIVE'
        ORDER BY id FOR UPDATE`
        .returnsRow({ id: 'pg/int4@1', orderId: 'pg/int4@1', variantId: 'pg/int4@1', quantity: 'pg/int4@1', overdue: 'pg/bool@1' })
        .build(),
    ).toArray();
  }

  private async orderReservations(tx: Tx, orderId: number) {
    return tx.query(
      tx.raw.sql`SELECT id, "variantId", quantity, status::text AS status, "expiresAt"::text AS "expiresAt" FROM "StockReservation" WHERE "orderId" = ${orderId} ORDER BY id`
        .returnsRow({ id: 'pg/int4@1', variantId: 'pg/int4@1', quantity: 'pg/int4@1', status: 'pg/text@1', expiresAt: 'pg/text@1' })
        .build(),
    )
      .toArray()
      .then((rows) => rows.map((r) => ({ ...r, expiresAt: new Date(r.expiresAt).toISOString() })));
  }

  /** Conditional transition of an ACTIVE reservation; anything else means a concurrent change. */
  private async resolve(tx: Tx, reservationId: number, status: 'CONSUMED' | 'RELEASED' | 'EXPIRED') {
    const rows = await tx.query(
      tx.raw.sql`UPDATE "StockReservation" SET status = ${status}, "resolvedAt" = clock_timestamp() WHERE id = ${reservationId} AND status = 'ACTIVE' RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    if (!rows.length) throw new ConflictException({ code: 'RESERVATION_CHANGED', message: 'A reserva foi alterada por outra operação. Atualize e tente novamente.' });
  }

  /** Conditional PENDING → status transition of the order. */
  private async transition(tx: Tx, orderId: number, status: 'ACCEPTED' | 'CANCELED' | 'EXPIRED', userId: number | null) {
    const q =
      status === 'ACCEPTED'
        ? tx.raw.sql`UPDATE "Order" SET status = 'ACCEPTED', "acceptedAt" = clock_timestamp(), "acceptedById" = ${userId!}, "updatedAt" = clock_timestamp()
            WHERE id = ${orderId} AND status = 'PENDING' RETURNING id`
        : status === 'CANCELED'
          ? tx.raw.sql`UPDATE "Order" SET status = 'CANCELED', "canceledAt" = clock_timestamp(), "updatedAt" = clock_timestamp() WHERE id = ${orderId} AND status = 'PENDING' RETURNING id`
          : tx.raw.sql`UPDATE "Order" SET status = 'EXPIRED', "updatedAt" = clock_timestamp() WHERE id = ${orderId} AND status = 'PENDING' RETURNING id`;
    const rows = await tx.query(q.returnsRow({ id: 'pg/int4@1' }).build());
    if (!rows.length) throw new ConflictException({ code: 'ORDER_CHANGED', message: `O pedido #${orderId} foi alterado por outra operação.` });
  }

  /** Current reservation state of an order, as a replay result (no movement is written). */
  async current(tx: Tx, orderId: number): Promise<OrderReservationResult> {
    const [o] = await tx.query(
      tx.raw.sql`SELECT id, status::text AS status, channel::text AS channel FROM "Order" WHERE id = ${orderId}`
        .returnsRow({ id: 'pg/int4@1', status: 'pg/text@1', channel: 'pg/text@1' })
        .build(),
    );
    if (!o) throw new NotFoundException({ code: 'ORDER_NOT_FOUND', message: `Pedido #${orderId} não encontrado.` });
    return this.replay(tx, o as LockedOrder);
  }

  /** Result of an operation already completed (no movement is written). */
  private async replay(tx: Tx, order: LockedOrder): Promise<OrderReservationResult> {
    const rows = await this.orderReservations(tx, order.id);
    const wanted = ({ PENDING: 'ACTIVE', ACCEPTED: 'CONSUMED', CANCELED: 'RELEASED', EXPIRED: 'EXPIRED' } as Record<string, string>)[order.status] ?? 'CONSUMED';
    const picked = rows.filter((r) => r.status === wanted);
    return {
      orderId: order.id,
      status: order.status,
      expiresAt: order.status === 'PENDING' ? (picked[0]?.expiresAt ?? null) : null,
      reservations: picked.map(({ id, variantId, quantity }) => ({ id, variantId, quantity })),
      movements: [],
      replayed: true,
    };
  }

  private async composition(tx: Tx, orderId: number): Promise<CompositionItem[]> {
    const [row] = await tx.query(
      tx.raw.sql`SELECT coalesce(json_agg(json_build_object(
            'id', i.id, 'type', i.type, 'quantity', i.quantity,
            'productId', p.id, 'productName', p.name, 'productType', p.type, 'productActive', p.active, 'visibleOnSite', p."visibleOnSite",
            'components', (SELECT coalesce(json_agg(json_build_object('id', k.id, 'productId', k."componentProductId", 'quantity', k.quantity, 'active', cp.active, 'name', cp.name) ORDER BY k.id), '[]'::json)
                FROM "KitComponent" k JOIN "Product" cp ON cp.id = k."componentProductId"
                WHERE k."kitProductId" = p.id AND k."removedAt" IS NULL),
            'lines', (SELECT coalesce(json_agg(json_build_object('variantId', iv."variantId", 'quantity', iv.quantity, 'kitComponentId', iv."kitComponentId",
                    'variantProductId', v."productId", 'variantActive', v.active, 'sku', v.sku, 'color', v.color, 'size', v.size) ORDER BY iv.id), '[]'::json)
                FROM "OrderItemVariant" iv JOIN "ProductVariant" v ON v.id = iv."variantId"
                WHERE iv."orderItemId" = i.id)
          ) ORDER BY i.id), '[]'::json)::text AS doc
        FROM "OrderItem" i JOIN "Product" p ON p.id = i."productId"
        WHERE i."orderId" = ${orderId}`
        .returnsRow({ doc: 'pg/text@1' })
        .build(),
    );
    return JSON.parse(row!.doc) as CompositionItem[];
  }

  /**
   * Server-side check of the order composition against the real catalog;
   * returns the consolidated quantity per variant (a SKU sold alone and
   * inside a kit is summed). requireActive=false at acceptance: the pieces
   * are already reserved, a later deactivation does not undo the sale.
   */
  private validateComposition(order: LockedOrder, items: CompositionItem[], o: { requireActive: boolean } = { requireActive: true }): Map<number, number> {
    const invalid = (message: string): never => {
      throw new BadRequestException({ code: 'ORDER_COMPOSITION_INVALID', message });
    };
    const unavailable = (message: string): never => {
      throw new ConflictException({ code: 'PRODUCT_UNAVAILABLE', message });
    };
    if (!items.length) invalid(`O pedido #${order.id} não possui itens.`);
    const needs = new Map<number, number>();
    const add = (variantId: number, q: number) => needs.set(variantId, (needs.get(variantId) ?? 0) + q);
    for (const it of items) {
      if (it.type !== it.productType) invalid(`O item "${it.productName}" não corresponde ao tipo do produto.`);
      if (o.requireActive) {
        if (!it.productActive) unavailable(`O produto "${it.productName}" está inativo.`);
        if (order.channel === 'SITE' && !it.visibleOnSite) unavailable(`O produto "${it.productName}" não está disponível no site.`);
      }
      const checkLine = (l: CompositionItem['lines'][number], productId: number) => {
        if (l.variantProductId !== productId) invalid(`A variação ${l.sku} não pertence ao produto do item "${it.productName}".`);
        if (o.requireActive && !l.variantActive) unavailable(`A variação ${l.color} / ${l.size} (${l.sku}) está inativa.`);
      };
      if (it.type === 'SIMPLE') {
        const [line, ...extra] = it.lines;
        if (!line || extra.length || line.kitComponentId !== null || line.quantity !== it.quantity) {
          invalid(`O item "${it.productName}" deve ter exatamente uma variação com a quantidade do item.`);
        }
        checkLine(line!, it.productId);
        add(line!.variantId, line!.quantity);
      } else {
        if (!it.components.length) invalid(`O conjunto "${it.productName}" não possui componentes.`);
        if (it.lines.length !== it.components.length) invalid(`Selecione uma variação para cada componente do conjunto "${it.productName}".`);
        for (const c of it.components) {
          if (o.requireActive && !c.active) unavailable(`O componente "${c.name}" do conjunto "${it.productName}" está inativo.`);
          const matches = it.lines.filter((l) => l.kitComponentId === c.id);
          if (matches.length !== 1) invalid(`Selecione exatamente uma variação de "${c.name}" no conjunto "${it.productName}".`);
          const l = matches[0]!;
          if (l.quantity !== it.quantity * c.quantity) invalid(`Quantidade incorreta de "${c.name}" no conjunto "${it.productName}".`);
          checkLine(l, c.productId);
          add(l.variantId, l.quantity);
        }
      }
    }
    return needs;
  }
}
