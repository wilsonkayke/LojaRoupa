/**
 * Stock concurrency with REAL independent connections and commits.
 *
 * Runs only with STOCK_TEST_DATABASE_URL pointing to an isolated database
 * (name containing "test", on localhost, different from DATABASE_URL), with
 * every migration applied and the application role's privileges. Rows created
 * here are committed (the app role has no DELETE): they are tagged and live
 * only in that isolated database. Commercial data is never touched.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthenticatedUser } from '../../src/auth/auth.types';
import { CatalogDb } from '../../src/catalog/shared/catalog-db';
import { ReservationService } from '../../src/catalog/stock/reservation.service';
import { StockOperationsService } from '../../src/catalog/stock/stock-operations.service';
import { StockRepository } from '../../src/catalog/stock/stock.repository';
import { StockService } from '../../src/catalog/stock/stock.service';
import type { Contract } from '../../src/prisma/contract.d';
import contractJson from '../../src/prisma/contract.json' with { type: 'json' };
import type { Tx } from '../../src/prisma/db-types';

const URL_VAR = 'STOCK_TEST_DATABASE_URL';
const url = process.env[URL_VAR];

function assertIsolated(target: string) {
  const u = new URL(target);
  const name = decodeURIComponent(u.pathname.slice(1));
  const main = process.env['DATABASE_URL'] ? decodeURIComponent(new URL(process.env['DATABASE_URL']).pathname.slice(1)) : null;
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname)) throw new Error(`${URL_VAR}: only a local database is allowed`);
  if (!/test/i.test(name) || name === main || name === 'loja_roupa') throw new Error(`${URL_VAR}: "${name}" does not look like an isolated test database`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TAG = `ctest_${Date.now().toString(36)}`;
let seq = 0;
const uid = (p: string) => `${p}-${TAG}-${++seq}`.toUpperCase();

type Client = ReturnType<typeof postgres<Contract>>;

/** CatalogDb on a given client; optional pause before COMMIT keeps the transaction (and its locks) open. */
class ClientDb extends CatalogDb {
  constructor(private readonly client: Client, private readonly holdMs = 0) {
    super();
  }
  run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.client.transaction(async (tx) => {
      const r = await fn(tx as unknown as Tx);
      if (this.holdMs) await sleep(this.holdMs);
      return r;
    }) as Promise<T>;
  }
}

const settle = <T>(p: Promise<T>) => p.then((value) => ({ ok: true as const, value }), (error: { response?: { code?: string } }) => ({ ok: false as const, code: error?.response?.code, error }));

