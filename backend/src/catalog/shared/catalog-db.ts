import { param } from '@prisma/orm-postgres/relational-core/expression';
import { db } from '../../prisma/db.js';
import type { Tx } from '../../prisma/db-types.js';

/**
 * Runs catalog work in ONE database transaction: either everything commits or
 * nothing does. Swappable in tests (savepoints inside an always-rolled-back
 * transaction).
 */
export abstract class CatalogDb {
  abstract run<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

export class PrismaCatalogDb extends CatalogDb {
  run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return db.transaction(fn);
  }
}

/** Raw statement with no rows. */
export function exec(tx: Tx, q: ReturnType<Tx['raw']['sql']>) {
  return tx.execute(q.affectedCount().build());
}

type NullableCodec = 'pg/text@1' | 'pg/int4@1' | 'pg/bool@1' | 'pg/numeric@1';

/** Raw SQL rejects bare nulls: a missing value is sent as a typed NULL parameter. */
export function opt<T extends string | number | boolean>(value: T | null | undefined, codecId: NullableCodec) {
  return value === null || value === undefined ? param(null, { codecId }) : value;
}

/** Number of rows touched by an UPDATE/INSERT executed with affectedCount(). */
export async function affected(p: Promise<{ readonly affectedRows: number }>): Promise<number> {
  return (await p).affectedRows;
}

/** Comma-separated int list for `= ANY(string_to_array(${csv}, ',')::int[])` (raw SQL does not take arrays). */
export function intCsv(ids: readonly number[]): string {
  return ids.map((n) => String(Math.trunc(n))).join(',');
}
