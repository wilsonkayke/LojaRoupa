/**
 * Reservation concurrency with REAL independent connections and commits.
 * Same isolation rules as stock.concurrency-spec.ts: runs only with
 * STOCK_TEST_DATABASE_URL (local, name containing "test", not the main
 * database). Rows are tagged and committed only in that isolated database.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthenticatedUser } from '../../src/auth/auth.types';
import { CatalogDb } from '../../src/catalog/shared/catalog-db';
import { OrderDraftService, type DraftOrder } from '../../src/catalog/stock/order-draft.service';
import { RESERVATION_MINUTES, ReservationService } from '../../src/catalog/stock/reservation.service';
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
const TAG = `rtest_${Date.now().toString(36)}`;
let seq = 0;
const uid = (p: string) => `${p}-${TAG}-${++seq}`.toUpperCase();
const key = () => randomUUID().replace(/-/g, '');

type Client = ReturnType<typeof postgres<Contract>>;

/** CatalogDb on one client; holdMs keeps the transaction (and its locks) open before COMMIT. */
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

const settle = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value, code: undefined as string | undefined }),
    (error: { response?: { code?: string } }) => ({ ok: false as const, value: undefined, code: error?.response?.code ?? (error instanceof Error ? error.message : 'UNKNOWN') }),
  );

