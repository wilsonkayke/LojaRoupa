/**
 * PDV sale finalization under REAL concurrency (independent connections, real
 * commits). Only against the isolated test database (STOCK_TEST_DATABASE_URL,
 * port 5433 — never 5432 nor the main database; guard below) with migration
 * 20261221T2206_pos_sales_payments applied. Skipped without the URL.
 *
 *   STOCK_TEST_DATABASE_URL=postgresql://…@localhost:5433/loja_roupa_test npm run test:concurrency
 *
 * Isolation and cleanup (logical, never DELETE/TRUNCATE; financial history is
 * immutable by design and is left as written):
 *  - refuses to start if ANY cash session is open (it would sell into it);
 *  - opens ONE session of its own and closes, through CashService, only the
 *    session ids it opened (PV05 closes its own on purpose);
 *  - creates no held sale; synthetic products are deactivated and users
 *    disabled at the end; pending online orders of PV04 are cancelled.
 *
 * Lock order of a finalization (documented in docs/PDV_SALES.md):
 *   CashSession (FOR UPDATE) → operator/seller User (FOR SHARE, id asc)
 *   → PosDiscountAuthorization (FOR UPDATE) → authorizer User (FOR SHARE)
 *   → overdue Orders (SKIP LOCKED) → StockReservation → ProductVariant (FOR UPDATE, id asc).
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthService } from '../../src/auth/auth.service';
import { PrismaAuthUsersRepository } from '../../src/auth/auth-users.repository';
import { PasswordService } from '../../src/auth/password.service';
import type { AuthenticatedUser, Role } from '../../src/auth/auth.types';
import { CashRepository } from '../../src/cash/cash.repository';
import { CashService } from '../../src/cash/cash.service';
import { ProductsRepository } from '../../src/catalog/products/products.repository';
import { CatalogDb } from '../../src/catalog/shared/catalog-db';
import { OrderDraftService, type DraftOrder } from '../../src/catalog/stock/order-draft.service';
import { ReservationService } from '../../src/catalog/stock/reservation.service';
import { StockRepository } from '../../src/catalog/stock/stock.repository';
import { StockService } from '../../src/catalog/stock/stock.service';
import { StockOperationsService } from '../../src/catalog/stock/stock-operations.service';
import type { AppConfig } from '../../src/config/app-config';
import { EmployeesRepository } from '../../src/employees/employees.repository';
import { EmployeesService } from '../../src/employees/employees.service';
import type { FinalizeSaleDto, PaymentDto, PosQuoteDto } from '../../src/pos/pos.dto';
import { PosAuthorizationAttempts } from '../../src/pos/pos-attempts';
import { PosAuthorizationService } from '../../src/pos/pos-authorization.service';
import { PosCartService, type CartLineInput } from '../../src/pos/pos-cart.service';
import type { DiscountInput } from '../../src/pos/pos-pricing';
import { PosRepository } from '../../src/pos/pos.repository';
import { PosService } from '../../src/pos/pos.service';
import { PosSalesRepository } from '../../src/pos/pos-sales.repository';
import { PosSalesService } from '../../src/pos/pos-sales.service';
import type { Contract } from '../../src/prisma/contract.d';
import contractJson from '../../src/prisma/contract.json' with { type: 'json' };
import type { Tx } from '../../src/prisma/db-types';
import { pgFailure } from '../../src/catalog/shared/db-errors';

const URL_VAR = 'STOCK_TEST_DATABASE_URL';
const url = process.env[URL_VAR];
const MIGRATION = '20261221T2206_pos_sales_payments';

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
const TAG = `pvtest${Date.now().toString(36)}`;
let seq = 0;
const uid = (p: string) => `${p}-${TAG}-${++seq}`.toUpperCase();
const key = () => `${TAG}_${randomUUID().replace(/-/g, '')}`;
const note = (s: string) => `${TAG} ${s}`;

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

/** Fails AFTER order, items, stock exit and the first payment were written (PV09). */
class FailingPaymentsRepository extends PosSalesRepository {
  private calls = 0;
  override async insertPayment(...args: Parameters<PosSalesRepository['insertPayment']>): Promise<number> {
    if (++this.calls > 1) throw new Error('falha simulada no meio da finalização');
    return super.insertPayment(...args);
  }
}

/** A repository whose `step` fails (simulated crash at that point of the finalization; PV15). */
function failingAt(step: 'insertItem' | 'insertItemVariant' | 'insertPayment' | 'insertCashReceipt'): PosSalesRepository {
  const repo = new PosSalesRepository();
  Object.assign(repo, {
    [step]: async () => {
      throw new Error(`falha simulada em ${step}`);
    },
  });
  return repo;
}

const settle = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value, code: undefined as string | undefined }),
    (error: { response?: { code?: string } }) => ({ ok: false as const, value: undefined, code: error?.response?.code ?? (error instanceof Error ? error.message : 'UNKNOWN') }),
  );

