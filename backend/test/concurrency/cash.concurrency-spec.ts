/**
 * PDV cash drawer under REAL concurrency (two independent connections, real
 * commits). Only against the isolated test database (STOCK_TEST_DATABASE_URL,
 * port 5433) with migration 20261221T1858_pos_cash_sessions applied; never
 * port 5432 or the main database (guard below). Skipped without the URL.
 *
 *   STOCK_TEST_DATABASE_URL=postgresql://…@localhost:5433/loja_roupa_test npm run test:concurrency
 *
 * There is a single OPEN session per database, so every test leaves the
 * drawer closed (afterEach). Rows are committed in the isolated database only;
 * the synthetic users are tagged and left disabled at the end.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AuthenticatedUser, Role } from '../../src/auth/auth.types';
import { CashRepository } from '../../src/cash/cash.repository';
import { CashService } from '../../src/cash/cash.service';
import { CatalogDb } from '../../src/catalog/shared/catalog-db';
import type { Contract } from '../../src/prisma/contract.d';
import contractJson from '../../src/prisma/contract.json' with { type: 'json' };
import type { Tx } from '../../src/prisma/db-types';

const URL_VAR = 'STOCK_TEST_DATABASE_URL';
const url = process.env[URL_VAR];

function assertIsolated(target: string, mainUrl: string | undefined) {
  const u = new URL(target);
  const name = decodeURIComponent(u.pathname.slice(1));
  const main = mainUrl ? new URL(mainUrl) : null;
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname)) throw new Error(`${URL_VAR}: only a local database is allowed`);
  if ((u.port || '5432') === '5432') throw new Error(`${URL_VAR}: port 5432 is the main PostgreSQL; use the isolated instance (5433)`);
  if (main && (main.port || '5432') === (u.port || '5432') && decodeURIComponent(main.pathname.slice(1)) === name) throw new Error(`${URL_VAR}: same database as DATABASE_URL`);
  if (!/test/i.test(name) || name === 'loja_roupa') throw new Error(`${URL_VAR}: "${name}" does not look like an isolated test database`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TAG = `cxtest${Date.now().toString(36)}`;
let seq = 0;
const key = () => `${TAG}_${randomUUID().replace(/-/g, '')}`;
const reason = (s: string) => `${TAG} ${s}`;

type Client = ReturnType<typeof postgres<Contract>>;

/** CatalogDb on one connection; holdMs keeps the transaction (and its locks) open before COMMIT. */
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

