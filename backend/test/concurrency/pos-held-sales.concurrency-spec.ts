/**
 * PDV held sales — recovery under REAL concurrency (independent connections,
 * real commits). Same isolation rules as the other concurrency suites, plus:
 * never port 5432 (the main PostgreSQL). Runs only with
 * STOCK_TEST_DATABASE_URL pointing to the isolated database (port 5433) with
 * migration 20261221T1619_pos_held_sales applied; otherwise it is skipped
 * (no URL) or fails before any write (unsafe target / missing table).
 *
 *   STOCK_TEST_DATABASE_URL=postgresql://…@localhost:5433/loja_roupa_test npm run test:concurrency
 *
 * Rows are tagged and committed only in that isolated database.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AuthenticatedUser, Role } from '../../src/auth/auth.types';
import { CatalogDb, intCsv } from '../../src/catalog/shared/catalog-db';
import { PosCartService } from '../../src/pos/pos-cart.service';
import { PosHeldSalesService } from '../../src/pos/pos-held-sales.service';
import { PosRepository } from '../../src/pos/pos.repository';
import type { Contract } from '../../src/prisma/contract.d';
import contractJson from '../../src/prisma/contract.json' with { type: 'json' };
import type { Tx } from '../../src/prisma/db-types';

const URL_VAR = 'STOCK_TEST_DATABASE_URL';
const url = process.env[URL_VAR];

/** Refuses anything but a local, test-named database that is not the main one and not on port 5432. */
export function assertIsolatedPos(target: string, mainUrl: string | undefined) {
  const u = new URL(target);
  const name = decodeURIComponent(u.pathname.slice(1));
  const main = mainUrl ? new URL(mainUrl) : null;
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname)) throw new Error(`${URL_VAR}: only a local database is allowed`);
  if ((u.port || '5432') === '5432') throw new Error(`${URL_VAR}: port 5432 is the main PostgreSQL; use the isolated instance (5433)`);
  if (main && (main.port || '5432') === (u.port || '5432') && decodeURIComponent(main.pathname.slice(1)) === name) throw new Error(`${URL_VAR}: same database as DATABASE_URL`);
  if (!/test/i.test(name) || name === 'loja_roupa') throw new Error(`${URL_VAR}: "${name}" does not look like an isolated test database`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TAG = `ptest_${Date.now().toString(36)}`;
let seq = 0;
const uid = (p: string) => `${p}-${TAG}-${++seq}`.toUpperCase();
const key = () => randomUUID().replace(/-/g, '');

type Client = ReturnType<typeof postgres<Contract>>;

/** CatalogDb on one client; holdMs keeps the transaction (and its row locks) open before COMMIT. */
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

(url ? describe : describe.skip)(`PDV — vendas em espera: concorrência real (${URL_VAR})`, () => {
  let a: Client;
  let b: Client;
  const users = {} as Record<'sellerA' | 'sellerB' | 'manager', AuthenticatedUser>;
  const repo = new PosRepository();
  const cart = new PosCartService(repo);
  const held = (client: Client, holdMs = 0) => new PosHeldSalesService(new ClientDb(client, holdMs), repo, cart);
  const tx = <T>(client: Client, fn: (tx: Tx) => Promise<T>) => new ClientDb(client).run(fn);

  async function one<T>(sql: (t: Tx) => ReturnType<Tx['raw']['sql']>, row: Record<string, 'pg/int4@1' | 'pg/text@1'>) {
    return tx(a, async (t) => (await t.query(sql(t).returnsRow(row).build()))[0] as T);
  }

  async function user(role: Role): Promise<AuthenticatedUser> {
    const login = uid('user').toLowerCase();
    const u = await one<{ id: number }>(
      (t) => t.raw.sql`INSERT INTO "User"(login, name, "passwordHash", role) VALUES (${login}, ${`PDV ${role}`}, ${'not-a-real-hash'}, ${role}) RETURNING id`,
      { id: 'pg/int4@1' },
    );
    return { id: u.id, name: `PDV ${role}`, login, role };
  }

  /** Committed product with one variant, and a held sale of 2 pieces (operator: seller A). */
  async function heldSale() {
    const p = await one<{ id: number }>((t) => t.raw.sql`INSERT INTO "Product"(name, "salePrice") VALUES (${uid('produto')}, ${'50.00'}::numeric) RETURNING id`, { id: 'pg/int4@1' });
    const v = await one<{ id: number }>(
      (t) => t.raw.sql`INSERT INTO "ProductVariant"(sku, color, size, "costPrice", "physicalStock", "productId") VALUES (${uid('sku')}, ${'Azul'}, ${'M'}, ${'20.00'}::numeric, ${5}, ${p.id}) RETURNING id`,
      { id: 'pg/int4@1' },
    );
    const h = await held(a).hold(
      { items: [{ productId: p.id, variantId: v.id, quantity: 2 }], sellerId: users.sellerA.id, customerName: 'Cliente Concorrência', customerPhone: '75999994321' },
      users.sellerA,
    );
    return { id: h.id, variantId: v.id };
  }

  const status = (id: number) =>
    one<{ status: string; claimedById: number | null; resumeKey: string | null }>(
      (t) => t.raw.sql`SELECT status, "claimedById", "resumeKey" FROM "PosHeldSale" WHERE id = ${id}`,
      { status: 'pg/text@1', claimedById: 'pg/int4@1', resumeKey: 'pg/text@1' },
    );
  /** Stock side effects of one variant + every order/payment row (must never change). */
  const sideEffects = (variantId: number) =>
    one<{ p: number; r: number; m: number; res: number; orders: number; payments: number }>(
      (t) => t.raw.sql`SELECT v."physicalStock" AS p, v."reservedStock" AS r,
          (SELECT count(*)::int FROM "StockMovement" m WHERE m."variantId" = v.id) AS m,
          (SELECT count(*)::int FROM "StockReservation" s WHERE s."variantId" = v.id) AS res,
          (SELECT count(*)::int FROM "Order") AS orders, (SELECT count(*)::int FROM "Payment") AS payments
        FROM "ProductVariant" v WHERE v.id = ${variantId}`,
      { p: 'pg/int4@1', r: 'pg/int4@1', m: 'pg/int4@1', res: 'pg/int4@1', orders: 'pg/int4@1', payments: 'pg/int4@1' },
    );

  /**
   * Held sales of THIS run only: every one is created, sold by or claimed by one of
   * the run's own synthetic users (created in beforeAll with this run's TAG), so
   * sales of other runs or real sales are never touched.
   */
  const openOfRun = async () => {
    const ids = Object.values(users).map((u) => u.id);
    if (!ids.length) return [];
    const csv = intCsv(ids);
    return tx(a, (t) =>
      t
        .query(
          t.raw.sql`SELECT id, status FROM "PosHeldSale"
            WHERE status IN ('HELD', 'RESUMING')
              AND ("createdById" = ANY(string_to_array(${csv}, ',')::int[]) OR "sellerId" = ANY(string_to_array(${csv}, ',')::int[])
                OR "claimedById" = ANY(string_to_array(${csv}, ',')::int[]))
            ORDER BY id`
            .returnsRow({ id: 'pg/int4@1', status: 'pg/text@1' })
            .build(),
        )
        .toArray(),
    );
  };

  /**
   * Logical closing through the real service, never a direct UPDATE or DELETE:
   * an interrupted recovery (RESUMING) is released by the run's manager, then
   * every waiting sale is discarded. History (claim, release, resolution) is kept.
   * Runs after every test, failed ones included, so the suite never accumulates
   * open sales against the global MAX_HELD_SALES; any sale left open fails loudly.
   */
  async function closeRunSales(stage: string) {
    const failures: string[] = [];
    for (const s of await openOfRun()) {
      try {
        if (s.status === 'RESUMING') await held(a).release(s.id, users.manager);
        await held(a).discard(s.id, users.manager);
      } catch (error) {
        const code = (error as { response?: { code?: string } })?.response?.code ?? (error instanceof Error ? error.message : String(error));
        failures.push(`#${s.id} (${s.status}): ${code}`);
      }
    }
    const left = await openOfRun();
    if (failures.length || left.length) {
      throw new Error(
        `Limpeza das vendas em espera da suíte não concluída (${stage}): falhas=[${failures.join('; ')}] ainda abertas=[${left.map((s) => `#${s.id} ${s.status}`).join(', ')}]`,
      );
    }
  }

  beforeAll(async () => {
    assertIsolatedPos(url!, process.env['DATABASE_URL']);
    a = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    b = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    const exists = await one<{ t: string | null }>((t) => t.raw.sql`SELECT to_regclass('"public"."PosHeldSale"')::text AS t`, { t: 'pg/text@1' });
    if (!exists.t) throw new Error(`${URL_VAR}: tabela PosHeldSale ausente — aplique a migration 20261221T1619_pos_held_sales no banco isolado antes desta suíte.`);
    users.sellerA = await user('SELLER');
    users.sellerB = await user('SELLER');
    users.manager = await user('MANAGER');
  });

  afterEach(async () => {
    if (users.manager) await closeRunSales('afterEach');
  });

  afterAll(async () => {
    try {
      // Final guarantee: nothing of this run stays open (also covers a failed afterEach).
      if (a && users.manager) await closeRunSales('afterAll');
    } finally {
      await a?.close();
      await b?.close();
    }
  });

  it('H01 - duas recuperações simultâneas da mesma venda: exatamente uma vence; a outra espera o bloqueio e é recusada', async () => {
    // Different operators.
    const s1 = await heldSale();
    const first = settle(held(a, 400).resume(s1.id, key(), users.sellerA));
    await sleep(100);
    const t0 = Date.now();
    const second = await settle(held(b).resume(s1.id, key(), users.sellerB));
    const waited = Date.now() - t0;
    expect((await first).ok).toBe(true);
    expect(second).toMatchObject({ ok: false, code: 'HELD_SALE_CLAIMED_BY_OTHER' });
    expect(waited).toBeGreaterThanOrEqual(200);
    expect(await status(s1.id)).toMatchObject({ status: 'RESUMING', claimedById: users.sellerA.id });

    // Same operator, two independent attempts (two tabs: different keys).
    const s2 = await heldSale();
    const [x, y] = await Promise.all([settle(held(a, 300).resume(s2.id, key(), users.sellerA)), sleep(100).then(() => settle(held(b).resume(s2.id, key(), users.sellerA)))]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    expect([x.code, y.code]).toContain('HELD_SALE_RESUME_IN_PROGRESS');
  });

  it('H02 - recuperação concorrente com exclusão: uma única operação vence e o estado final é coerente', async () => {
    for (const resumeFirst of [true, false]) {
      const s = await heldSale();
      const resume = () => settle(held(a, resumeFirst ? 300 : 0).resume(s.id, key(), users.sellerA));
      const discard = () => settle(held(b, resumeFirst ? 0 : 300).discard(s.id, users.sellerB));
      const [r, d] = resumeFirst ? await Promise.all([resume(), sleep(100).then(discard)]) : await Promise.all([sleep(100).then(resume), discard()]);
      expect([r.ok, d.ok].filter(Boolean)).toHaveLength(1);
      const final = await status(s.id);
      if (resumeFirst) {
        expect(d.code).toBe('HELD_SALE_RESUME_IN_PROGRESS');
        expect(final).toMatchObject({ status: 'RESUMING', claimedById: users.sellerA.id });
      } else {
        expect(r.code).toBe('HELD_SALE_ALREADY_RESOLVED');
        expect(final).toMatchObject({ status: 'DISCARDED', claimedById: null, resumeKey: null });
      }
    }
  });

  it('H03 - mesma chave repetida em paralelo (duplo envio / nova tentativa): uma única recuperação, a outra é repetição', async () => {
    const s = await heldSale();
    const k = key();
    const [x, y] = await Promise.all([held(a, 300).resume(s.id, k, users.sellerA), sleep(100).then(() => held(b).resume(s.id, k, users.sellerA))]);
    expect([x.replayed, y.replayed].map(Number).sort()).toEqual([0, 1]);
    expect(y.items).toEqual(x.items);
    expect(y.customerPhone).toBe('75999994321');
    expect(await status(s.id)).toMatchObject({ status: 'RESUMING', resumeKey: k });
  });

  it('H04 - falha após a confirmação no servidor e nova tentativa: nada se perde nem se duplica', async () => {
    const s = await heldSale();
    const k = key();
    // Phase 1 commits; the client never sees the answer (connection dropped).
    void (await held(a).resume(s.id, k, users.sellerA));
    // New connection, same request: same recovery, full data again.
    const retry = await held(b).resume(s.id, k, users.sellerA);
    expect(retry).toMatchObject({ replayed: true, status: 'RESUMING', customerName: 'Cliente Concorrência' });
    // Phase 2 commits, answer lost; the client retries on both connections at once.
    void (await held(a).confirm(s.id, k, users.sellerA));
    const [c1, c2] = await Promise.all([held(a).confirm(s.id, k, users.sellerA), held(b).confirm(s.id, k, users.sellerA)]);
    expect([c1.replayed, c2.replayed]).toEqual([true, true]);
    expect(await status(s.id)).toMatchObject({ status: 'RESUMED' });
    // Confirm racing for the first time on two connections: exactly one does it.
    const s2 = await heldSale();
    const k2 = key();
    await held(a).resume(s2.id, k2, users.sellerA);
    const [d1, d2] = await Promise.all([held(a, 300).confirm(s2.id, k2, users.sellerA), sleep(100).then(() => held(b).confirm(s2.id, k2, users.sellerA))]);
    expect([d1.replayed, d2.replayed].map(Number).sort()).toEqual([0, 1]);
  });

  it('H05 - outro operador não recupera, não confirma, não exclui e (sendo vendedor) não devolve à espera', async () => {
    const s = await heldSale();
    const k = key();
    await held(a).resume(s.id, k, users.sellerA);
    const results = await Promise.all([
      settle(held(b).resume(s.id, k, users.sellerB)),
      settle(held(b).resume(s.id, key(), users.sellerB, { retake: true })),
      settle(held(b).confirm(s.id, k, users.sellerB)),
      settle(held(b).discard(s.id, users.sellerB)),
      settle(held(b).release(s.id, users.sellerB)),
    ]);
    expect(results.map((r) => r.code)).toEqual([
      'HELD_SALE_CLAIMED_BY_OTHER',
      'HELD_SALE_CLAIMED_BY_OTHER',
      'HELD_SALE_CLAIMED_BY_OTHER',
      'HELD_SALE_RESUME_IN_PROGRESS',
      'HELD_SALE_RELEASE_FORBIDDEN',
    ]);
    expect(await status(s.id)).toMatchObject({ status: 'RESUMING', claimedById: users.sellerA.id, resumeKey: k });
    // A manager may only RELEASE it (explicitly): no data is handed over, the sale goes back to the list.
    expect(await held(b).release(s.id, users.manager)).toMatchObject({ status: 'HELD', replayed: false });
    expect(await status(s.id)).toMatchObject({ status: 'HELD', claimedById: null, resumeKey: null });
  });

  it('H06 - recuperar, repetir, confirmar, devolver e excluir não geram movimentação, reserva, pedido nem pagamento', async () => {
    const s = await heldSale();
    const before = await sideEffects(s.variantId);
    const k = key();
    await Promise.all([settle(held(a, 200).resume(s.id, k, users.sellerA)), settle(held(b).resume(s.id, k, users.sellerA)), settle(held(b).resume(s.id, key(), users.sellerB))]);
    await held(a).release(s.id, users.sellerA);
    const k2 = key();
    await held(a).resume(s.id, k2, users.sellerA);
    await held(b).confirm(s.id, k2, users.sellerA);
    const s2 = await heldSale();
    await held(a).discard(s2.id, users.sellerA);
    expect(await sideEffects(s.variantId)).toEqual(before);
  });

  it('H07 - proteção contra atendimentos duplicados: muitas tentativas paralelas, uma só recuperação; retomada invalida a chave antiga', async () => {
    const s = await heldSale();
    const attempts = await Promise.all(
      Array.from({ length: 8 }, (_, i) => settle(held(i % 2 ? a : b, 50).resume(s.id, key(), i % 3 === 0 ? users.sellerB : users.sellerA))),
    );
    expect(attempts.filter((r) => r.ok)).toHaveLength(1);
    const winner = attempts.find((r) => r.ok)!.value!;
    const claimant = (await status(s.id)).claimedById === users.sellerA.id ? users.sellerA : users.sellerB;

    // Old tab confirms while the same operator retakes in a new tab: never both.
    const [confirmOld, retake] = await Promise.all([
      settle(held(a, 200).confirm(s.id, winner.resumeKey, claimant)),
      sleep(50).then(() => settle(held(b).resume(s.id, key(), claimant, { retake: true }))),
    ]);
    expect([confirmOld.ok, retake.ok].filter(Boolean)).toHaveLength(1);
    const final = await status(s.id);
    if (confirmOld.ok) {
      expect(retake.code).toBe('HELD_SALE_ALREADY_RESOLVED');
      expect(final.status).toBe('RESUMED');
    } else {
      expect(confirmOld.code).toBe('RESUME_KEY_SUPERSEDED');
      expect(final.status).toBe('RESUMING');
    }

    // Holding the recovered cart again closes the original in the same transaction, even when racing a confirm.
    const s2 = await heldSale();
    const k = key();
    const r = await held(a).resume(s2.id, k, users.sellerA);
    const [rehold, confirm] = await Promise.all([
      settle(held(a, 200).hold({ items: r.items, sellerId: users.sellerA.id, resumedFrom: { heldSaleId: s2.id, resumeKey: k } }, users.sellerA)),
      sleep(50).then(() => settle(held(b).confirm(s2.id, k, users.sellerA))),
    ]);
    expect(rehold.ok).toBe(true);
    expect(confirm).toMatchObject({ ok: true });
    expect((await status(s2.id)).status).toBe('RESUMED');
    const open = await one<{ n: number }>(
      (t) => t.raw.sql`SELECT count(*)::int AS n FROM "PosHeldSale" WHERE status IN ('HELD', 'RESUMING') AND id IN (${s2.id}, ${rehold.value!.id})`,
      { n: 'pg/int4@1' },
    );
    expect(open.n).toBe(1);
  });
});
