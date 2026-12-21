import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { AuthenticatedUser } from '../../auth/auth.types.js';
import type { Tx } from '../../prisma/db-types.js';
import { CatalogDb } from '../shared/catalog-db.js';
import { normalizeMoney } from '../shared/money.js';
import { canSeeCosts } from '../shared/permissions.js';
import { ReservationService } from './reservation.service.js';
import type { CreateAdjustmentDto, CreateEntryDto, CreateExitDto, ListMovementsQuery, ListReservationsQuery, ListStockQuery } from './stock.dto.js';
import { StockRepository, type StockVariantRow } from './stock.repository.js';
import { StockService, type MovementRecord, type StockOutReason } from './stock.service.js';

type OperationKind = 'PURCHASE' | 'MANUAL_OUT' | 'LOSS' | 'ADJUSTMENT';

/** Avaria, perda e furto são perdas (LOSS); uso interno, brinde e outros, saídas manuais. */
const LOSS_REASONS: ReadonlySet<StockOutReason> = new Set(['DAMAGE', 'LOSS', 'THEFT']);
const ENTRY_REASON = 'Entrada de mercadoria';

const bad = (code: string, message: string) => new BadRequestException({ code, message });

function requireItems<T extends { variantId: number }>(items: T[]): T[] {
  if (!items.length) throw bad('ITEMS_REQUIRED', 'Informe ao menos uma variação.');
  if (new Set(items.map((i) => i.variantId)).size !== items.length) throw bad('DUPLICATE_VARIANT', 'A mesma variação aparece mais de uma vez na operação.');
  return [...items].sort((a, b) => a.variantId - b.variantId);
}

/**
 * Manual stock operations (entry, exit/loss, inventory adjustment), each in
 * ONE transaction and idempotent:
 *  - the request (kind, user, normalized data) is hashed;
 *  - the key is claimed with INSERT … ON CONFLICT DO NOTHING: a concurrent
 *    request with the same key waits for the first to finish, then sees it;
 *  - same key + same hash → previous result, no new movement (replayed: true);
 *  - same key + different data → 409 IDEMPOTENCY_KEY_CONFLICT.
 * A failed operation rolls back its key too, so the client may retry it.
 */
@Injectable()
export class StockOperationsService {
  constructor(
    @Inject(CatalogDb) private readonly db: CatalogDb,
    @Inject(StockService) private readonly stock: StockService,
    @Inject(StockRepository) private readonly repo: StockRepository,
    @Inject(ReservationService) private readonly reservations: ReservationService,
  ) {}

  entry(dto: CreateEntryDto, user: AuthenticatedUser) {
    const items = requireItems(dto.items).map((i) => ({ variantId: i.variantId, quantity: i.quantity, unitCost: normalizeMoney(i.unitCost) }));
    const note = dto.note?.trim() || null;
    return this.run('PURCHASE', dto.idempotencyKey, { items, note }, { reason: ENTRY_REASON, note }, user, async (tx, operationId) => {
      const locked = await this.stock.lockVariants(tx, items.map((i) => i.variantId));
      const out: MovementRecord[] = [];
      for (const i of items) {
        out.push(await this.stock.receive(tx, locked.get(i.variantId)!, { type: 'PURCHASE', quantity: i.quantity, unitCost: i.unitCost }, { userId: user.id, reason: ENTRY_REASON, note, operationId }));
      }
      return out;
    });
  }

  exit(dto: CreateExitDto, user: AuthenticatedUser) {
    const items = requireItems(dto.items).map((i) => ({ variantId: i.variantId, quantity: i.quantity }));
    const reason = dto.reason.trim();
    if (!reason) throw bad('REASON_REQUIRED', 'Informe a justificativa da saída.');
    const note = dto.note?.trim() || null;
    const kind: OperationKind = LOSS_REASONS.has(dto.outReason) ? 'LOSS' : 'MANUAL_OUT';
    return this.run(kind, dto.idempotencyKey, { outReason: dto.outReason, reason, items, note }, { reason, note }, user, async (tx, operationId) => {
      // Overdue reservations of these SKUs not yet processed by the job are expired first (same transaction).
      const locked = await this.reservations.sweepAndLock(tx, items.map((i) => i.variantId));
      const out: MovementRecord[] = [];
      for (const i of items) {
        out.push(await this.stock.withdraw(tx, locked.get(i.variantId)!, { type: kind as 'LOSS' | 'MANUAL_OUT', quantity: i.quantity, outReason: dto.outReason }, { userId: user.id, reason, note, operationId }));
      }
      return out;
    });
  }