(url ? describe : describe.skip)(`Estoque: concorrência real (${URL_VAR})`, () => {
  let a: Client;
  let b: Client;
  let user: AuthenticatedUser;
  const stock = new StockService();
  const repo = new StockRepository();
  const reservations = new ReservationService(stock);
  const ops = (client: Client, holdMs = 0) => new StockOperationsService(new ClientDb(client, holdMs), stock, repo, reservations);

  async function one<T>(client: Client, sql: (tx: Tx) => ReturnType<Tx['raw']['sql']>, row: Record<string, 'pg/int4@1' | 'pg/text@1'>) {
    return client.transaction(async (tx) => (await (tx as unknown as Tx).query(sql(tx as unknown as Tx).returnsRow(row).build()))[0] as T);
  }

  async function variant(physical: number, cost = '20.00') {
    const p = await one<{ id: number }>(a, (tx) => tx.raw.sql`INSERT INTO "Product"(name, "salePrice") VALUES (${uid('produto')}, ${'99.90'}::numeric) RETURNING id`, { id: 'pg/int4@1' });
    const v = await one<{ id: number }>(
      a,
      (tx) => tx.raw.sql`INSERT INTO "ProductVariant"(sku, color, size, "costPrice", "physicalStock", "productId")
        VALUES (${uid('sku')}, ${'Preto'}, ${'M'}, ${cost}::numeric, ${physical}, ${p.id}) RETURNING id`,
      { id: 'pg/int4@1' },
    );
    return v.id;
  }

  const state = (id: number) =>
    one<{ physicalStock: number; reservedStock: number; costPrice: string; movements: number }>(
      a,
      (tx) => tx.raw.sql`SELECT v."physicalStock", v."reservedStock", v."costPrice"::text AS "costPrice",
          (SELECT count(*)::int FROM "StockMovement" m WHERE m."variantId" = v.id) AS movements
        FROM "ProductVariant" v WHERE v.id = ${id}`,
      { physicalStock: 'pg/int4@1', reservedStock: 'pg/int4@1', costPrice: 'pg/text@1', movements: 'pg/int4@1' },
    );

  /** stockVersion as the count form reads it, filtered by the variant's own product (earlier runs never hide it). */
  async function countVersion(id: number): Promise<number> {
    const { productId } = await one<{ productId: number }>(a, (tx) => tx.raw.sql`SELECT "productId" FROM "ProductVariant" WHERE id = ${id}`, { productId: 'pg/int4@1' });
    const { items } = await ops(a).listVariants({ productId, status: 'all' }, user);
    expect(items).toEqual([expect.objectContaining({ variantId: id, stockVersion: expect.any(Number) })]);
    return (items[0] as { stockVersion: number }).stockVersion;
  }

  /** Each movement starts from the previous one's balance (no lost update). */
  async function expectChain(id: number) {
    const rows = await a.transaction(async (tx) =>
      (tx as unknown as Tx).query(
        (tx as unknown as Tx).raw.sql`SELECT "physicalStockBefore" AS b, "physicalStockAfter" AS f, quantity AS q FROM "StockMovement" WHERE "variantId" = ${id} ORDER BY id`
          .returnsRow({ b: 'pg/int4@1', f: 'pg/int4@1', q: 'pg/int4@1' })
          .build(),
      ),
    );
    for (let i = 0; i < rows.length; i++) {
      expect(rows[i]!.f - rows[i]!.b).toBe(rows[i]!.q);
      if (i) expect(rows[i]!.b).toBe(rows[i - 1]!.f);
    }
    return rows;
  }

  const exit = (variantId: number, quantity: number) => ({ idempotencyKey: randomUUID(), outReason: 'LOSS' as const, reason: 'Teste de concorrência', items: [{ variantId, quantity }] });
  const entry = (variantId: number, quantity: number, unitCost: string) => ({ idempotencyKey: randomUUID(), items: [{ variantId, quantity, unitCost }] });

  beforeAll(async () => {
    assertIsolated(url!);
    a = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    b = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    const u = await one<{ id: number }>(
      a,
      (tx) => tx.raw.sql`INSERT INTO "User"(login, name, "passwordHash", role) VALUES (${uid('user').toLowerCase()}, ${'Concorrência'}, ${'not-a-real-hash'}, ${'MANAGER'}) RETURNING id`,
      { id: 'pg/int4@1' },
    );
    user = { id: u.id, name: 'Concorrência', login: 'ctest', role: 'MANAGER' };
  });

  afterAll(async () => {
    await a?.close();
    await b?.close();
  });

  it('C01 - duas saídas disputando a última unidade: uma vence, a outra espera o bloqueio e é recusada', async () => {
    const id = await variant(1);
    const first = settle(ops(a, 400).exit(exit(id, 1), user)); // holds the row lock 400 ms after its write
    await sleep(100);
    const t0 = Date.now();
    const second = await settle(ops(b).exit(exit(id, 1), user));
    const waited = Date.now() - t0;
    expect((await first).ok).toBe(true);
    expect(second).toMatchObject({ ok: false, code: 'INSUFFICIENT_AVAILABLE_STOCK' });
    expect(waited).toBeGreaterThanOrEqual(200); // really blocked on the other connection's lock
    expect(await state(id)).toMatchObject({ physicalStock: 0, movements: 1 });

    // Without forced timing, too: exactly one of two simultaneous exits succeeds.
    const id2 = await variant(1);
    const results = await Promise.all([settle(ops(a).exit(exit(id2, 1), user)), settle(ops(b).exit(exit(id2, 1), user))]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await state(id2)).toMatchObject({ physicalStock: 0, movements: 1 });
  });

  it('C02 - duas entradas simultâneas: nenhuma se perde e o custo médio é consistente', async () => {
    const id = await variant(10, '20.00');
    const results = await Promise.all([settle(ops(a, 200).entry(entry(id, 10, '25.00'), user)), settle(ops(b).entry(entry(id, 10, '30.00'), user))]);
    expect(results.every((r) => r.ok)).toBe(true);
    // 25,00 in either order: (10×20 + 10×25)/20 = 22,50 → (20×22,50 + 10×30)/30; or 25,00 → (20×25 + 10×25)/30.
    expect(await state(id)).toMatchObject({ physicalStock: 30, costPrice: '25.00', movements: 2 });
    await expectChain(id);
  });

  it('C03 - entrada e saída simultâneas: a saída espera e usa o saldo atualizado', async () => {
    const id = await variant(1);
    const entering = settle(ops(a, 300).entry(entry(id, 5, '20.00'), user));
    await sleep(100);
    const leaving = await settle(ops(b).exit(exit(id, 4), user)); // only possible after the entry commits
    expect((await entering).ok).toBe(true);
    expect(leaving.ok).toBe(true);
    expect(await state(id)).toMatchObject({ physicalStock: 2, movements: 2 });
    await expectChain(id);
  });

  it('C04 - ajuste com contagem desatualizada é recusado; ajuste e saída concorrentes não perdem a saída', async () => {
    const id = await variant(15);
    const version = await countVersion(id);
    expect((await settle(ops(b).exit(exit(id, 1), user))).ok).toBe(true); // a sale/exit after the count form was opened
    const stale = await settle(ops(a).adjust({ idempotencyKey: randomUUID(), reason: 'Inventário', items: [{ variantId: id, countedQuantity: 13, stockVersion: version }] }, user));
    expect(stale).toMatchObject({ ok: false, code: 'STOCK_CHANGED' });
    expect(await state(id)).toMatchObject({ physicalStock: 14, movements: 1 });

    // Adjustment holding the lock; a concurrent exit waits and applies on top of the counted balance.
    const s = await state(id);
    const fresh = await countVersion(id);
    expect(s.physicalStock).toBe(14);
    const adjusting = settle(ops(a, 300).adjust({ idempotencyKey: randomUUID(), reason: 'Inventário', items: [{ variantId: id, countedQuantity: 10, stockVersion: fresh }] }, user));
    await sleep(100);
    const leaving = await settle(ops(b).exit(exit(id, 3), user));
    expect((await adjusting).ok).toBe(true);
    expect(leaving.ok).toBe(true);
    expect(await state(id)).toMatchObject({ physicalStock: 7, movements: 3 });
    await expectChain(id);

    // The opposite order: an exit holds the lock, the adjustment WAITS for it and must still see the count as outdated.
    const before = await countVersion(id);
    const exiting = settle(ops(b, 300).exit(exit(id, 2), user));
    await sleep(100);
    const t0 = Date.now();
    const waited = await settle(ops(a).adjust({ idempotencyKey: randomUUID(), reason: 'Inventário', items: [{ variantId: id, countedQuantity: 7, stockVersion: before }] }, user));
    expect(Date.now() - t0).toBeGreaterThanOrEqual(100); // really blocked on the exit's lock
    expect((await exiting).ok).toBe(true);
    expect(waited).toMatchObject({ ok: false, code: 'STOCK_CHANGED' });
    expect(await state(id)).toMatchObject({ physicalStock: 5, movements: 4 });
    await expectChain(id);
  });

  it('C05 - duas requisições simultâneas com a mesma chave: uma movimentação, mesmo resultado', async () => {
    const id = await variant(0);
    const body = entry(id, 4, '10.00');
    const first = settle(ops(a, 400).entry(body, user)); // key claimed, not committed yet
    await sleep(100);
    const t0 = Date.now();
    const second = await settle(ops(b).entry(body, user)); // ON CONFLICT waits for the first transaction
    const waited = Date.now() - t0;
    const r1 = await first;
    expect(r1.ok && second.ok).toBe(true);
    if (!r1.ok || !second.ok) return;
    expect(second.value.replayed).toBe(true);
    expect(second.value.id).toBe(r1.value.id);
    expect(waited).toBeGreaterThanOrEqual(200);
    expect(await state(id)).toMatchObject({ physicalStock: 4, movements: 1 });

    // Same key, different data, while the first is still open → conflict after it commits.
    const id2 = await variant(0);
    const k = randomUUID();
    const p1 = settle(ops(a, 300).entry({ idempotencyKey: k, items: [{ variantId: id2, quantity: 1, unitCost: '1.00' }] }, user));
    await sleep(100);
    const p2 = await settle(ops(b).entry({ idempotencyKey: k, items: [{ variantId: id2, quantity: 2, unitCost: '1.00' }] }, user));
    expect((await p1).ok).toBe(true);
    expect(p2).toMatchObject({ ok: false, code: 'IDEMPOTENCY_KEY_CONFLICT' });
    expect(await state(id2)).toMatchObject({ physicalStock: 1, movements: 1 });
  });

  it('C06 - operações com vários SKUs em ordens opostas não entram em deadlock', async () => {
    const v1 = await variant(10);
    const v2 = await variant(10);
    const both = (x: number, y: number) => ({ idempotencyKey: randomUUID(), outReason: 'LOSS' as const, reason: 'Ordem', items: [{ variantId: x, quantity: 1 }, { variantId: y, quantity: 1 }] });
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => settle((i % 2 ? ops(a) : ops(b)).exit(i % 2 ? both(v1, v2) : both(v2, v1), user))));
    expect(results.filter((r) => !r.ok)).toEqual([]);
    expect(await state(v1)).toMatchObject({ physicalStock: 4, movements: 6 });
    expect(await state(v2)).toMatchObject({ physicalStock: 4, movements: 6 });
  });
});