(url ? describe : describe.skip)(`PDV — finalização de vendas: concorrência real (${URL_VAR})`, () => {
  let a: Client;
  let b: Client;
  let session = 0;
  const ownSessions: number[] = [];
  const products: number[] = [];
  const onlineOrders: number[] = [];
  const users = {} as Record<'owner' | 'manager' | 'seller' | 'seller2', AuthenticatedUser>;

  const stock = new StockService();
  const reservations = new ReservationService(stock);
  const draft = new OrderDraftService(reservations);
  const posRepo = new PosRepository();
  const cart = new PosCartService(posRepo);
  const attempts = new PosAuthorizationAttempts({ loginRateLimit: { ttlMs: 60_000 } } as AppConfig);
  // Credentials are verified by AuthService in production; here the synthetic managers are "verified" by login.
  // The stamp check (credentialsUnchanged) is covered with real Argon2 users in pos-sales.int-spec (S08); the
  // database-side invalidation ("updatedAt" moved after the grant) is exercised here in PV14.
  const managers = new Map<string, AuthenticatedUser>();
  const auth = {
    verifyCredentials: async (login: string) => (managers.has(login) ? { ...managers.get(login)!, credentialsStamp: 1 } : null),
    credentialsUnchanged: async () => true,
  } as unknown as AuthService;
  const authorizations = (client: Client) => new PosAuthorizationService(new ClientDb(client), auth, attempts, cart, posRepo);
  const sales = (client: Client, holdMs = 0, repo: PosSalesRepository = new PosSalesRepository(), over: { authorizations?: PosAuthorizationService; stock?: StockService } = {}) =>
    new PosSalesService(new ClientDb(client, holdMs), repo, cart, over.authorizations ?? authorizations(client), reservations, over.stock ?? stock);
  /** The PDV's own quote (POST /pos/cart/quote): with an authorization, priced with the authorizer's limit. */
  const pos = (client: Client) => new PosService(new ClientDb(client), new ProductsRepository(), posRepo, cart, authorizations(client));
  const cash = (client: Client, holdMs = 0) => new CashService(new ClientDb(client, holdMs), new CashRepository());
  const ops = (client: Client, holdMs = 0) => new StockOperationsService(new ClientDb(client, holdMs), stock, new StockRepository(), reservations);
  const tx = <T>(client: Client, fn: (t: Tx) => Promise<T>, holdMs = 0) => new ClientDb(client, holdMs).run(fn);

  async function one<T>(client: Client, sql: (t: Tx) => ReturnType<Tx['raw']['sql']>, row: Record<string, 'pg/int4@1' | 'pg/text@1'>) {
    return tx(client, async (t) => (await t.query(sql(t).returnsRow(row).build()))[0] as T);
  }

  async function user(role: Role): Promise<AuthenticatedUser> {
    const login = `${TAG}-${++seq}`;
    const u = await one<{ id: number }>(a, (t) => t.raw.sql`INSERT INTO "User"(login, name, "passwordHash", role) VALUES (${login}, ${`Venda ${role}`}, ${'not-a-real-hash'}, ${role}) RETURNING id`, {
      id: 'pg/int4@1',
    });
    const created: AuthenticatedUser = { id: u.id, name: `Venda ${role}`, login, role };
    if (role === 'MANAGER') managers.set(login, created);
    return created;
  }

  /** Committed SIMPLE product, price 100.00, one variant per stock given. */
  async function product(...physical: number[]) {
    const p = await one<{ id: number }>(a, (t) => t.raw.sql`INSERT INTO "Product"(name, "salePrice", "visibleOnSite") VALUES (${uid('produto')}, ${'100.00'}::numeric, true) RETURNING id`, {
      id: 'pg/int4@1',
    });
    products.push(p.id);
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

  async function kitOf(components: { productId: number; variantId: number }[]) {
    const k = await one<{ id: number }>(a, (t) => t.raw.sql`INSERT INTO "Product"(name, "salePrice", type) VALUES (${uid('kit')}, ${'150.00'}::numeric, 'KIT') RETURNING id`, { id: 'pg/int4@1' });
    products.push(k.id);
    const lines: { kitComponentId: number; variantId: number }[] = [];
    for (const c of components) {
      const r = await one<{ id: number }>(a, (t) => t.raw.sql`INSERT INTO "KitComponent"("kitProductId", "componentProductId", quantity) VALUES (${k.id}, ${c.productId}, 1) RETURNING id`, {
        id: 'pg/int4@1',
      });
      lines.push({ kitComponentId: r.id, variantId: c.variantId });
    }
    return (quantity: number): CartLineInput => ({ productId: k.id, quantity, components: lines });
  }

  const physical = (id: number) =>
    one<{ p: number; r: number; m: number }>(
      a,
      (t) => t.raw.sql`SELECT "physicalStock" AS p, "reservedStock" AS r, (SELECT count(*)::int FROM "StockMovement" m WHERE m."variantId" = v.id AND m.type = 'SALE') AS m
        FROM "ProductVariant" v WHERE v.id = ${id}`,
      { p: 'pg/int4@1', r: 'pg/int4@1', m: 'pg/int4@1' },
    );
  const ledger = () =>
    one<{ orders: number; payments: number; cash: number }>(
      a,
      (t) => t.raw.sql`SELECT (SELECT count(*)::int FROM "Order" WHERE "cashSessionId" IS NOT NULL) AS orders, (SELECT count(*)::int FROM "Payment") AS payments,
          (SELECT count(*)::int FROM "CashMovement" WHERE type = 'SALE') AS cash`,
      { orders: 'pg/int4@1', payments: 'pg/int4@1', cash: 'pg/int4@1' },
    );

  /**
   * The DTO the PDV sends after the review: totals/fingerprint from the server quote. As in the real screen,
   * the authorization goes into the quote; without it the seller's own limit applies, the discount is refused
   * and the "reviewed" total would be the full price — a sale nobody confirmed.
   */
  async function saleDto(items: CartLineInput[], payments: PaymentDto[] | 'cash', o: { k?: string; discount?: DiscountInput; seller?: AuthenticatedUser; authorization?: { id: number; token: string } } = {}) {
    const sellerId = (o.seller ?? users.seller).id;
    const q = await pos(a).quote({ items, sellerId, ...(o.discount ? { discount: o.discount } : {}), ...(o.authorization ? { authorization: o.authorization } : {}) } as PosQuoteDto, users.seller);
    if (o.authorization) expect(q.authorization, 'the reviewed cart must carry a valid authorization').toMatchObject({ status: 'VALID', id: o.authorization.id });
    return {
      idempotencyKey: o.k ?? key(),
      cashSessionId: session,
      sellerId,
      items,
      ...(o.discount ? { discount: o.discount } : {}),
      ...(o.authorization ? { authorization: o.authorization } : {}),
      payments: payments === 'cash' ? [{ method: 'CASH', amount: q.total }] : payments,
      expectedFingerprint: q.fingerprint,
      expectedTotal: q.total,
    } as FinalizeSaleDto;
  }
  const finalize = (client: Client, dto: FinalizeSaleDto, holdMs = 0, who = users.seller, repo?: PosSalesRepository, over: Parameters<typeof sales>[3] = {}) =>
    settle(sales(client, holdMs, repo, over).finalize(dto, who));
  /** Everything a finalization writes, counted (PV15). */
  const footprint = () =>
    one<{ orders: number; items: number; variants: number; payments: number; cash: number; moves: number; used: number }>(
      a,
      (t) => t.raw.sql`SELECT (SELECT count(*)::int FROM "Order" WHERE "cashSessionId" IS NOT NULL) AS orders, (SELECT count(*)::int FROM "OrderItem") AS items,
          (SELECT count(*)::int FROM "OrderItemVariant") AS variants, (SELECT count(*)::int FROM "Payment") AS payments,
          (SELECT count(*)::int FROM "CashMovement" WHERE type = 'SALE') AS cash, (SELECT count(*)::int FROM "StockMovement" WHERE type = 'SALE') AS moves,
          (SELECT count(*)::int FROM "PosDiscountAuthorization" WHERE "usedAt" IS NOT NULL) AS used`,
      { orders: 'pg/int4@1', items: 'pg/int4@1', variants: 'pg/int4@1', payments: 'pg/int4@1', cash: 'pg/int4@1', moves: 'pg/int4@1', used: 'pg/int4@1' },
    );
  /** SQLSTATE of a statement run in its own (committed) transaction on connection b. */
  const sqlState = (sql: (t: Tx) => ReturnType<Tx['raw']['sql']>) =>
    tx(b, (t) => t.execute(sql(t).affectedCount().build())).then(
      () => 'OK',
      (e: unknown) => pgFailure(e)?.sqlState ?? (e instanceof Error ? e.message : 'UNKNOWN'),
    );
  const line = (productId: number, variantId: number, quantity = 1): CartLineInput => ({ productId, variantId, quantity });

  async function openOwnSession() {
    const s = await cash(a).open({ idempotencyKey: key(), openingAmount: '100.00', note: note('abertura') }, users.owner);
    ownSessions.push(s.session.id);
    return s.session.id as number;
  }
  async function closeOwn(id: number) {
    const live = await one<{ live: string; status: string }>(
      a,
      (t) => t.raw.sql`SELECT status, (s."openingAmount" + coalesce((SELECT sum(CASE m.type WHEN 'WITHDRAWAL' THEN -m.amount ELSE m.amount END) FROM "CashMovement" m WHERE m."sessionId" = s.id), 0))::text AS live
        FROM "CashSession" s WHERE s.id = ${id}`,
      { live: 'pg/text@1', status: 'pg/text@1' },
    );
    if (live.status === 'OPEN') await cash(a).close(id, { idempotencyKey: key(), countedAmount: live.live, note: note('limpeza do teste') }, users.owner);
  }

  beforeAll(async () => {
    assertIsolated(url!, process.env['DATABASE_URL']);
    a = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    b = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    const ready = await one<{ t: string | null }>(a, (t) => t.raw.sql`SELECT to_regclass('"public"."PosDiscountAuthorization"')::text AS t`, { t: 'pg/text@1' });
    if (!ready.t) throw new Error(`${URL_VAR}: aplique a migration ${MIGRATION} no banco isolado antes desta suíte.`);
    const open = await one<{ n: number }>(a, (t) => t.raw.sql`SELECT count(*)::int AS n FROM "CashSession" WHERE status = 'OPEN'`, { n: 'pg/int4@1' });
    if (open.n > 0) throw new Error(`${URL_VAR}: já existe um caixa aberto no banco isolado; esta suíte não vende nem fecha caixas de terceiros.`);
    users.owner = await user('OWNER');
    users.manager = await user('MANAGER');
    users.seller = await user('SELLER');
    users.seller2 = await user('SELLER');
    session = await openOwnSession();
  });

  afterAll(async () => {
    try {
      for (const id of ownSessions) await closeOwn(id).catch(() => undefined);
      for (const id of onlineOrders) await tx(a, (t) => reservations.cancelOrder(t, id, users.owner.id, note('limpeza'))).catch(() => undefined);
      await tx(a, (t) => t.execute(t.raw.sql`UPDATE "Product" SET active = false WHERE name LIKE ${`%${TAG.toUpperCase()}%`}`.affectedCount().build())).catch(() => undefined);
      await tx(a, (t) => t.execute(t.raw.sql`UPDATE "User" SET active = false WHERE login LIKE ${`${TAG}-%`}`.affectedCount().build())).catch(() => undefined);
    } finally {
      await a?.close();
      await b?.close();
    }
  });

  it('PV01 - duas vendas da última unidade: exatamente uma vence; estoque nunca negativo', async () => {
    const p = await product(1);
    const items = [line(p.productId, p.variants[0]!)];
    const [x, y] = await Promise.all([finalize(a, await saleDto(items, 'cash'), 300), sleep(100).then(async () => finalize(b, await saleDto(items, 'cash'), 0, users.seller2))]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    expect([x.code, y.code].filter(Boolean)[0]).toMatch(/INSUFFICIENT_AVAILABLE_STOCK|SALE_REVIEW_REQUIRED/);
    expect(await physical(p.variants[0]!)).toMatchObject({ p: 0, r: 0, m: 1 });
  });

  it('PV02 - reenvio simultâneo da mesma venda: uma venda, a outra é repetição do resultado', async () => {
    const p = await product(5);
    const dto = await saleDto([line(p.productId, p.variants[0]!)], 'cash');
    const before = await ledger();
    const [x, y] = await Promise.all([finalize(a, dto, 300), sleep(100).then(() => finalize(b, dto))]);
    expect(x.ok && y.ok).toBe(true);
    expect(x.value!.sale.id).toBe(y.value!.sale.id);
    expect([x.value!.replayed, y.value!.replayed].sort()).toEqual([false, true]);
    const after = await ledger();
    expect(after).toEqual({ orders: before.orders + 1, payments: before.payments + 1, cash: before.cash + 1 });
    expect((await physical(p.variants[0]!)).p).toBe(4);
  });

  it('PV03 - mesma chave com conteúdo diferente: conflito, nada duplicado', async () => {
    const p = await product(5);
    const k = key();
    const [x, y] = await Promise.all([
      finalize(a, await saleDto([line(p.productId, p.variants[0]!, 1)], 'cash', { k }), 300),
      sleep(100).then(async () => finalize(b, await saleDto([line(p.productId, p.variants[0]!, 2)], 'cash', { k }))),
    ]);
    expect(x.ok).toBe(true);
    expect(y).toMatchObject({ ok: false, code: 'IDEMPOTENCY_KEY_CONFLICT' });
    expect((await physical(p.variants[0]!)).p).toBe(4);
  });

  it('PV04 - venda versus reserva on-line da última unidade: nunca as duas', async () => {
    for (const saleFirst of [true, false]) {
      const p = await product(1);
      const order: DraftOrder = { channel: 'SITE', idempotencyKey: key(), customerName: 'Concorrência', customerPhone: '11900000000', items: [{ productId: p.productId, variantId: p.variants[0]!, quantity: 1 }] };
      const dto = await saleDto([line(p.productId, p.variants[0]!)], 'cash');
      const reserve = (hold: number) => settle(tx(b, (t) => draft.createPendingOrder(t, order), hold));
      const [s, r] = saleFirst ? await Promise.all([finalize(a, dto, 300), sleep(100).then(() => reserve(0))]) : await Promise.all([sleep(100).then(() => finalize(a, dto)), reserve(300)]);
      if (r.ok) onlineOrders.push((r.value as { orderId: number }).orderId);
      expect([s.ok, r.ok].filter(Boolean)).toHaveLength(1);
      const st = await physical(p.variants[0]!);
      expect(st.p - st.r).toBe(0);
      expect(st.p).toBeGreaterThanOrEqual(0);
    }
  });

  it('PV05 - venda versus fechamento do caixa: a venda nunca cai em caixa fechado; o fechamento inclui a venda que venceu', async () => {
    const p = await product(5);
    const dto = await saleDto([line(p.productId, p.variants[0]!)], 'cash');
    const [s, c] = await Promise.all([
      finalize(a, dto, 300),
      sleep(100).then(() => settle(cash(b).close(session, { idempotencyKey: key(), countedAmount: '0.00', note: note('fechamento (diferença justificada)') }, users.owner))),
    ]);
    // Sale locked the session first: it commits, then the close sees it in its totals.
    expect(s.ok).toBe(true);
    expect(c.ok).toBe(true);
    const closed = await one<{ status: string; sales: string; n: number }>(
      a,
      (t) => t.raw.sql`SELECT status, "cashSalesTotal"::text AS sales, (SELECT count(*)::int FROM "Order" o WHERE o."cashSessionId" = s.id) AS n FROM "CashSession" s WHERE s.id = ${session}`,
      { status: 'pg/text@1', sales: 'pg/text@1', n: 'pg/int4@1' },
    );
    expect(closed.status).toBe('CLOSED');
    expect(closed.sales).not.toBe('0.00');
    // A sale aimed at the closed session is refused, and never reopens it.
    const late = await finalize(a, await saleDto([line(p.productId, p.variants[0]!)], 'cash'));
    expect(late).toMatchObject({ ok: false, code: 'CASH_SESSION_CLOSED' });
    session = await openOwnSession();
  });

  it('PV06 - venda versus saída manual: o disponível é respeitado pelas duas', async () => {
    const p = await product(2);
    const v = p.variants[0]!;
    const dto = await saleDto([line(p.productId, v, 2)], 'cash');
    const [s, e] = await Promise.all([
      finalize(a, dto, 300),
      sleep(100).then(() => settle(ops(b).exit({ idempotencyKey: key(), outReason: 'LOSS', reason: note('perda'), items: [{ variantId: v, quantity: 1 }] }, users.manager))),
    ]);
    expect([s.ok, e.ok].filter(Boolean)).toHaveLength(1);
    expect((await physical(v)).p).toBeGreaterThanOrEqual(0);
  });

  it('PV07 - kits com componente compartilhado vendidos em paralelo: consumo consolidado sem estoque negativo', async () => {
    const top = await product(3);
    const bottom = await product(10);
    const kit = await kitOf([
      { productId: top.productId, variantId: top.variants[0]! },
      { productId: bottom.productId, variantId: bottom.variants[0]! },
    ]);
    const [x, y] = await Promise.all([
      finalize(a, await saleDto([kit(2)], 'cash'), 300),
      sleep(100).then(async () => finalize(b, await saleDto([kit(1), line(top.productId, top.variants[0]!, 1)], 'cash'), 0, users.seller2)),
    ]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    const t = await physical(top.variants[0]!);
    expect(t.p).toBe(1);
    expect((await physical(bottom.variants[0]!)).p).toBe(x.ok ? 8 : 9);
  });

  it('PV08 - mesma autorização consumida por duas finalizações simultâneas: só uma usa', async () => {
    const p = await product(5);
    const items = [line(p.productId, p.variants[0]!)];
    const discount: DiscountInput = { type: 'PERCENT', value: '10' };
    const granted = await authorizations(a).authorize({ items, discount, sellerId: users.seller.id, login: users.manager.login, password: 'irrelevante' } as never, users.seller);
    const ref = { id: granted.authorization.id, token: granted.token };
    const payments: PaymentDto[] = [{ method: 'CASH', amount: '90.00' } as PaymentDto];
    // Both reviewed while the authorization was still valid; only the finalizations race.
    const first = await saleDto(items, payments, { discount, authorization: ref });
    const second = await saleDto(items, payments, { discount, authorization: ref });
    const [x, y] = await Promise.all([finalize(a, first, 300), sleep(100).then(() => finalize(b, second))]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    expect([x.code, y.code]).toContain('AUTHORIZATION_USED');
    expect((await physical(p.variants[0]!)).p).toBe(4);
  });

  it('PV09 - falha no meio da finalização (após itens, estoque e 1º pagamento): rollback total', async () => {
    const p = await product(5);
    const before = await ledger();
    const dto = await saleDto([line(p.productId, p.variants[0]!)], [
      { method: 'PIX', amount: '40.00', confirmed: true } as PaymentDto,
      { method: 'CASH', amount: '60.00' } as PaymentDto,
    ]);
    const r = await finalize(a, dto, 0, users.seller, new FailingPaymentsRepository());
    expect(r.ok).toBe(false);
    expect(await ledger()).toEqual(before);
    expect(await physical(p.variants[0]!)).toMatchObject({ p: 5, m: 0 });
    // The same attempt succeeds afterwards (nothing half-written blocks the key).
    expect((await finalize(a, dto)).ok).toBe(true);
  });

  it('PV10 - vendas com vários SKUs em ordens opostas: sem deadlock, ambas concluem', async () => {
    const p = await product(5, 5);
    const [v1, v2] = p.variants as [number, number];
    const [x, y] = await Promise.all([
      finalize(a, await saleDto([line(p.productId, v1), line(p.productId, v2)], 'cash'), 300),
      sleep(50).then(async () => finalize(b, await saleDto([line(p.productId, v2), line(p.productId, v1)], 'cash'), 0, users.seller2)),
    ]);
    expect(x.ok && y.ok, `${x.code} ${y.code}`).toBe(true);
    expect((await physical(v1)).p).toBe(3);
    expect((await physical(v2)).p).toBe(3);
  });

  it('PV11 - finalização versus ajuste de inventário: o ajuste com contagem anterior à venda é recusado', async () => {
    const p = await product(6);
    const v = p.variants[0]!;
    // The count form of THIS product: the filter makes it independent of how many products earlier runs left behind.
    const form = await ops(a).listVariants({ productId: p.productId, status: 'all' }, users.manager);
    expect(form.items).toEqual([expect.objectContaining({ variantId: v, physicalStock: 6, stockVersion: expect.any(Number) })]);
    const { stockVersion } = form.items[0] as { stockVersion: number };
    const adjustmentKey = key();
    const dto = await saleDto([line(p.productId, v)], 'cash');
    const [s, adj] = await Promise.all([
      finalize(a, dto, 300),
      sleep(100).then(() => settle(ops(b).adjust({ idempotencyKey: adjustmentKey, reason: note('inventário'), items: [{ variantId: v, countedQuantity: 6, stockVersion }] }, users.manager))),
    ]);
    expect(s.ok).toBe(true);
    expect(adj).toMatchObject({ ok: false, code: 'STOCK_CHANGED' });
    expect((await physical(v)).p).toBe(5);
    // The refused adjustment left nothing: the sale is the only movement and its operation was rolled back.
    const trace = await one<{ moves: number; ops: number }>(
      a,
      (t) => t.raw.sql`SELECT (SELECT count(*)::int FROM "StockMovement" WHERE "variantId" = ${v}) AS moves, (SELECT count(*)::int FROM "StockOperation" WHERE "idempotencyKey" = ${adjustmentKey}) AS ops`,
      { moves: 'pg/int4@1', ops: 'pg/int4@1' },
    );
    expect(trace).toEqual({ moves: 1, ops: 0 });
  });

  it('PV12 - venda repetida após resposta perdida: o reenvio recupera a venda original, sem segunda baixa', async () => {
    const p = await product(3);
    const dto = await saleDto([line(p.productId, p.variants[0]!)], 'cash');
    const first = await finalize(a, dto); // "response lost"
    expect(first.ok).toBe(true);
    const retry = await finalize(b, dto);
    expect(retry.ok).toBe(true);
    expect(retry.value).toMatchObject({ replayed: true, sale: { id: first.value!.sale.id }, change: first.value!.change });
    expect(await physical(p.variants[0]!)).toMatchObject({ p: 2, m: 1 });
  });

  it('PV13 - recuperação após F5: em andamento não é "inexistente"; concluída volta ao operador, inclusive após o fechamento', async () => {
    const p = await product(3);
    const dto = await saleDto([line(p.productId, p.variants[0]!)], [{ method: 'PIX', amount: '100.00', confirmed: true } as PaymentDto]);
    const pending = finalize(a, dto, 700);
    await sleep(250);
    // The finalization still holds the attempt lock: the lookup answers IN_PROGRESS without waiting.
    expect(await sales(b).attempt(dto.idempotencyKey, users.seller)).toMatchObject({ status: 'IN_PROGRESS' });
    const done = await pending;
    expect(done.ok).toBe(true);
    const before = await ledger();
    expect(await sales(b).attempt(dto.idempotencyKey, users.seller)).toMatchObject({ status: 'COMPLETED', sale: { id: done.value!.sale.id } });
    expect(await settle(sales(b).attempt(dto.idempotencyKey, users.seller2))).toMatchObject({ ok: false, code: 'SALE_ATTEMPT_FORBIDDEN' });
    // A failed finalization leaves nothing: NOT_FOUND (all-or-nothing).
    const failed = await saleDto([line(p.productId, p.variants[0]!, 50)], 'cash');
    expect((await finalize(a, failed)).ok).toBe(false);
    expect(await sales(b).attempt(failed.idempotencyKey, users.seller)).toMatchObject({ status: 'NOT_FOUND' });
    // The lookup never writes, never charges.
    expect(await ledger()).toEqual(before);
    expect((await physical(p.variants[0]!)).p).toBe(2);
    // Closed cash session: still recoverable; then a new session for the next tests.
    await closeOwn(session);
    expect(await sales(b).attempt(dto.idempotencyKey, users.seller)).toMatchObject({ status: 'COMPLETED', sale: { id: done.value!.sale.id } });
    session = await openOwnSession();
  });

  it('PV14 - autorizador alterado depois da autorização (senha, perfil, desativação ou logout): a finalização é recusada', async () => {
    const p = await product(5);
    const items = [line(p.productId, p.variants[0]!)];
    const discount: DiscountInput = { type: 'PERCENT', value: '10' };
    const payments = [{ method: 'CASH', amount: '90.00' } as PaymentDto];
    const grant = (by: PosAuthorizationService, m: AuthenticatedUser) => by.authorize({ items, discount, sellerId: users.seller.id, login: m.login, password: 'irrelevante' } as never, users.seller);
    const review = (g: Awaited<ReturnType<typeof grant>>) => saleDto(items, payments, { discount, authorization: { id: g.authorization.id, token: g.token } });
    const refused = async (name: string, dto: FinalizeSaleDto) => {
      const before = await footprint();
      const r = await finalize(a, dto);
      expect(r, `${name}: ${r.code}`).toMatchObject({ ok: false, code: 'AUTHORIZATION_INVALID' });
      expect(await footprint(), name).toEqual(before);
      expect((await physical(p.variants[0]!)).p, name).toBe(5);
    };

    // The real routines (staff management and logout), on another connection, each against its own manager.
    const employees = new EmployeesService(new ClientDb(b), new EmployeesRepository(), new PasswordService());
    const logout = (id: number) => new PrismaAuthUsersRepository(b as never).revokeSessions(id);
    const changes: { name: string; apply: (m: AuthenticatedUser, version: string) => Promise<unknown> }[] = [
      { name: 'senha', apply: (m) => employees.resetPassword(m.id, `Nova-${TAG}-senha`, `Nova-${TAG}-senha`) },
      { name: 'perfil', apply: (m, version) => employees.update(m.id, { name: m.name, login: m.login, role: 'SELLER', version, confirmRoleChange: true }) },
      { name: 'desativação', apply: (m, version) => employees.setActive(m.id, false, version) },
      { name: 'logout', apply: (m) => logout(m.id) },
    ];
    for (const c of changes) {
      const m = await user('MANAGER');
      // Reviewed while the authorization was valid; the authorizer changes before the finalization.
      const dto = await review(await grant(authorizations(a), m));
      await c.apply(m, (await employees.get(m.id)).version);
      await refused(c.name, dto);
    }

    // Logout that starts DURING the grant (authorizer row locked, authorization not inserted yet): it waits,
    // commits after the grant, and must still count as a later change.
    const racing = await user('MANAGER');
    const slowAuth = {
      verifyCredentials: (login: string, password: string) => auth.verifyCredentials(login, password),
      credentialsUnchanged: async () => {
        await sleep(300);
        return true;
      },
    } as unknown as AuthService;
    const [granted] = await Promise.all([
      grant(new PosAuthorizationService(new ClientDb(a), slowAuth, attempts, cart, posRepo), racing),
      sleep(100).then(() => logout(racing.id)),
    ]);
    const other = await user('MANAGER');
    const reviewed = await review(await grant(authorizations(a), other));
    await refused('logout durante a concessão', Object.assign({}, reviewed, { authorization: { id: granted.authorization.id, token: granted.token } }));

    // Control: the very same request, authorizer untouched, is accepted — the refusals above come from the change.
    const ok = await finalize(a, reviewed);
    expect(ok.ok, ok.code).toBe(true);
    expect((await physical(p.variants[0]!)).p).toBe(4);
  });

  it('PV15 - falha em cada etapa intermediária (itens, variantes, pagamento, gaveta, consumo da autorização): rollback integral', async () => {
    const p = await product(20);
    const items = [line(p.productId, p.variants[0]!)];
    const discount: DiscountInput = { type: 'PERCENT', value: '10' };
    const payments = [{ method: 'PIX', amount: '40.00', confirmed: true } as PaymentDto, { method: 'CASH', amount: '60.00' } as PaymentDto];
    const failingConsume = new PosAuthorizationService(new ClientDb(a), auth, attempts, cart, posRepo);
    failingConsume.consume = async () => {
      throw new Error('falha simulada no consumo da autorização');
    };
    const failingStock = new StockService();
    failingStock.sellAvailable = async () => {
      throw new Error('falha simulada na baixa de estoque');
    };
    const cases: { name: string; repo?: PosSalesRepository; over?: Parameters<typeof sales>[3] }[] = [
      { name: 'item', repo: failingAt('insertItem') },
      { name: 'variante', repo: failingAt('insertItemVariant') },
      { name: 'estoque', over: { stock: failingStock } },
      { name: 'pagamento', repo: failingAt('insertPayment') },
      { name: 'gaveta', repo: failingAt('insertCashReceipt') },
      { name: 'autorização', over: { authorizations: failingConsume } },
    ];
    for (const c of cases) {
      const granted = await authorizations(a).authorize({ items, discount, sellerId: users.seller.id, login: users.manager.login, password: 'irrelevante' } as never, users.seller);
      const ref = { id: granted.authorization.id, token: granted.token };
      const dto = await saleDto(items, payments, { discount, authorization: ref });
      const before = await footprint();
      const stockBefore = await physical(p.variants[0]!);
      const r = await finalize(a, dto, 0, users.seller, c.repo, c.over);
      expect(r.ok, c.name).toBe(false);
      expect(r.code, c.name).toMatch(/falha simulada/);
      expect(await footprint(), c.name).toEqual(before);
      expect(await physical(p.variants[0]!), c.name).toEqual(stockBefore);
      // Nothing half-written: the same attempt, authorization included, succeeds afterwards.
      const retry = await finalize(a, dto);
      expect(retry.ok, `${c.name}: ${retry.code}`).toBe(true);
      expect(await footprint(), c.name).toMatchObject({ orders: before.orders + 1, payments: before.payments + 2, cash: before.cash + 1, moves: before.moves + 1, used: before.used + 1 });
    }
  });

  it('PV16 - venda concluída: o banco recusa novos itens, variantes, pagamentos e entradas de caixa vindos de outra transação', async () => {
    const p = await product(3);
    const r = await finalize(a, await saleDto([line(p.productId, p.variants[0]!)], 'cash'));
    expect(r.ok).toBe(true);
    const sale = r.value!.sale;
    const orderId = sale.id;
    const itemId = sale.items[0]!.id;
    const paymentId = sale.payments[0]!.id;
    const before = await footprint();
    expect(await sqlState((t) => t.raw.sql`INSERT INTO "OrderItem"(type, quantity, "unitPrice", "totalPrice", "productName", "orderId", "productId") VALUES ('SIMPLE', 1, ${'1.00'}::numeric, ${'1.00'}::numeric, ${'extra'}, ${orderId}, ${p.productId})`)).toBe('55000');
    expect(
      await sqlState(
        (t) => t.raw.sql`INSERT INTO "OrderItemVariant"(quantity, sku, "productName", color, size, "unitCost", "allocatedTotal", "orderItemId", "variantId")
          VALUES (1, ${'X'}, ${'extra'}, ${'Preto'}, ${'T0'}, ${'1.00'}::numeric, ${'1.00'}::numeric, ${itemId}, ${p.variants[0]!})`,
      ),
    ).toBe('55000');
    expect(
      await sqlState(
        (t) => t.raw.sql`INSERT INTO "Payment"("idempotencyKey", method, status, amount, "changeAmount", "paidAt", "orderId", "receivedById") VALUES (${key()}, 'PIX', 'CONFIRMED', ${'1.00'}::numeric, ${'0.00'}::numeric, now(), ${orderId}, ${users.seller.id})`,
      ),
    ).toBe('55000');
    // A second drawer entry for the same payment: refused (unique paymentId or the receipt guard).
    expect(
      ['23505', '55000'],
    ).toContain(
      await sqlState(
        (t) => t.raw.sql`INSERT INTO "CashMovement"("sessionId", type, amount, reason, "userId", "idempotencyKey", "requestHash", "orderId", "paymentId")
          VALUES (${session}, 'SALE', ${sale.payments[0]!.amount}::numeric, ${'duplicada'}, ${users.seller.id}, ${key()}, ${'c'.repeat(64)}, ${orderId}, ${paymentId})`,
      ),
    );
    expect(await footprint()).toEqual(before);
  });

  it('PV17 - integridade financeira adiada em COMMIT REAL: venda inconsistente é rejeitada por inteiro; a venda correta é confirmada', async () => {
    const trg = await one<{ flags: string }>(
      a,
      (t) => t.raw.sql`SELECT (tgdeferrable::text || '/' || tginitdeferred::text) AS flags FROM pg_trigger WHERE tgname = 'pdv_sale_integrity' AND NOT tgisinternal`,
      { flags: 'pg/text@1' },
    );
    expect(trg.flags).toBe('true/true');
    const p = await product(5);
    /** A repository that skips the early check, so only the COMMIT evaluates the deferred trigger. */
    const commitOnly = (patch: Partial<Record<'complete' | 'insertItemVariant', unknown>>) => {
      const repo = new PosSalesRepository();
      Object.assign(repo, { checkIntegrity: async () => undefined }, patch);
      return repo;
    };
    const before = await footprint();
    // 1) Never sealed (status stays PENDING): refused at COMMIT.
    const unsealed = await finalize(a, await saleDto([line(p.productId, p.variants[0]!)], 'cash'), 0, users.seller, commitOnly({ complete: async () => undefined }));
    expect(unsealed.ok).toBe(false);
    expect(await footprint()).toEqual(before);
    // 2) Allocation broken (sold variant worth 0.00): refused at COMMIT …
    const base = new PosSalesRepository();
    const zeroAllocation = async (t: Tx, row: Parameters<PosSalesRepository['insertItemVariant']>[1]) => base.insertItemVariant(t, { ...row, allocatedTotal: '0.00' });
    const broken = await finalize(a, await saleDto([line(p.productId, p.variants[0]!)], 'cash'), 0, users.seller, commitOnly({ insertItemVariant: zeroAllocation }));
    expect(broken.ok).toBe(false);
    expect(await footprint()).toEqual(before);
    // … and, with the service's early check, before COMMIT, as an explicit integrity error (nothing written either).
    const early = new PosSalesRepository();
    Object.assign(early, { insertItemVariant: zeroAllocation });
    const checked = await finalize(a, await saleDto([line(p.productId, p.variants[0]!)], 'cash'), 0, users.seller, early);
    expect(checked).toMatchObject({ ok: false, code: 'SALE_INTEGRITY_FAILED' });
    expect(await footprint()).toEqual(before);
    // 3) The correct sale (commit-only repository, so the check runs only at COMMIT) is accepted and stays sealed.
    const good = await finalize(a, await saleDto([line(p.productId, p.variants[0]!)], 'cash'), 0, users.seller, commitOnly({}));
    expect(good.ok).toBe(true);
    const status = await one<{ status: string }>(a, (t) => t.raw.sql`SELECT status FROM "Order" WHERE id = ${good.value!.sale.id}`, { status: 'pg/text@1' });
    expect(status.status).toBe('COMPLETED');
    const after = await footprint();
    expect(after.orders).toBe(before.orders + 1);
    expect(after.cash).toBe(before.cash + 1);
  });
});
