import 'dotenv/config';
import { expect } from 'vitest';
import { db } from '../../src/prisma/db';

export { db };

/** Transaction context passed to `db.transaction(fn)`. */
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Allowed target. The suite refuses to run against anything else. */
export const EXPECTED = {
  hosts: ['localhost', '127.0.0.1', '::1'],
  database: 'loja_roupa',
  user: 'loja_roupa_app',
} as const;

/** Unique tag for every synthetic row created by this run. */
export const TAG = `itest_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

export const ROLLBACK = Symbol('itest-rollback');

class RollbackSignal extends Error {
  readonly signal = ROLLBACK;
  constructor(readonly value: unknown) {
    super('itest: forced rollback');
  }
}

/**
 * Runs `fn` inside a transaction that is ALWAYS rolled back:
 * the callback's result is carried out through a thrown signal, so
 * `db.transaction` never commits.
 */
export async function withRollback<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    await db.transaction(async (tx) => {
      const value = await fn(tx);
      throw new RollbackSignal(value);
    });
  } catch (e) {
    if (e instanceof RollbackSignal) return e.value as T;
    throw e;
  }
  throw new Error('itest: transaction committed unexpectedly');
}

type RawBuilder = ReturnType<Tx['raw']['sql']>;

/** Executes a raw statement without rows. */
export function exec(tx: Tx, q: RawBuilder) {
  return tx.execute(q.affectedCount().build());
}

/** Executes a raw statement that returns a single int `id` column. */
export async function insertId(tx: Tx, q: RawBuilder): Promise<number> {
  const rows = await tx.query(q.returnsRow({ id: 'pg/int4@1' }).build());
  const id = rows[0]?.id;
  if (typeof id !== 'number') throw new Error('itest: insert returned no id');
  return id;
}

export interface PgFailure {
  sqlState: string;
  constraint?: string;
}

/** Extracts SQLSTATE and constraint name from a Prisma 8 SqlQueryError. */
export function pgFailure(e: unknown): PgFailure | undefined {
  const err = e as { sqlState?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  const sqlState = err?.sqlState ?? err?.cause?.code;
  if (!sqlState) return undefined;
  return { sqlState, constraint: err?.constraint ?? err?.cause?.constraint };
}

export const SQLSTATE = {
  uniqueViolation: '23505',
  foreignKeyViolation: '23503',
  checkViolation: '23514',
  insufficientPrivilege: '42501',
} as const;

/**
 * Runs `action` inside a SAVEPOINT and asserts it fails with exactly the
 * expected SQLSTATE (and constraint, matched by its base name: Prisma adds a
 * hash suffix). The savepoint is rolled back, so the outer transaction stays
 * usable. Any other error — or no error — fails the assertion.
 */
export async function expectDbError(
  tx: Tx,
  action: () => Promise<unknown>,
  expected: { sqlState: string; constraint?: string },
): Promise<PgFailure> {
  await exec(tx, tx.raw.sql`SAVEPOINT itest_sp`);
  let caught: unknown;
  let succeeded = false;
  try {
    await action();
    succeeded = true;
  } catch (e) {
    caught = e;
  }
  await exec(tx, tx.raw.sql`ROLLBACK TO SAVEPOINT itest_sp`);
  await exec(tx, tx.raw.sql`RELEASE SAVEPOINT itest_sp`);

  expect(succeeded, `expected ${expected.sqlState} ${expected.constraint ?? ''}, but statement succeeded`).toBe(false);
  const failure = pgFailure(caught);
  expect(failure, `expected a PostgreSQL error, got: ${String((caught as Error)?.message ?? caught)}`).toBeDefined();
  expect(failure!.sqlState).toBe(expected.sqlState);
  if (expected.constraint) {
    expect(failure!.constraint ?? '').toMatch(new RegExp(`^${expected.constraint}(_[0-9a-f]{8})?$`));
  }
  return failure!;
}

// ---------------------------------------------------------------------------
// Synthetic fixtures (always inside a rolled-back transaction)
// ---------------------------------------------------------------------------

let seq = 0;
export const uid = (p: string) => `${TAG}_${p}_${++seq}`;

export function createUser(tx: Tx) {
  const login = uid('user');
  return insertId(tx, tx.raw.sql`INSERT INTO "User"(login, name, "passwordHash") VALUES (${login}, ${'Usuário Teste'}, ${'not-a-real-hash'}) RETURNING id`);
}

export function createProduct(tx: Tx) {
  return insertId(tx, tx.raw.sql`INSERT INTO "Product"(name, "salePrice") VALUES (${uid('product')}, ${'99.90'}) RETURNING id`);
}

export function createVariant(
  tx: Tx,
  productId: number,
  o: { sku?: string; color?: string; size?: string; physical?: number; reserved?: number } = {},
) {
  return insertId(
    tx,
    tx.raw.sql`INSERT INTO "ProductVariant"("productId", color, size, sku, "costPrice", "physicalStock", "reservedStock")
      VALUES (${productId}, ${o.color ?? 'Azul'}, ${o.size ?? 'M'}, ${o.sku ?? uid('sku')}, ${'40.00'}, ${o.physical ?? 10}, ${o.reserved ?? 0}) RETURNING id`,
  );
}

/** Anonymous in-store (PDV) order: no customer name/phone, pickup. */
export function createPdvOrder(tx: Tx) {
  return insertId(
    tx,
    tx.raw.sql`INSERT INTO "Order"(channel, "idempotencyKey", subtotal, total) VALUES (${'PDV'}, ${uid('order')}, ${'100.00'}, ${'100.00'}) RETURNING id`,
  );
}

/** Application tables of the contract (contract.prisma). T02 checks the database has exactly these. */
export const EXPECTED_TABLES = [
  'CashMovement',
  'CashSession',
  'Category',
  'Customer',
  'DeliveryZone',
  'KitComponent',
  'Order',
  'OrderItem',
  'OrderItemVariant',
  'Payment',
  'PosDiscountAuthorization',
  'PosHeldSale',
  'PrintJob',
  'Product',
  'ProductCategory',
  'ProductImage',
  'ProductVariant',
  'StockMovement',
  'StockOperation',
  'StockReservation',
  'User',
] as const;

/** Raw SQL from a trusted string (only whitelisted identifiers from EXPECTED_TABLES are interpolated). */
function trustedSql(sql: string) {
  return db.raw.sql(Object.assign([sql], { raw: [sql] }) as unknown as TemplateStringsArray);
}

/** Expected tables that exist right now (StockOperation is absent until 20261221T0335_stock_management is applied). */
export async function existingExpectedTables(): Promise<string[]> {
  const rows = await db.query(
    db.raw.sql`SELECT table_name::text AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
      .returnsRow({ name: 'pg/text@1' })
      .build(),
  );
  const present = new Set(rows.map((r) => r.name));
  return EXPECTED_TABLES.filter((t) => present.has(t));
}

