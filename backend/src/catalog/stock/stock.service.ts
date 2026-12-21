import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Tx } from '../../prisma/db-types.js';
import { rethrowCatalogDbError } from '../shared/db-errors.js';

/**
 * INITIAL: initial stock at product registration (at most one per variant,
 * enforced by a unique index). PURCHASE (restock) and ADJUSTMENT (inventory)
 * are reserved for the stock module (task 07).
 */
export type StockEntryType = 'INITIAL' | 'PURCHASE' | 'ADJUSTMENT' | 'RETURN';

export interface StockEntry {
  variantId: number;
  quantity: number;
  type: StockEntryType;
  reason: string;
  userId: number;
}

/**
 * Reusable stock entry (positive movement). Runs inside the caller's
 * transaction: the balance update and its StockMovement are atomic, and the
 * movement records the balances after the change. reservedStock is never
 * touched here. Reservations, sales, adjustments and returns: task 07.
 */
@Injectable()
export class StockService {
  async registerEntry(tx: Tx, entry: StockEntry): Promise<{ physicalStock: number; reservedStock: number }> {
    if (!Number.isSafeInteger(entry.quantity) || entry.quantity <= 0) {
      throw new BadRequestException({ code: 'INVALID_STOCK_QUANTITY', message: 'A entrada de estoque deve ser um número inteiro positivo.' });
    }
    const rows = await tx.query(
      tx.raw.sql`UPDATE "ProductVariant"
          SET "physicalStock" = "physicalStock" + ${entry.quantity}, "updatedAt" = now()
        WHERE id = ${entry.variantId}
        RETURNING "physicalStock", "reservedStock"`
        .returnsRow({ physicalStock: 'pg/int4@1', reservedStock: 'pg/int4@1' })
        .build(),
    );
    const after = rows[0];
    if (!after) throw new NotFoundException('Variação não encontrada.');
    try {
      await tx.execute(
        tx.raw.sql`INSERT INTO "StockMovement"(type, quantity, "physicalStockAfter", "reservedStockAfter", reason, "variantId", "userId")
          VALUES (${entry.type}, ${entry.quantity}, ${after.physicalStock}, ${after.reservedStock}, ${entry.reason}, ${entry.variantId}, ${entry.userId})`
          .affectedCount()
          .build(),
      );
    } catch (e) {
      // e.g. a second INITIAL entry for the same variant: the whole transaction is undone.
      rethrowCatalogDbError(e);
    }
    return { physicalStock: after.physicalStock, reservedStock: after.reservedStock };
  }
}