(url ? describe : describe.skip)(`Reservas: concorrência real (${URL_VAR})`, () => {
  let a: Client;
  let b: Client;
  let user: AuthenticatedUser;
  const stock = new StockService();
  const reservations = new ReservationService(stock);
  const draft = new OrderDraftService(reservations);
  const ops = (client: Client, holdMs = 0) => new StockOperationsService(new ClientDb(client, holdMs), stock, new StockRepository(), reservations);
  const tx = <T>(client: Client, fn: (tx: Tx) => Promise<T>, holdMs = 0) => new ClientDb(client, holdMs).run(fn);

  async function one<T>(client: Client, sql: (tx: Tx) => ReturnType<Tx['raw']['sql']>, row: Record<string, 'pg/int4@1' | 'pg/text@1'>) {
    return tx(client, async (t) => (await t.query(sql(t).returnsRow(row).build()))[0] as T);
  }

  /** Committed SIMPLE product (active, visible on the site) with variants of the given physical stock. */
  async function product(...physical: number[]) {
    const p = await one<{ id: number }>(
      a,
      (t) => t.raw.sql`INSERT INTO "Product"(name, "salePrice", "visibleOnSite") VALUES (${uid('produto')}, ${'99.90'}::numeric, true) RETURNING id`,
      { id: 'pg/int4@1' },
    );
    const ids: number[] = [];
    for (const [i, q] of physical.entries()) {
      const v = await one<{ id: number }>(
        a,
        (t) => t.raw.sql`INSERT INTO "ProductVariant"(sku, color, size, "costPrice", "physicalStock", "productId")
          VALUES (${uid('sku')}, ${'Preto'}, ${`T${i}`}, ${'20.00'}::numeric, ${q}, ${p.id}) RETURNING id`,
        { id: 'pg/int4@1' },
      );
      ids.push(v.id);
    }
    return { productId: p.id, variants: ids };
  }

  const orderOf = (productId: number, lines: [variantId: number, quantity: number][], k = key()): DraftOrder => ({
    channel: 'SITE',
    idempotencyKey: k,
    customerName: 'Concorrência',
    customerPhone: '11900000000',
    items: lines.map(([variantId, quantity]) => ({ productId, quantity, variantId })),
  });
  const create = (client: Client, input: DraftOrder, holdMs = 0) => tx(client, (t) => draft.createPendingOrder(t, input), holdMs);

  const state = (id: number) =>
    one<{ p: number; r: number; m: number }>(
      a,
      (t) => t.raw.sql`SELECT v."physicalStock" AS p, v."reservedStock" AS r, (SELECT count(*)::int FROM "StockMovement" m WHERE m."variantId" = v.id) AS m
        FROM "ProductVariant" v WHERE v.id = ${id}`,
      { p: 'pg/int4@1', r: 'pg/int4@1', m: 'pg/int4@1' },
    );
  const orderStatus = (id: number) => one<{ s: string }>(a, (t) => t.raw.sql`SELECT status::text AS s FROM "Order" WHERE id = ${id}`, { s: 'pg/text@1' }).then((r) => r.s);
  const typesOf = async (orderId: number) =>
    (
      await tx(a, (t) =>
        t.query(t.raw.sql`SELECT type::text AS type FROM "StockMovement" WHERE "orderId" = ${orderId} ORDER BY id`.returnsRow({ type: 'pg/text@1' }).build()).toArray(),
      )
    ).map((r) => r.type);
  const makeOverdue = (orderId: number) =>
    tx(a, (t) =>
      t.execute(
        t.raw.sql`UPDATE "StockReservation" SET "createdAt" = clock_timestamp() - make_interval(mins => ${RESERVATION_MINUTES}, secs => 60), "expiresAt" = clock_timestamp() - make_interval(secs => 60)
          WHERE "orderId" = ${orderId} AND status = 'ACTIVE'`
          .affectedCount()
          .build(),
      ),
    );

  beforeAll(async () => {
    assertIsolated(url!);
    a = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    b = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    const u = await one<{ id: number }>(
      a,
      (t) => t.raw.sql`INSERT INTO "User"(login, name, "passwordHash", role) VALUES (${uid('user').toLowerCase()}, ${'Concorrência'}, ${'not-a-real-hash'}, ${'MANAGER'}) RETURNING id`,
      { id: 'pg/int4@1' },
    );
    user = { id: u.id, name: 'Concorrência', login: 'rtest', role: 'MANAGER' };
  });

  afterAll(async () => {
    await a?.close();
    await b?.close();
  });

  it('R01 - duas reservas disputando a última unidade: uma reserva, a outra espera o bloqueio e é recusada', async () => {
    const { productId, variants: [v] } = await product(1);
    const first = settle(create(a, orderOf(productId, [[v!, 1]]), 400));
    await sleep(100);
    const t0 = Date.now();
    const second = await settle(create(b, orderOf(productId, [[v!, 1]])));
    const waited = Date.now() - t0;
    expect((await first).ok).toBe(true);
    expect(second).toMatchObject({ ok: false, code: 'INSUFFICIENT_AVAILABLE_STOCK' });
    expect(waited).toBeGreaterThanOrEqual(200);
    expect(await state(v!)).toEqual({ p: 1, r: 1, m: 1 });
  });

  it('R02 - reserva versus saída manual da última peça: exatamente uma vence, saldo nunca inconsistente', async () => {
    for (const reserveFirst of [true, false]) {
      const { productId, variants: [v] } = await product(1);
      const reserve = () => settle(create(a, orderOf(productId, [[v!, 1]]), reserveFirst ? 300 : 0));
      const exit = () => settle(ops(b, reserveFirst ? 0 : 300).exit({ idempotencyKey: key(), outReason: 'LOSS', reason: 'Concorrência', items: [{ variantId: v!, quantity: 1 }] }, user));
      const [r1, r2] = reserveFirst ? await Promise.all([reserve(), sleep(100).then(exit)]) : await Promise.all([sleep(100).then(reserve), exit()]);
      expect([r1.ok, r2.ok].filter(Boolean)).toHaveLength(1);
      const s = await state(v!);
      expect(s.m).toBe(1);
      expect(s.r).toBeLessThanOrEqual(s.p);
      expect(s).toEqual(reserveFirst ? { p: 1, r: 1, m: 1 } : { p: 0, r: 0, m: 1 });
    }
  });

  it('R03 - aceite versus expiração: pedido vencido nunca é aceito; pedido válido em aceite não é expirado', async () => {
    // Overdue order: acceptance and the expiration job race; it ends EXPIRED with exactly one RELEASE.
    const p1 = await product(5);
    const o1 = await create(a, orderOf(p1.productId, [[p1.variants[0]!, 2]]));
    await makeOverdue(o1.orderId);
    const [acc, exp] = await Promise.all([settle(tx(a, (t) => reservations.acceptOrder(t, o1.orderId, user.id))), settle(tx(b, (t) => reservations.expireOverdue(t)))]);
    expect(acc.ok).toBe(false);
    expect(['RESERVATION_EXPIRED', 'ORDER_EXPIRED']).toContain(acc.code);
    expect(exp.ok).toBe(true);
    // If acceptance held the order lock, the job skipped it; the next run (or any later sweep) expires it.
    await tx(b, (t) => reservations.expireOverdue(t));
    expect(await orderStatus(o1.orderId)).toBe('EXPIRED');
    expect(await typesOf(o1.orderId)).toEqual(['RESERVE', 'RELEASE']);
    expect(await state(p1.variants[0]!)).toMatchObject({ p: 5, r: 0 });

    // Valid order being accepted (lock held): the job skips it (SKIP LOCKED) and it is consumed once.
    const p2 = await product(5);
    const o2 = await create(a, orderOf(p2.productId, [[p2.variants[0]!, 2]]));
    const accepting = settle(tx(a, (t) => reservations.acceptOrder(t, o2.orderId, user.id), 300));
    await sleep(100);
    const t0 = Date.now();
    const sweep = await tx(b, (t) => reservations.expireOverdue(t));
    expect(Date.now() - t0).toBeLessThan(250); // did not wait for the locked order
    expect(sweep.expiredOrders).not.toContain(o2.orderId);
    expect((await accepting).ok).toBe(true);
    expect(await typesOf(o2.orderId)).toEqual(['RESERVE', 'SALE']);
    expect(await state(p2.variants[0]!)).toMatchObject({ p: 3, r: 0 });
  });

  it('R04 - aceite versus cancelamento: exatamente um vence; nunca venda e liberação no mesmo pedido', async () => {
    for (const acceptFirst of [true, false]) {
      const p = await product(4);
      const o = await create(a, orderOf(p.productId, [[p.variants[0]!, 3]]));
      const accept = (holdMs: number) => settle(tx(a, (t) => reservations.acceptOrder(t, o.orderId, user.id), holdMs));
      const cancel = (holdMs: number) => settle(tx(b, (t) => reservations.cancelOrder(t, o.orderId, user.id, 'Concorrência'), holdMs));
      const [x, y] = acceptFirst ? await Promise.all([accept(300), sleep(100).then(() => cancel(0))]) : await Promise.all([sleep(100).then(() => accept(0)), cancel(300)]);
      expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
      expect([x, y].find((r) => !r.ok)!.code).toBe(acceptFirst ? 'ORDER_NOT_PENDING' : 'ORDER_CANCELED');
      expect(await orderStatus(o.orderId)).toBe(acceptFirst ? 'ACCEPTED' : 'CANCELED');
      expect(await typesOf(o.orderId)).toEqual(['RESERVE', acceptFirst ? 'SALE' : 'RELEASE']);
      expect(await state(p.variants[0]!)).toMatchObject(acceptFirst ? { p: 1, r: 0 } : { p: 4, r: 0 });
    }
  });

  it('R05 - duas confirmações simultâneas: uma consome, a outra devolve o resultado sem nova baixa', async () => {
    const p = await product(6, 6);
    const o = await create(a, orderOf(p.productId, [[p.variants[0]!, 2], [p.variants[1]!, 1]]));
    const first = settle(tx(a, (t) => reservations.acceptOrder(t, o.orderId, user.id), 300));
    await sleep(100);
    const second = await settle(tx(b, (t) => reservations.acceptOrder(t, o.orderId, user.id)));
    expect((await first).value).toMatchObject({ status: 'ACCEPTED', replayed: false });
    expect(second.value).toMatchObject({ status: 'ACCEPTED', replayed: true, movements: [] });
    expect((await typesOf(o.orderId)).filter((t) => t === 'SALE')).toHaveLength(2);
    expect(await state(p.variants[0]!)).toMatchObject({ p: 4, r: 0 });
    expect(await state(p.variants[1]!)).toMatchObject({ p: 5, r: 0 });
  });

  it('R06 - dois processos de expiração concorrentes: cada pedido é expirado uma única vez', async () => {
    const p = await product(20);
    const orders: number[] = [];
    for (let i = 0; i < 4; i++) orders.push((await create(a, orderOf(p.productId, [[p.variants[0]!, 2]]))).orderId);
    for (const id of orders) await makeOverdue(id);
    const [x, y] = await Promise.all([tx(a, (t) => reservations.expireOverdue(t), 200), tx(b, (t) => reservations.expireOverdue(t), 200)]);
    const mine = (r: { expiredOrders: number[] }) => r.expiredOrders.filter((id) => orders.includes(id));
    expect([...mine(x), ...mine(y)].sort((m, n) => m - n)).toEqual(orders);
    expect(mine(x).filter((id) => mine(y).includes(id))).toEqual([]);
    for (const id of orders) {
      expect(await orderStatus(id)).toBe('EXPIRED');
      expect(await typesOf(id)).toEqual(['RESERVE', 'RELEASE']);
    }
    expect(await state(p.variants[0]!)).toMatchObject({ p: 20, r: 0 });
  });

  it('R07 - vários SKUs em ordens opostas: reservas e aceites simultâneos sem deadlock', async () => {
    const p = await product(10, 10, 10);
    const [v1, v2, v3] = p.variants as [number, number, number];
    const [o1, o2] = await Promise.all([
      create(a, orderOf(p.productId, [[v1, 1], [v2, 1], [v3, 1]]), 200),
      create(b, orderOf(p.productId, [[v3, 2], [v2, 2], [v1, 2]]), 200),
    ]);
    await Promise.all([tx(a, (t) => reservations.acceptOrder(t, o2.orderId, user.id), 200), tx(b, (t) => reservations.acceptOrder(t, o1.orderId, user.id), 200)]);
    for (const v of [v1, v2, v3]) expect(await state(v)).toMatchObject({ p: 7, r: 0 });
  });

  it('R08 - requisições duplicadas de finalização (mesma chave, duas conexões): um único pedido e uma única reserva', async () => {
    const p = await product(5);
    const input = orderOf(p.productId, [[p.variants[0]!, 2]]);
    const [x, y] = await Promise.all([create(a, input, 300), sleep(100).then(() => create(b, input))]);
    expect(y.orderId).toBe(x.orderId);
    expect([x.replayed, y.replayed].map(Number).sort((m, n) => m - n)).toEqual([0, 1]);
    expect(await state(p.variants[0]!)).toEqual({ p: 5, r: 2, m: 1 });
    expect((await settle(create(b, { ...input, items: [{ ...input.items[0]!, quantity: 1 }] }))).code).toBe('IDEMPOTENCY_KEY_CONFLICT');
  });
});