/**
 * Row count of every expected table (read-only), used as rollback evidence.
 * A table that does not exist yet is reported as null (never silently left
 * out); only non-null entries are real verifications (see verifiedTables).
 */
export async function tableCounts(): Promise<Record<string, number | null>> {
  const existing = new Set(await existingExpectedTables());
  const cols = EXPECTED_TABLES.map((t) => (existing.has(t) ? `(SELECT count(*) FROM "public"."${t}")::int AS "${t}"` : `NULL::int AS "${t}"`)).join(', ');
  const codecs = Object.fromEntries(EXPECTED_TABLES.map((t) => [t, 'pg/int4@1' as const]));
  const rows = await db.query(trustedSql(`SELECT ${cols}`).returnsRow(codecs).build());
  return { ...(rows[0] as Record<string, number | null>) };
}

/** Tables whose row count was actually read in a tableCounts() result. */
export function verifiedTables(counts: Record<string, number | null>): string[] {
  return EXPECTED_TABLES.filter((t) => counts[t] !== null && counts[t] !== undefined);
}

/** Counts rows left behind by this run's TAG (must be 0 after the suite). */
export async function leftoverRows(): Promise<number> {
  const like = `${TAG}%`;
  const rows = await db.query(
    db.raw.sql`SELECT (
        (SELECT count(*) FROM "User" WHERE login LIKE ${like})
      + (SELECT count(*) FROM "Product" WHERE name LIKE ${like})
      + (SELECT count(*) FROM "ProductVariant" WHERE sku LIKE ${like})
      + (SELECT count(*) FROM "Category" WHERE name LIKE ${like})
      + (SELECT count(*) FROM "Order" WHERE "idempotencyKey" LIKE ${like})
      + (SELECT count(*) FROM "Payment" WHERE "idempotencyKey" LIKE ${like})
      + (SELECT count(*) FROM "StockMovement" WHERE reason LIKE ${like})
    )::int AS n`
      .returnsRow({ n: 'pg/int4@1' })
      .build(),
  );
  let n = rows[0]!.n;
  if ((await existingExpectedTables()).includes('StockOperation')) {
    const ops = await db.query(
      db.raw.sql`SELECT count(*)::int AS n FROM "StockOperation" WHERE "idempotencyKey" LIKE ${like} OR reason LIKE ${like}`.returnsRow({ n: 'pg/int4@1' }).build(),
    );
    n += ops[0]!.n;
  }
  const existing = await existingExpectedTables();
  if (existing.includes('CashSession')) {
    const cash = await db.query(
      db.raw.sql`SELECT count(*)::int AS n FROM "CashSession" WHERE "openKey" LIKE ${like} OR "openingNote" LIKE ${like} OR "closingNote" LIKE ${like}`.returnsRow({ n: 'pg/int4@1' }).build(),
    );
    n += cash[0]!.n;
  }
  if (existing.includes('CashMovement')) {
    const moves = await db.query(
      db.raw.sql`SELECT count(*)::int AS n FROM "CashMovement" WHERE "idempotencyKey" LIKE ${like} OR reason LIKE ${like}`.returnsRow({ n: 'pg/int4@1' }).build(),
    );
    n += moves[0]!.n;
  }
  if (existing.includes('PosDiscountAuthorization')) {
    const auths = await db.query(
      db.raw.sql`SELECT count(*)::int AS n FROM "PosDiscountAuthorization" WHERE "discountReason" LIKE ${like}`.returnsRow({ n: 'pg/int4@1' }).build(),
    );
    n += auths[0]!.n;
  }
  return n;
}