  adjust(dto: CreateAdjustmentDto, user: AuthenticatedUser) {
    const items = requireItems(dto.items).map((i) => ({ variantId: i.variantId, countedQuantity: i.countedQuantity, stockVersion: i.stockVersion }));
    const reason = dto.reason.trim();
    if (!reason) throw bad('REASON_REQUIRED', 'Informe o motivo do ajuste.');
    const note = dto.note?.trim() || null;
    return this.run('ADJUSTMENT', dto.idempotencyKey, { reason, items, note }, { reason, note }, user, async (tx, operationId) => {
      const locked = await this.reservations.sweepAndLock(tx, items.map((i) => i.variantId));
      const out: MovementRecord[] = [];
      for (const i of items) {
        const v = locked.get(i.variantId)!;
        // Optimistic check under the row lock: any movement since the form was opened invalidates the count.
        if (v.lastMovementId !== i.stockVersion) {
          throw new ConflictException({
            code: 'STOCK_CHANGED',
            message: `O saldo de ${v.sku} mudou desde a abertura da contagem (agora ${v.physicalStock} físico, ${v.reservedStock} reservado). Atualize e refaça a contagem.`,
          });
        }
        const m = await this.stock.adjustTo(tx, v, i.countedQuantity, { userId: user.id, reason, note, operationId });
        if (m) out.push(m);
      }
      return out;
    });
  }

  async listVariants(q: ListStockQuery, user: AuthenticatedUser) {
    const full = canSeeCosts(user);
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 25;
    const { total, items } = await this.db.run((tx) =>
      this.repo.listVariants(tx, {
        search: q.search,
        productId: q.productId,
        categoryId: q.categoryId,
        color: q.color,
        size: q.size,
        availability: q.availability,
        status: full ? (q.status ?? 'active') : 'active',
        page,
        pageSize,
      }),
    );
    return { items: items.map((r) => this.variantView(r, full)), page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
  }

  /** Reservations (OWNER/MANAGER). Customer data is not part of the result. */
  async listReservations(q: ListReservationsQuery) {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 25;
    const { total, items, serverTime } = await this.db.run((tx) =>
      this.repo.reservations(tx, { orderId: q.orderId, search: q.search, status: q.status, from: q.from, to: q.to, page, pageSize }),
    );
    return { items, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)), serverTime };
  }

  reservationSummary() {
    return this.db.run((tx) => this.repo.reservationSummary(tx));
  }

  async summary(user: AuthenticatedUser) {
    const s = await this.db.run((tx) => this.repo.summary(tx));
    const commercial = {
      productsWithStock: s.productsWithStock,
      availablePieces: s.availablePieces,
      lowStockVariants: s.lowStockVariants,
      outOfStockVariants: s.outOfStockVariants,
    };
    if (!canSeeCosts(user)) return commercial;
    return { ...commercial, ...s };
  }

  async movements(q: ListMovementsQuery) {
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 25;
    const { total, items } = await this.db.run((tx) => this.repo.movements(tx, {
        productId: q.productId,
        variantId: q.variantId,
        search: q.search,
        color: q.color,
        size: q.size,
        type: q.type,
        userId: q.userId,
        orderId: q.orderId,
        from: q.from,
        to: q.to,
        page,
        pageSize,
      }));
    return { items, page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
  }

  options(user: AuthenticatedUser) {
    return this.db.run((tx) => this.repo.options(tx, canSeeCosts(user)));
  }

  /** SELLER: commercial availability only (no cost, margin, physical or reserved balances). */
  private variantView(r: StockVariantRow, full: boolean) {
    if (full) return r;
    return {
      variantId: r.variantId,
      productId: r.productId,
      productName: r.productName,
      productActive: r.productActive,
      variantActive: r.variantActive,
      color: r.color,
      size: r.size,
      sku: r.sku,
      barcode: r.barcode,
      imageUrl: r.imageUrl,
      availableStock: r.availableStock,
      minimumStock: r.minimumStock,
      salePrice: r.salePrice,
      promotionalPrice: r.promotionalPrice,
      status: r.status,
    };
  }

  private async run(
    kind: OperationKind,
    key: string,
    payload: unknown,
    meta: { reason: string | null; note: string | null },
    user: AuthenticatedUser,
    work: (tx: Tx, operationId: number) => Promise<MovementRecord[]>,
  ) {
    const hash = createHash('sha256').update(JSON.stringify({ kind, userId: user.id, payload })).digest('hex');
    return this.db.run(async (tx) => {
      const existing = await this.repo.findOperation(tx, key);
      if (existing) return this.replay(tx, existing, hash);
      const id = await this.repo.insertOperation(tx, { kind, key, hash, reason: meta.reason, note: meta.note, userId: user.id });
      if (id === null) {
        // A concurrent request with the same key committed first.
        const winner = await this.repo.findOperation(tx, key);
        if (!winner) throw new ConflictException({ code: 'IDEMPOTENCY_RETRY', message: 'A operação está sendo processada. Tente novamente em instantes.' });
        return this.replay(tx, winner, hash);
      }
      await work(tx, id);
      return this.result(tx, id, false);
    });
  }

  private async replay(tx: Tx, op: { id: number; requestHash: string }, hash: string) {
    if (op.requestHash !== hash) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_CONFLICT',
        message: 'Esta operação já foi registrada com outros dados. Recarregue o formulário para registrar uma nova operação.',
      });
    }
    return this.result(tx, op.id, true);
  }

  private async result(tx: Tx, operationId: number, replayed: boolean) {
    const [operation, movements] = await Promise.all([this.repo.operation(tx, operationId), this.repo.operationMovements(tx, operationId)]);
    return { ...operation, replayed, movements };
  }
}
