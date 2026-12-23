/**
 * Sprint 01 — Task 03.6: PostgreSQL integration & integrity tests.
 *
 * - Runs only against localhost / loja_roupa / loja_roupa_app (guard below).
 * - Every test runs inside `withRollback`, which never commits.
 * - Expected failures run inside a SAVEPOINT and must match the exact
 *   SQLSTATE and constraint; any other error fails the test.
 * - Only synthetic data tagged with TAG is created; nothing is deleted,
 *   truncated or dropped.
 */
import { readFileSync } from 'node:fs';
import { opt } from '../../src/catalog/shared/catalog-db';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createPdvOrder,
  createProduct,
  createUser,
  createVariant,
  db,
  EXPECTED,
  EXPECTED_TABLES,
  exec,
  expectDbError,
  insertId,
  leftoverRows,
  SQLSTATE,
  TAG,
  tableCounts,
  uid,
  verifiedTables,
  withRollback,
} from './helpers';
import { LATEST_MIGRATION, migrationState, tablesCreatedBy, type MigrationState } from './migration-state';
import { assertReservationRules } from './reservation-cases';

const { checkViolation, uniqueViolation, foreignKeyViolation, insufficientPrivilege } = SQLSTATE;

let countsBefore: Record<string, number | null>;
const STOCK_MANAGEMENT = '20261221T0335_stock_management';
const RESERVATION_INTEGRITY = '20261221T0411_stock_reservation_integrity';
const CASH_SESSIONS = '20261221T1858_pos_cash_sessions';
/** Migration state of the connected database, from the migrations' schema postchecks. */
let state: MigrationState;
/** StockOperation + new StockMovement columns (stock_management) present. */
let stockSchema = false;
const requires = (m: string) => `requer a migration ${m} aplicada`;