(url ? describe : describe.skip)(`Caixa do PDV: concorrência real (${URL_VAR})`, () => {
  let a: Client;
  let b: Client;
  const users = {} as Record<'owner' | 'manager' | 'seller', AuthenticatedUser>;
  const repo = new CashRepository();
  const cash = (client: Client, holdMs = 0) => new CashService(new ClientDb(client, holdMs), repo);

  async function one<T>(client: Client, sql: (t: Tx) => ReturnType<Tx['raw']['sql']>, row: Record<string, 'pg/int4@1' | 'pg/text@1'>) {
    return new ClientDb(client).run(async (t) => (await t.query(sql(t).returnsRow(row).build()))[0] as T);
  }

  async function user(role: Role): Promise<AuthenticatedUser> {
    const login = `${TAG}-${++seq}`;
    const u = await one<{ id: number }>(a, (t) => t.raw.sql`INSERT INTO "User"(login, name, "passwordHash", role) VALUES (${login}, ${`Caixa ${role}`}, ${'not-a-real-hash'}, ${role}) RETURNING id`, {
      id: 'pg/int4@1',
    });
    return { id: u.id, name: `Caixa ${role}`, login, role };
  }

  const openSession = async (amount = '100.00') => (await cash(a).open({ idempotencyKey: key(), openingAmount: amount, note: reason('abertura') }, users.owner)).session.id;
  const supply = (client: Client, id: number, amount: string, hold = 0, k = key()) => cash(client, hold).supply(id, { idempotencyKey: k, amount, reason: reason('suprimento') }, users.manager);
  const withdraw = (client: Client, id: number, amount: string, hold = 0, k = key()) => cash(client, hold).withdraw(id, { idempotencyKey: k, amount, reason: reason('sangria') }, users.manager);
  const close = (client: Client, id: number, counted: string, hold = 0, k = key(), who: AuthenticatedUser = users.manager) =>
    cash(client, hold).close(id, { idempotencyKey: k, countedAmount: counted, note: reason('fechamento') }, who);

  const openCount = () => one<{ n: number }>(a, (t) => t.raw.sql`SELECT count(*)::int AS n FROM "CashSession" WHERE status = 'OPEN'`, { n: 'pg/int4@1' }).then((r) => r.n);
  const stored = (id: number) =>
    one<{ status: string; supplies: string | null; withdrawals: string | null; expected: string | null; moves: number; live: string }>(
      a,
      (t) => t.raw.sql`SELECT s.status, s."suppliesTotal"::text AS supplies, s."withdrawalsTotal"::text AS withdrawals, s."expectedAmount"::text AS expected,
          (SELECT count(*)::int FROM "CashMovement" m WHERE m."sessionId" = s.id) AS moves,
          (s."openingAmount" + coalesce((SELECT sum(CASE m.type WHEN 'SUPPLY' THEN m.amount ELSE -m.amount END) FROM "CashMovement" m WHERE m."sessionId" = s.id), 0))::text AS live
        FROM "CashSession" s WHERE s.id = ${id}`,
      { status: 'pg/text@1', supplies: 'pg/text@1', withdrawals: 'pg/text@1', expected: 'pg/text@1', moves: 'pg/int4@1', live: 'pg/text@1' },
    );

  beforeAll(async () => {
    assertIsolated(url!, process.env['DATABASE_URL']);
    a = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    b = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    const exists = await one<{ t: string | null }>(a, (t) => t.raw.sql`SELECT to_regclass('"public"."CashSession"')::text AS t`, { t: 'pg/text@1' });
    if (!exists.t) throw new Error(`${URL_VAR}: tabela CashSession ausente — aplique a migration 20261221T1858_pos_cash_sessions no banco isolado antes desta suíte.`);
    if ((await openCount()) > 0) throw new Error(`${URL_VAR}: já existe um caixa aberto no banco isolado; feche-o antes de rodar esta suíte.`);
    users.owner = await user('OWNER');
    users.manager = await user('MANAGER');
    users.seller = await user('SELLER');
  });

  afterEach(async () => {
    // Leave the drawer closed for the next test (single OPEN session per database).
    const open = await one<{ id: number | null }>(a, (t) => t.raw.sql`SELECT max(id) AS id FROM "CashSession" WHERE status = 'OPEN'`, { id: 'pg/int4@1' });
    if (open.id) {
      const s = await stored(open.id);
      await cash(a).close(open.id, { idempotencyKey: key(), countedAmount: s.live, note: reason('limpeza do teste') }, users.owner);
    }
  });

  afterAll(async () => {
    await new ClientDb(a)
      .run((t) => t.execute(t.raw.sql`UPDATE "User" SET active = false WHERE login LIKE ${`${TAG}-%`}`.affectedCount().build()))
      .catch(() => undefined);
    await a?.close();
    await b?.close();
  });

  it('CX01 - duas aberturas simultâneas: exatamente um caixa aberto; a outra é recusada', async () => {
    const [x, y] = await Promise.all([
      settle(cash(a, 300).open({ idempotencyKey: key(), openingAmount: '50.00' }, users.owner)),
      sleep(100).then(() => settle(cash(b).open({ idempotencyKey: key(), openingAmount: '70.00' }, users.seller))),
    ]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    expect([x.code, y.code]).toContain('CASH_ALREADY_OPEN');
    expect(await openCount()).toBe(1);
  });

  it('CX02 - sangrias simultâneas que ultrapassariam o saldo: só uma passa; saldo nunca negativo', async () => {
    const id = await openSession('100.00');
    const [x, y] = await Promise.all([settle(withdraw(a, id, '60.00', 300)), sleep(100).then(() => settle(withdraw(b, id, '60.00')))]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    expect([x.code, y.code]).toContain('INSUFFICIENT_CASH');
    expect((await stored(id)).live).toBe('40.00');
    // Many at once: the total withdrawn never exceeds the balance.
    const many = await Promise.all(Array.from({ length: 6 }, (_, i) => settle(withdraw(i % 2 ? a : b, id, '15.00', 50))));
    expect(many.filter((r) => r.ok)).toHaveLength(2);
    expect((await stored(id)).live).toBe('10.00');
  });

  it('CX03 - suprimentos simultâneos: todos registrados, total exato', async () => {
    const id = await openSession('0');
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => settle(supply(i % 2 ? a : b, id, '10.10', 30))));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await stored(id)).toMatchObject({ moves: 6, live: '60.60' });
  });

  it('CX04 - sangria versus fechamento: o fechamento sempre reflete exatamente as sangrias gravadas', async () => {
    for (const withdrawFirst of [true, false]) {
      const id = await openSession('100.00');
      const w = () => settle(withdraw(a, id, '30.00', withdrawFirst ? 300 : 0));
      const c = () => settle(close(b, id, '70.00', withdrawFirst ? 0 : 300));
      const [rw, rc] = withdrawFirst ? await Promise.all([w(), sleep(100).then(c)]) : await Promise.all([sleep(100).then(w), c()]);
      expect(rc.ok).toBe(true);
      const s = await stored(id);
      expect(s.status).toBe('CLOSED');
      if (withdrawFirst) {
        expect(rw.ok).toBe(true);
        expect(s).toMatchObject({ withdrawals: '30.00', expected: '70.00', moves: 1 });
      } else {
        expect(rw.code).toBe('CASH_SESSION_CLOSED');
        expect(s).toMatchObject({ withdrawals: '0.00', expected: '100.00', moves: 0 });
      }
      expect(s.live).toBe(s.expected);
    }
  });

  it('CX05 - suprimento versus fechamento: nenhum suprimento entra depois do fechamento', async () => {
    for (const supplyFirst of [true, false]) {
      const id = await openSession('10.00');
      const sp = () => settle(supply(a, id, '5.00', supplyFirst ? 300 : 0));
      const c = () => settle(close(b, id, '15.00', supplyFirst ? 0 : 300));
      const [rs, rc] = supplyFirst ? await Promise.all([sp(), sleep(100).then(c)]) : await Promise.all([sleep(100).then(sp), c()]);
      expect(rc.ok).toBe(true);
      const s = await stored(id);
      expect(rs.ok).toBe(supplyFirst);
      if (!supplyFirst) expect(rs.code).toBe('CASH_SESSION_CLOSED');
      expect(s.live).toBe(s.expected);
      expect(s.supplies).toBe(supplyFirst ? '5.00' : '0.00');
    }
  });

  it('CX06 - dois fechamentos simultâneos (inclusive às cegas): um fecha, o outro é recusado sem revelar valores', async () => {
    const id = await openSession('20.00');
    const [x, y] = await Promise.all([settle(close(a, id, '20.00', 300)), sleep(100).then(() => settle(close(b, id, '1.00', 0, key(), users.seller)))]);
    expect(x.ok).toBe(true);
    expect(y).toMatchObject({ ok: false, code: 'CASH_SESSION_CLOSED' });
    expect((await stored(id)).expected).toBe('20.00');
  });

  it('CX07 - reenvio idempotente simultâneo (mesma chave em duas conexões): uma única operação', async () => {
    const kOpen = key();
    const [o1, o2] = await Promise.all([
      cash(a, 300).open({ idempotencyKey: kOpen, openingAmount: '30.00' }, users.owner),
      sleep(100).then(() => cash(b).open({ idempotencyKey: kOpen, openingAmount: '30.00' }, users.owner)),
    ]);
    expect(o2.session.id).toBe(o1.session.id);
    expect([o1.replayed, o2.replayed].map(Number).sort()).toEqual([0, 1]);
    const id = o1.session.id;

    const kSup = key();
    const [s1, s2] = await Promise.all([supply(a, id, '10.00', 300, kSup), sleep(100).then(() => supply(b, id, '10.00', 0, kSup))]);
    expect(s2.movement.id).toBe(s1.movement.id);
    expect([s1.replayed, s2.replayed].map(Number).sort()).toEqual([0, 1]);
    // Reused key with different content, racing: refused.
    const kW = key();
    const [w1, w2] = await Promise.all([settle(withdraw(a, id, '5.00', 300, kW)), sleep(100).then(() => settle(withdraw(b, id, '6.00', 0, kW)))]);
    expect(w1.ok).toBe(true);
    expect(w2.code).toBe('IDEMPOTENCY_KEY_CONFLICT');

    const kClose = key();
    const [c1, c2] = await Promise.all([close(a, id, '35.00', 300, kClose), sleep(100).then(() => close(b, id, '35.00', 0, kClose))]);
    expect([c1.replayed, c2.replayed].map(Number).sort()).toEqual([0, 1]);
    expect(await stored(id)).toMatchObject({ status: 'CLOSED', moves: 2, expected: '35.00' });
  });

  it('CX08 - requisição antiga após abertura de nova sessão: nunca atinge a sessão nova', async () => {
    const old = await openSession('10.00');
    const staleKey = key();
    // The old session closes and a new one opens while a supply for the old one is in flight.
    const [late] = await Promise.all([
      sleep(150).then(() => settle(supply(b, old, '99.00', 0, staleKey))),
      (async () => {
        await close(a, old, '10.00', 100);
        await openSession('0');
      })(),
    ]);
    const fresh = await one<{ id: number }>(a, (t) => t.raw.sql`SELECT id FROM "CashSession" WHERE status = 'OPEN'`, { id: 'pg/int4@1' });
    expect(fresh.id).not.toBe(old);
    expect(late.code).toBe('CASH_SESSION_CLOSED');
    expect(await stored(fresh.id)).toMatchObject({ moves: 0, live: '0.00' });
    expect(await stored(old)).toMatchObject({ moves: 0, expected: '10.00' });
    // Replaying an old opening key returns the OLD (closed) session, never the new one.
    const firstKey = key();
    await close(a, fresh.id, '0.00');
    const s3 = (await cash(a).open({ idempotencyKey: firstKey, openingAmount: '1.00' }, users.owner)).session.id;
    await close(a, s3, '1.00');
    await openSession('0');
    const replay = await cash(b).open({ idempotencyKey: firstKey, openingAmount: '1.00' }, users.owner);
    expect(replay).toMatchObject({ replayed: true, session: { id: s3, status: 'CLOSED' } });
  });
});
