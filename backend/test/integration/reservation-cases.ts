/**
 * Database rules for RESERVE / RELEASE movements (20261221T0411): only the
 * reserved balance moves, by exactly the (signed) quantity, from mandatory
 * previous balances. Each negative case violates exactly one constraint.
 * Shared by the shadow-schema suite (runs before the migration is applied)
 * and the real-schema integrity suite.
 */
import { expect } from 'vitest';
import { createProduct, createVariant, exec, expectDbError, SQLSTATE, uid, type Tx } from './helpers';

export async function assertReservationRules(tx: Tx): Promise<void> {
  const v = await createVariant(tx, await createProduct(tx), { physical: 10 });
  const move = (type: 'RESERVE' | 'RELEASE', quantity: number, before: [number, number] | null, after: [number, number]) =>
    before
      ? exec(
          tx,
          tx.raw.sql`INSERT INTO "StockMovement"("variantId", type, quantity, reason, "physicalStockBefore", "reservedStockBefore", "physicalStockAfter", "reservedStockAfter")
            VALUES (${v}, ${type}, ${quantity}, ${uid('reason')}, ${before[0]}, ${before[1]}, ${after[0]}, ${after[1]})`,
        )
      : exec(
          tx,
          tx.raw.sql`INSERT INTO "StockMovement"("variantId", type, quantity, reason, "physicalStockAfter", "reservedStockAfter")
            VALUES (${v}, ${type}, ${quantity}, ${uid('reason')}, ${after[0]}, ${after[1]})`,
        );
  const refused = (constraint: string, action: () => Promise<unknown>) => expectDbError(tx, action, { sqlState: SQLSTATE.checkViolation, constraint });

  // Valid: physical stays 10, reserved moves by the quantity.
  await move('RESERVE', 3, [10, 0], [10, 3]);
  await move('RELEASE', -3, [10, 3], [10, 0]);
  await move('RESERVE', 10, [10, 0], [10, 10]); // up to the whole physical stock
  await move('RELEASE', -10, [10, 10], [10, 0]); // down to zero

  // Physical stock must not change.
  await refused('stock_movement_reservation_physical_unchanged', () => move('RESERVE', 3, [10, 0], [9, 3]));
  await refused('stock_movement_reservation_physical_unchanged', () => move('RELEASE', -3, [10, 3], [11, 0]));
  // Sign.
  await refused('stock_movement_reserve_positive', () => move('RESERVE', -3, [10, 3], [10, 0]));
  await refused('stock_movement_release_negative', () => move('RELEASE', 3, [10, 0], [10, 3]));
  // Reserved after = reserved before + quantity.
  await refused('stock_movement_reservation_reserved_delta', () => move('RESERVE', 3, [10, 0], [10, 2]));
  await refused('stock_movement_reservation_reserved_delta', () => move('RELEASE', -3, [10, 3], [10, 1]));
  // Reserve above physical; release above reserved (reserved would go negative).
  await refused('stock_movement_balance_valid', () => move('RESERVE', 11, [10, 0], [10, 11]));
  await refused('stock_movement_balance_valid', () => move('RELEASE', -4, [10, 3], [10, -1]));
  // Previous balances are mandatory.
  await refused('stock_movement_reservation_before_required', () => move('RESERVE', 2, null, [10, 2]));
  await refused('stock_movement_reservation_before_required', () => move('RELEASE', -2, null, [10, 0]));

  const [n] = await tx.query(
    tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement" WHERE "variantId" = ${v} AND type IN ('RESERVE', 'RELEASE')`.returnsRow({ n: 'pg/int4@1' }).build(),
  );
  expect(n!.n).toBe(4);
}