beforeAll(async () => {
  // Safety guard: refuse to run anywhere but the local app database.
  const url = new URL(process.env['DATABASE_URL'] ?? 'invalid://');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  expect(EXPECTED.hosts as readonly string[], 'DATABASE_URL host must be local').toContain(host);
  expect(url.pathname.replace(/^\//, '')).toBe(EXPECTED.database);
  expect(decodeURIComponent(url.username)).toBe(EXPECTED.user);

  const [who] = await db.query(
    db.raw.sql`SELECT current_user::text AS "user", current_database()::text AS "database", (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser`
      .returnsRow({ user: 'pg/text@1', database: 'pg/text@1', superuser: 'pg/bool@1' })
      .build(),
  );
  expect(who!.user).toBe(EXPECTED.user);
  expect(who!.database).toBe(EXPECTED.database);
  expect(who!.superuser).toBe(false);

  state = await migrationState(db);
  stockSchema = state.isApplied(STOCK_MANAGEMENT);
  if (!state.allApplied) console.info(`[itest] migrations pendentes: ${state.pending.join(', ')} (aplicada até: ${state.head ?? 'nenhuma'}); testes dependentes são ignorados`);
  countsBefore = await tableCounts();
});

afterAll(async () => {
  try {
    // Rollback evidence: no tagged rows survive, and no table changed size.
    expect(await leftoverRows()).toBe(0);
    expect(await tableCounts()).toEqual(countsBefore);
    const verified = verifiedTables(countsBefore);
    const absent = EXPECTED_TABLES.filter((t) => !verified.includes(t));
    console.info(
      `[itest] rollback evidence OK — tag ${TAG}: 0 leftover rows; row counts unchanged in ${verified.length} existing tables` +
        (absent.length ? ` (not verified, absent until migrated: ${absent.join(', ')})` : ' (all expected tables)'),
    );
  } finally {
    await db.close();
  }
});

describe('PostgreSQL integrity (loja_roupa)', () => {
  it('T01 - conecta pelo Prisma (ORM e raw) com o usuário da aplicação', async () => {
    const result = await withRollback(async (tx) => {
      const [row] = await tx.query(
        tx.raw.sql`SELECT current_user::text AS u, 1::int AS one`.returnsRow({ u: 'pg/text@1', one: 'pg/int4@1' }).build(),
      );
      const categories = await tx.orm.public.Category.limit(1).all();
      return { row, isArray: Array.isArray(categories) };
    });
    expect(result.row).toEqual({ u: EXPECTED.user, one: 1 });
    expect(result.isArray).toBe(true);
  });

  const publicTables = () =>
    withRollback(async (tx) =>
      tx
        .query(
          tx.raw.sql`SELECT table_name::text AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`
            .returnsRow({ name: 'pg/text@1' })
            .build(),
        )
        .toArray(),
    );

  it('T02 - existem exatamente as 20 tabelas esperadas no schema public', async (ctx) => {
    if (!state.allApplied) return ctx.skip(requires(LATEST_MIGRATION));
    const rows = await publicTables();
    expect(EXPECTED_TABLES).toHaveLength(20);
    expect(rows.map((r) => r.name).sort()).toEqual([...EXPECTED_TABLES].sort());
  });

  it('T02a - lista esperada é exatamente a lista de tabelas do contrato', () => {
    const contract = JSON.parse(readFileSync(resolve(process.cwd(), 'src/prisma/contract.json'), 'utf8')) as {
      storage: { namespaces: { public: { entries: { table: Record<string, unknown> } } } };
    };
    expect(Object.keys(contract.storage.namespaces.public.entries.table).sort()).toEqual([...EXPECTED_TABLES].sort());
  });

  it('T02b - com migrations pendentes, faltam exatamente as tabelas que elas criam', async (ctx) => {
    if (state.allApplied) return ctx.skip('nenhuma migration pendente: coberto por T02');
    const missing = new Set(state.pending.flatMap(tablesCreatedBy));
    const rows = await publicTables();
    expect(rows.map((r) => r.name).sort()).toEqual(EXPECTED_TABLES.filter((t) => !missing.has(t)).sort());
  });

  it('T03 - impede SKU duplicado', async () => {
    await withRollback(async (tx) => {
      const p1 = await createProduct(tx);
      const p2 = await createProduct(tx);
      const sku = uid('dupsku');
      await createVariant(tx, p1, { sku });
      await expectDbError(tx, () => createVariant(tx, p2, { sku, color: 'Preto' }), {
        sqlState: uniqueViolation,
        constraint: 'ProductVariant_sku_key',
      });
    });
  });

  it('T04 - impede produto + cor + tamanho duplicados', async () => {
    await withRollback(async (tx) => {
      const p = await createProduct(tx);
      await createVariant(tx, p, { color: 'Azul', size: 'G' });
      await expectDbError(tx, () => createVariant(tx, p, { color: 'Azul', size: 'G' }), {
        sqlState: uniqueViolation,
        constraint: 'ProductVariant_productId_color_size_key',
      });
      // Control: another size of the same color is allowed.
      await createVariant(tx, p, { color: 'Azul', size: 'GG' });
    });
  });

  it('T05 - impede estoque físico negativo (INSERT e UPDATE)', async () => {
    await withRollback(async (tx) => {
      const p = await createProduct(tx);
      await expectDbError(tx, () => createVariant(tx, p, { physical: -1, reserved: 0 }), {
        sqlState: checkViolation,
        constraint: 'variant_physical_non_negative',
      });
      const v = await createVariant(tx, p, { physical: 3 });
      await expectDbError(tx, () => exec(tx, tx.raw.sql`UPDATE "ProductVariant" SET "physicalStock" = -1 WHERE id = ${v}`), {
        sqlState: checkViolation,
        constraint: 'variant_physical_non_negative',
      });
    });
  });

  it('T06 - impede estoque reservado negativo', async () => {
    await withRollback(async (tx) => {
      const p = await createProduct(tx);
      await expectDbError(tx, () => createVariant(tx, p, { physical: 5, reserved: -1 }), {
        sqlState: checkViolation,
        constraint: 'variant_reserved_non_negative',
      });
    });
  });

  it('T07 - impede reserva superior ao estoque físico', async () => {
    await withRollback(async (tx) => {
      const p = await createProduct(tx);
      await expectDbError(tx, () => createVariant(tx, p, { physical: 5, reserved: 6 }), {
        sqlState: checkViolation,
        constraint: 'variant_reserved_le_physical',
      });
      const v = await createVariant(tx, p, { physical: 5, reserved: 5 }); // limit is allowed
      await expectDbError(tx, () => exec(tx, tx.raw.sql`UPDATE "ProductVariant" SET "reservedStock" = 6 WHERE id = ${v}`), {
        sqlState: checkViolation,
        constraint: 'variant_reserved_le_physical',
      });
    });
  });

  it('T08 - impede pagamento com valor zero ou negativo', async () => {
    await withRollback(async (tx) => {
      const o = await createPdvOrder(tx);
      for (const amount of ['0.00', '-10.00']) {
        await expectDbError(
          tx,
          () => exec(tx, tx.raw.sql`INSERT INTO "Payment"("orderId", method, amount, "idempotencyKey") VALUES (${o}, ${'PIX'}, ${amount}, ${uid('pay')})`),
          { sqlState: checkViolation, constraint: 'payment_amount_positive' },
        );
      }
      await exec(tx, tx.raw.sql`INSERT INTO "Payment"("orderId", method, amount, "idempotencyKey") VALUES (${o}, ${'PIX'}, ${'0.01'}, ${uid('pay')})`);
    });
  });

  it('T09 - impede troco inconsistente', async () => {
    await withRollback(async (tx) => {
      const o = await createPdvOrder(tx);
      const pay = (method: string, amount: string, received: string | null, change: string) =>
        received === null
          ? exec(tx, tx.raw.sql`INSERT INTO "Payment"("orderId", method, amount, "receivedAmount", "changeAmount", "idempotencyKey") VALUES (${o}, ${method}, ${amount}, NULL, ${change}, ${uid('pay')})`)
          : exec(tx, tx.raw.sql`INSERT INTO "Payment"("orderId", method, amount, "receivedAmount", "changeAmount", "idempotencyKey") VALUES (${o}, ${method}, ${amount}, ${received}, ${change}, ${uid('pay')})`);
      const expected = { sqlState: checkViolation, constraint: 'payment_cash_change' };

      await expectDbError(tx, () => pay('CASH', '30.00', '50.00', '10.00'), expected); // wrong change
      await expectDbError(tx, () => pay('CASH', '30.00', '20.00', '0.00'), expected); // received < amount
      await expectDbError(tx, () => pay('CASH', '30.00', null, '0.00'), expected); // cash without received
      await expectDbError(tx, () => pay('PIX', '30.00', null, '5.00'), expected); // change outside cash
      await pay('CASH', '30.00', '50.00', '20.00'); // control
    });
  });

  it('T10 - impede parcelamento fora do crédito', async () => {
    await withRollback(async (tx) => {
      const o = await createPdvOrder(tx);
      const pay = (method: string, installments: number) =>
        exec(tx, tx.raw.sql`INSERT INTO "Payment"("orderId", method, amount, installments, "idempotencyKey") VALUES (${o}, ${method}, ${'90.00'}, ${installments}, ${uid('pay')})`);
      const expected = { sqlState: checkViolation, constraint: 'payment_installments' };

      await expectDbError(tx, () => pay('PIX', 3), expected);
      await expectDbError(tx, () => pay('DEBIT', 2), expected);
      await expectDbError(tx, () => pay('CREDIT', 0), expected);
      await pay('CREDIT', 3); // control
    });
  });

  it('T11 - impede reserva ativa duplicada por pedido e SKU', async () => {
    await withRollback(async (tx) => {
      const o = await createPdvOrder(tx);
      const v = await createVariant(tx, await createProduct(tx));
      const reserve = (status: string) =>
        exec(tx, tx.raw.sql`INSERT INTO "StockReservation"("orderId", "variantId", quantity, status) VALUES (${o}, ${v}, ${1}, ${status})`);

      await reserve('RELEASED');
      await reserve('ACTIVE'); // a released one does not block a new active one
      await expectDbError(tx, () => reserve('ACTIVE'), {
        sqlState: uniqueViolation,
        constraint: 'stock_reservation_single_active',
      });
    });
  });

  it('T12 - impede impressão original duplicada', async () => {
    await withRollback(async (tx) => {
      const o = await createPdvOrder(tx);
      const job = (type: string) => exec(tx, tx.raw.sql`INSERT INTO "PrintJob"("orderId", type) VALUES (${o}, ${type})`);

      await job('ORIGINAL');
      await job('REPRINT'); // reprints are allowed
      await expectDbError(tx, () => job('ORIGINAL'), {
        sqlState: uniqueViolation,
        constraint: 'print_job_single_original',
      });
    });
  });

  it('T13 - impede imagem principal duplicada', async () => {
    await withRollback(async (tx) => {
      const p = await createProduct(tx);
      const image = (position: number, isMain: boolean) =>
        exec(tx, tx.raw.sql`INSERT INTO "ProductImage"("productId", url, position, "isMain") VALUES (${p}, ${'https://example.invalid/img.jpg'}, ${position}, ${isMain})`);

      await image(0, true);
      await image(1, false);
      await expectDbError(tx, () => image(2, true), {
        sqlState: uniqueViolation,
        constraint: 'product_image_single_main',
      });
    });
  });

  it('T14 - impede relacionamentos com IDs inexistentes', async () => {
    await withRollback(async (tx) => {
      const missing = -1; // SERIAL ids are never negative
      const o = await createPdvOrder(tx);

      await expectDbError(tx, () => createVariant(tx, missing), {
        sqlState: foreignKeyViolation,
        constraint: 'ProductVariant_productId_fkey',
      });
      await expectDbError(
        tx,
        () => exec(tx, tx.raw.sql`INSERT INTO "Order"(channel, "idempotencyKey", subtotal, total, "sellerId") VALUES (${'PDV'}, ${uid('order')}, ${'1.00'}, ${'1.00'}, ${missing})`),
        { sqlState: foreignKeyViolation, constraint: 'Order_sellerId_fkey' },
      );
      await expectDbError(
        tx,
        () => exec(tx, tx.raw.sql`INSERT INTO "Payment"("orderId", method, amount, "idempotencyKey") VALUES (${missing}, ${'PIX'}, ${'1.00'}, ${uid('pay')})`),
        { sqlState: foreignKeyViolation, constraint: 'Payment_orderId_fkey' },
      );
      await expectDbError(
        tx,
        () => exec(tx, tx.raw.sql`INSERT INTO "StockReservation"("orderId", "variantId", quantity) VALUES (${o}, ${missing}, ${1})`),
        { sqlState: foreignKeyViolation, constraint: 'StockReservation_variantId_fkey' },
      );
      await expectDbError(
        tx,
        () => exec(tx, tx.raw.sql`INSERT INTO "ProductCategory"("productId", "categoryId") VALUES (${missing}, ${missing})`),
        { sqlState: foreignKeyViolation, constraint: 'ProductCategory_(productId|categoryId)_fkey' },
      );
    });
  });

  it('T15 - impede pedido remoto sem nome ou telefone', async () => {
    await withRollback(async (tx) => {
      const remote = (channel: string, name: string | null, phone: string | null) =>
        exec(
          tx,
          name === null
            ? tx.raw.sql`INSERT INTO "Order"(channel, "idempotencyKey", subtotal, total, "customerPhone") VALUES (${channel}, ${uid('order')}, ${'1.00'}, ${'1.00'}, ${phone ?? ''})`
            : phone === null
              ? tx.raw.sql`INSERT INTO "Order"(channel, "idempotencyKey", subtotal, total, "customerName") VALUES (${channel}, ${uid('order')}, ${'1.00'}, ${'1.00'}, ${name})`
              : tx.raw.sql`INSERT INTO "Order"(channel, "idempotencyKey", subtotal, total, "customerName", "customerPhone") VALUES (${channel}, ${uid('order')}, ${'1.00'}, ${'1.00'}, ${name}, ${phone})`,
        );
      const expected = { sqlState: checkViolation, constraint: 'order_remote_requires_buyer_contact' };

      await expectDbError(tx, () => remote('SITE', null, '11999990000'), expected); // no name
      await expectDbError(tx, () => remote('WHATSAPP', 'Cliente Teste', null), expected); // no phone
      await expectDbError(tx, () => remote('SITE', '   ', '11999990000'), expected); // blank name
      await remote('WHATSAPP', 'Cliente Teste', '11999990000'); // control
    });
  });

  it('T16 - permite venda presencial (PDV) anônima', async () => {
    const order = await withRollback(async (tx) => {
      const id = await createPdvOrder(tx);
      const [row] = await tx.query(
        tx.raw.sql`SELECT "customerName" IS NULL AND "customerPhone" IS NULL AND "customerId" IS NULL AS anonymous, "deliveryMethod"::text AS method FROM "Order" WHERE id = ${id}`
          .returnsRow({ anonymous: 'pg/bool@1', method: 'pg/text@1' })
          .build(),
      );
      return row;
    });
    expect(order).toEqual({ anonymous: true, method: 'PICKUP' });
  });

  it('T17 - impede frete grátis com valor NULL', async () => {
    await withRollback(async (tx) => {
      const delivery = (fee: string | null) =>
        exec(
          tx,
          fee === null
            ? tx.raw.sql`INSERT INTO "Order"(channel, "idempotencyKey", subtotal, total, "customerName", "customerPhone", "deliveryMethod", "deliveryFeeStatus", "deliveryFee", "deliveryStreet", "deliveryNumber", "deliveryNeighborhood", "deliveryCity", "deliveryState")
                VALUES (${'WHATSAPP'}, ${uid('order')}, ${'1.00'}, ${'1.00'}, ${'Cliente Teste'}, ${'11999990000'}, ${'DELIVERY'}, ${'FREE'}, NULL, ${'Rua A'}, ${'10'}, ${'Centro'}, ${'São Paulo'}, ${'SP'})`
            : tx.raw.sql`INSERT INTO "Order"(channel, "idempotencyKey", subtotal, total, "customerName", "customerPhone", "deliveryMethod", "deliveryFeeStatus", "deliveryFee", "deliveryStreet", "deliveryNumber", "deliveryNeighborhood", "deliveryCity", "deliveryState")
                VALUES (${'WHATSAPP'}, ${uid('order')}, ${'1.00'}, ${'1.00'}, ${'Cliente Teste'}, ${'11999990000'}, ${'DELIVERY'}, ${'FREE'}, ${fee}, ${'Rua A'}, ${'10'}, ${'Centro'}, ${'São Paulo'}, ${'SP'})`,
        );
      const expected = { sqlState: checkViolation, constraint: 'order_delivery_fee_status' };

      await expectDbError(tx, () => delivery(null), expected);
      await expectDbError(tx, () => delivery('5.00'), expected); // free must be 0
      await delivery('0.00'); // control
    });
  });

  it('T18 - impede atualização e exclusão do histórico StockMovement', async () => {
    await withRollback(async (tx) => {
      const v = await createVariant(tx, await createProduct(tx), { physical: 10 });
      // With the new schema a PURCHASE must carry the acquisition cost and consistent before/after balances.
      const movement = stockSchema
        ? await insertId(
            tx,
            tx.raw.sql`INSERT INTO "StockMovement"("variantId", type, quantity, reason, "physicalStockBefore", "reservedStockBefore", "physicalStockAfter", "reservedStockAfter", "unitCost", "averageCostBefore", "averageCostAfter")
              VALUES (${v}, ${'PURCHASE'}, ${10}, ${uid('reason')}, ${0}, ${0}, ${10}, ${0}, ${'40.00'}, ${'40.00'}, ${'40.00'}) RETURNING id`,
          )
        : await insertId(
            tx,
            tx.raw.sql`INSERT INTO "StockMovement"("variantId", type, quantity, reason, "physicalStockAfter", "reservedStockAfter") VALUES (${v}, ${'PURCHASE'}, ${10}, ${uid('reason')}, ${10}, ${0}) RETURNING id`,
          );
      const [priv] = await tx.query(
        tx.raw.sql`SELECT has_table_privilege('"public"."StockMovement"', 'UPDATE') AS can_update, has_table_privilege('"public"."StockMovement"', 'DELETE') AS can_delete, has_table_privilege('"public"."StockMovement"', 'INSERT') AS can_insert`
          .returnsRow({ can_update: 'pg/bool@1', can_delete: 'pg/bool@1', can_insert: 'pg/bool@1' })
          .build(),
      );
      expect(priv).toEqual({ can_update: false, can_delete: false, can_insert: true });

      await expectDbError(tx, () => exec(tx, tx.raw.sql`UPDATE "StockMovement" SET quantity = 99 WHERE id = ${movement}`), {
        sqlState: insufficientPrivilege,
      });
      await expectDbError(tx, () => exec(tx, tx.raw.sql`DELETE FROM "StockMovement" WHERE id = ${movement}`), {
        sqlState: insufficientPrivilege,
      });
      if (stockSchema) {
        // The fixture above is not accidentally valid: a PURCHASE without cost is refused.
        await expectDbError(
          tx,
          () =>
            exec(
              tx,
              tx.raw.sql`INSERT INTO "StockMovement"("variantId", type, quantity, reason, "physicalStockBefore", "reservedStockBefore", "physicalStockAfter", "reservedStockAfter") VALUES (${v}, ${'PURCHASE'}, ${5}, ${uid('reason')}, ${10}, ${0}, ${15}, ${0})`,
            ),
          { sqlState: checkViolation, constraint: 'stock_movement_purchase_cost_required' },
        );
      }
    });
  });

  it('T19 - reserva expira por padrão em 30 minutos', async () => {
    const r = await withRollback(async (tx) => {
      const o = await createPdvOrder(tx);
      const v = await createVariant(tx, await createProduct(tx));
      const id = await insertId(tx, tx.raw.sql`INSERT INTO "StockReservation"("orderId", "variantId", quantity) VALUES (${o}, ${v}, ${1}) RETURNING id`);
      const [row] = await tx.query(
        tx.raw.sql`SELECT EXTRACT(EPOCH FROM ("expiresAt" - "createdAt"))::int AS seconds, status::text AS status FROM "StockReservation" WHERE id = ${id}`
          .returnsRow({ seconds: 'pg/int4@1', status: 'pg/text@1' })
          .build(),
      );
      return row;
    });
    expect(r).toEqual({ seconds: 30 * 60, status: 'ACTIVE' });
  });

  it('T20 - updatedAt é atualizado pelo Prisma ORM (e não pelo banco)', async () => {
    const r = await withRollback(async (tx) => {
      const created = await tx.orm.public.Category.create({ name: uid('cat') });
      await new Promise((res) => setTimeout(res, 25));
      const updated = await tx.orm.public.Category.where({ id: created.id }).update({ name: uid('cat2') });

      // A raw UPDATE bypasses the ORM: no trigger exists, so updatedAt must not move.
      await exec(tx, tx.raw.sql`UPDATE "Category" SET active = false WHERE id = ${created.id}`);
      const [afterRaw] = await tx.query(
        tx.raw.sql`SELECT ("updatedAt" = ${updated!.updatedAt.toISOString()}::timestamptz) AS same FROM "Category" WHERE id = ${created.id}`
          .returnsRow({ same: 'pg/bool@1' })
          .build(),
      );
      return { created, updated: updated!, rawKeptUpdatedAt: afterRaw!.same };
    });
    expect(r.updated.createdAt.getTime()).toBe(r.created.createdAt.getTime());
    expect(r.updated.updatedAt.getTime()).toBeGreaterThan(r.created.updatedAt.getTime());
    expect(r.rawKeptUpdatedAt).toBe(true);
  });

  it('T21 - StockOperation: SELECT e INSERT permitidos; UPDATE e DELETE proibidos', async (ctx) => {
    if (!stockSchema) return ctx.skip(requires(STOCK_MANAGEMENT));
    await withRollback(async (tx) => {
      const [priv] = await tx.query(
        tx.raw.sql`SELECT has_table_privilege('"public"."StockOperation"', 'SELECT') AS can_select, has_table_privilege('"public"."StockOperation"', 'INSERT') AS can_insert, has_table_privilege('"public"."StockOperation"', 'UPDATE') AS can_update, has_table_privilege('"public"."StockOperation"', 'DELETE') AS can_delete, has_sequence_privilege('"public"."StockOperation_id_seq"', 'USAGE') AS seq_usage`
          .returnsRow({ can_select: 'pg/bool@1', can_insert: 'pg/bool@1', can_update: 'pg/bool@1', can_delete: 'pg/bool@1', seq_usage: 'pg/bool@1' })
          .build(),
      );
      expect(priv).toEqual({ can_select: true, can_insert: true, can_update: false, can_delete: false, seq_usage: true });

      const user = await createUser(tx);
      const key = uid('opkey');
      const op = await insertId(
        tx,
        tx.raw.sql`INSERT INTO "StockOperation"(kind, "idempotencyKey", "requestHash", reason, "userId") VALUES (${'PURCHASE'}, ${key}, ${'a'.repeat(64)}, ${uid('reason')}, ${user}) RETURNING id`,
      );
      const [read] = await tx.query(
        tx.raw.sql`SELECT "idempotencyKey" AS k FROM "StockOperation" WHERE id = ${op}`.returnsRow({ k: 'pg/text@1' }).build(),
      );
      expect(read!.k).toBe(key);

      await expectDbError(tx, () => exec(tx, tx.raw.sql`UPDATE "StockOperation" SET reason = ${uid('reason')} WHERE id = ${op}`), {
        sqlState: insufficientPrivilege,
      });
      await expectDbError(tx, () => exec(tx, tx.raw.sql`DELETE FROM "StockOperation" WHERE id = ${op}`), { sqlState: insufficientPrivilege });
      await expectDbError(
        tx,
        () =>
          exec(
            tx,
            tx.raw.sql`INSERT INTO "StockOperation"(kind, "idempotencyKey", "requestHash", reason, "userId") VALUES (${'PURCHASE'}, ${key}, ${'b'.repeat(64)}, ${uid('reason')}, ${user})`,
          ),
        { sqlState: uniqueViolation, constraint: 'StockOperation_idempotencyKey_key' },
      );
    });
  });

  it('T22 - RESERVE e RELEASE: físico inalterado, sinal, diferença do reservado e saldos anteriores', async (ctx) => {
    if (!state.isApplied(RESERVATION_INTEGRITY)) return ctx.skip(requires(RESERVATION_INTEGRITY));
    await withRollback(async (tx) => {
      await assertReservationRules(tx);
      // The RESERVE/RELEASE exemption from stock_movement_physical_delta stays specific to them.
      const v = await createVariant(tx, await createProduct(tx), { physical: 10 });
      await expectDbError(
        tx,
        () =>
          exec(
            tx,
            tx.raw.sql`INSERT INTO "StockMovement"("variantId", type, quantity, reason, "physicalStockBefore", "reservedStockBefore", "physicalStockAfter", "reservedStockAfter") VALUES (${v}, ${'ADJUSTMENT'}, ${3}, ${uid('reason')}, ${10}, ${0}, ${10}, ${0})`,
          ),
        { sqlState: checkViolation, constraint: 'stock_movement_physical_delta' },
      );
    });
  });
  it('T19 - caixa: um único aberto, contas do fechamento, sessão encerrada imutável e histórico só de inserção', async (ctx) => {
    if (!state.isApplied(CASH_SESSIONS)) return ctx.skip(requires(CASH_SESSIONS));
    await withRollback(async (tx) => {
      const user = await createUser(tx);
      const key = () => `${TAG}_${uid('k').replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 90);
      const hash = 'a'.repeat(64);
      // The test can only run when no real session is open (it would make the next INSERT conflict).
      const [open] = await tx.query(tx.raw.sql`SELECT count(*)::int AS n FROM "CashSession" WHERE status = 'OPEN'`.returnsRow({ n: 'pg/int4@1' }).build());
      if (open!.n > 0) return ctx.skip('existe um caixa aberto no banco de desenvolvimento');
      const openSession = () =>
        insertId(tx, tx.raw.sql`INSERT INTO "CashSession"("openingAmount", "openedById", "openKey", "openHash", "openingNote") VALUES (${'100.00'}, ${user}, ${key()}, ${hash}, ${uid('nota')}) RETURNING id`);
      const s1 = await openSession();
      await expectDbError(tx, openSession, { sqlState: uniqueViolation, constraint: 'cash_session_single_open' });
      await expectDbError(
        tx,
        () => insertId(tx, tx.raw.sql`INSERT INTO "CashSession"("openingAmount", "openedById", "openKey", "openHash", status, "closedAt") VALUES (${'-1.00'}, ${user}, ${key()}, ${hash}, ${'CLOSED'}, now()) RETURNING id`),
        { sqlState: checkViolation },
      );
      const move = (session: number, type: string, amount: string) =>
        insertId(tx, tx.raw.sql`INSERT INTO "CashMovement"("sessionId", type, amount, reason, "userId", "idempotencyKey", "requestHash") VALUES (${session}, ${type}, ${amount}, ${uid('motivo')}, ${user}, ${key()}, ${hash}) RETURNING id`);
      const m = await move(s1, 'SUPPLY', '50.00');
      await expectDbError(tx, () => move(s1, 'WITHDRAWAL', '0.00'), { sqlState: checkViolation, constraint: 'cash_movement_amount_positive' });

      const [priv] = await tx.query(
        tx.raw.sql`SELECT has_table_privilege('"public"."CashMovement"', 'UPDATE') AS mu, has_table_privilege('"public"."CashMovement"', 'DELETE') AS md,
            has_table_privilege('"public"."CashSession"', 'DELETE') AS sd, has_table_privilege('"public"."CashSession"', 'UPDATE') AS su`
          .returnsRow({ mu: 'pg/bool@1', md: 'pg/bool@1', sd: 'pg/bool@1', su: 'pg/bool@1' })
          .build(),
      );
      expect(priv).toEqual({ mu: false, md: false, sd: false, su: true });
      await expectDbError(tx, () => exec(tx, tx.raw.sql`UPDATE "CashMovement" SET amount = 1 WHERE id = ${m}`), { sqlState: insufficientPrivilege });
      await expectDbError(tx, () => exec(tx, tx.raw.sql`DELETE FROM "CashSession" WHERE id = ${s1}`), { sqlState: insufficientPrivilege });
      // Opening data is immutable even while open.
      await expectDbError(tx, () => exec(tx, tx.raw.sql`UPDATE "CashSession" SET "openingAmount" = 1 WHERE id = ${s1}`), { sqlState: '55000' });

      const close = (expected: string, counted: string, difference: string, note: string | null, blind = false) =>
        exec(
          tx,
          tx.raw.sql`UPDATE "CashSession" SET status = 'CLOSED', "closedById" = ${user}, "closedAt" = now(), "closingKey" = ${key()}, "closingHash" = ${hash},
              "suppliesTotal" = ${'50.00'}, "withdrawalsTotal" = ${'0.00'}, "expectedAmount" = ${expected}, "countedAmount" = ${counted}, difference = ${difference},
              "closingNote" = ${opt(note, 'pg/text@1')}::text, "blindClose" = ${blind} WHERE id = ${s1}`,
        );
      // Server math is enforced by the database too.
      await expectDbError(tx, () => close('140.00', '140.00', '0.00', null), { sqlState: checkViolation, constraint: 'cash_session_closing_math' });
      await expectDbError(tx, () => close('150.00', '140.00', '-10.00', null), { sqlState: checkViolation, constraint: 'cash_session_closing_note_required' });
      await expectDbError(tx, () => close('150.00', '150.00', '0.00', null, true), { sqlState: checkViolation, constraint: 'cash_session_closing_note_required' });
      await close('150.00', '140.00', '-10.00', uid('falta'));

      // Closed: immutable, no reopening, no new movements.
      await expectDbError(tx, () => exec(tx, tx.raw.sql`UPDATE "CashSession" SET status = 'OPEN' WHERE id = ${s1}`), { sqlState: '55000' });
      await expectDbError(tx, () => exec(tx, tx.raw.sql`UPDATE "CashSession" SET "closingNote" = ${'editada'} WHERE id = ${s1}`), { sqlState: '55000' });
      await expectDbError(tx, () => move(s1, 'SUPPLY', '1.00'), { sqlState: '55000' });
      // A new, sequential session may open after closing.
      expect(await openSession()).toBeGreaterThan(s1);
    });
  });
});
