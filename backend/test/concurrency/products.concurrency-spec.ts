/**
 * Product registration versus stock under REAL concurrency (independent
 * connections, real commits): SKU and cost are locked by the FIRST movement or
 * sale of a variant, also when that movement commits while an edit is waiting.
 *
 * Only against the isolated test database (STOCK_TEST_DATABASE_URL, never port
 * 5432 nor the main database). Skipped without the URL.
 *
 * Isolation and cleanup (logical, never DELETE/TRUNCATE): products, orders,
 * users and the cash session of PC07 are its own; at the end products are
 * deactivated, users disabled, pending orders cancelled and the session closed.
 *
 * Lock order of an edit: Product (FOR NO KEY UPDATE) → its ProductVariants
 * (FOR UPDATE, ascending id, one statement). Every stock operation and sale
 * also locks variants in ascending id; the FKs they write on Product
 * (FOR KEY SHARE) do not conflict with the edit's Product lock.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthenticatedUser, Role } from '../../src/auth/auth.types';
import { CashRepository } from '../../src/cash/cash.repository';
import { CashService } from '../../src/cash/cash.service';
import type { UpdateProductDto, UpdateVariantDto } from '../../src/catalog/products/products.dto';
import { ProductsRepository } from '../../src/catalog/products/products.repository';
import { ProductsService } from '../../src/catalog/products/products.service';
import { CatalogDb } from '../../src/catalog/shared/catalog-db';
import { pgFailure } from '../../src/catalog/shared/db-errors';
import { OrderDraftService } from '../../src/catalog/stock/order-draft.service';
import { ReservationService } from '../../src/catalog/stock/reservation.service';
import { StockOperationsService } from '../../src/catalog/stock/stock-operations.service';
import { StockRepository } from '../../src/catalog/stock/stock.repository';
import { StockService } from '../../src/catalog/stock/stock.service';
import { PosCartService } from '../../src/pos/pos-cart.service';
import type { FinalizeSaleDto } from '../../src/pos/pos.dto';
import { PosRepository } from '../../src/pos/pos.repository';
import { PosSalesRepository } from '../../src/pos/pos-sales.repository';
import { PosSalesService } from '../../src/pos/pos-sales.service';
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
  if ((u.port || '5432') === '5432') throw new Error(`${URL_VAR}: port 5432 is the main PostgreSQL; use an isolated instance`);
  if (main && (main.port || '5432') === (u.port || '5432') && decodeURIComponent(main.pathname.slice(1)) === name) throw new Error(`${URL_VAR}: same database as DATABASE_URL`);
  if (!/test/i.test(name) || name === 'loja_roupa') throw new Error(`${URL_VAR}: "${name}" does not look like an isolated test database`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TAG = `pctest${Date.now().toString(36)}`;
let seq = 0;
const uid = (p: string) => `${p}-${TAG}-${++seq}`.toUpperCase();
const key = () => `${TAG}_${randomUUID().replace(/-/g, '')}`;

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

/** Pauses after writing a variant, so another transaction can interleave inside a multi-variant edit (PC06). */
class SlowProductsRepository extends ProductsRepository {
  override async updateVariant(...args: Parameters<ProductsRepository['updateVariant']>): Promise<void> {
    await super.updateVariant(...args);
    await sleep(200);
  }
}

/** Pauses with the variants already locked and no item written yet (PC07). */
class SlowSalesRepository extends PosSalesRepository {
  override async insertOrder(...args: Parameters<PosSalesRepository['insertOrder']>) {
    const id = await super.insertOrder(...args);
    await sleep(300);
    return id;
  }
}

/** The same transaction, pausing after each write without result (the order's variant lines; PC09). */
const slowWrites = (t: Tx): Tx =>
  new Proxy(t, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (prop !== 'execute') return value.bind(target) as unknown;
      return async (...args: unknown[]) => {
        const result: unknown = await value.apply(target, args);
        await sleep(200);
        return result;
      };
    },
  });

/** Application code, or the SQLSTATE (40P01 = deadlock), or the message. */
const settle = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value, code: undefined as string | undefined }),
    (error: { response?: { code?: string } }) => ({
      ok: false as const,
      value: undefined,
      code: error?.response?.code ?? pgFailure(error)?.sqlState ?? (error instanceof Error ? error.message : 'UNKNOWN'),
    }),
  );

interface VariantState {
  sku: string;
  cost: string;
  physical: number;
  reserved: number;
  minimum: number;
  moves: number;
  /** Average cost recorded by the last movement; must always be the variant's cost. */
  lastCost: string;
  lastPhysical: number;
}

(url ? describe : describe.skip)(`Cadastro versus estoque: concorrência real (${URL_VAR})`, () => {
  let a: Client;
  let b: Client;
  let manager: AuthenticatedUser;
  let seller: AuthenticatedUser;
  let session = 0;
  const orders: number[] = [];

  const stock = new StockService();
  const reservations = new ReservationService(stock);
  const draft = new OrderDraftService(reservations);
  const cart = new PosCartService(new PosRepository());
  const products = (client: Client, holdMs = 0, repo = new ProductsRepository()) => new ProductsService(new ClientDb(client, holdMs), repo, stock);
  const ops = (client: Client, holdMs = 0) => new StockOperationsService(new ClientDb(client, holdMs), stock, new StockRepository(), reservations);
  const cash = () => new CashService(new ClientDb(a), new CashRepository());
  const tx = <T>(client: Client, fn: (t: Tx) => Promise<T>, holdMs = 0) => new ClientDb(client, holdMs).run(fn);

  async function one<T>(sql: (t: Tx) => ReturnType<Tx['raw']['sql']>, row: Record<string, 'pg/int4@1' | 'pg/text@1'>) {
    return tx(a, async (t) => (await t.query(sql(t).returnsRow(row).build()))[0] as T);
  }

  async function user(role: Role): Promise<AuthenticatedUser> {
    const login = `${TAG}-${++seq}`;
    const u = await one<{ id: number }>((t) => t.raw.sql`INSERT INTO "User"(login, name, "passwordHash", role) VALUES (${login}, ${`Cadastro ${role}`}, ${'not-a-real-hash'}, ${role}) RETURNING id`, { id: 'pg/int4@1' });
    return { id: u.id, name: `Cadastro ${role}`, login, role };
  }

  /** Product registered by the real service; cost 20.00, no movement unless `initialStock`. */
  async function product(variants = 1, initialStock = 0) {
    const doc = await products(a).create(
      {
        type: 'SIMPLE',
        name: uid('produto'),
        salePrice: '100.00',
        visibleOnSite: true,
        variants: Array.from({ length: variants }, (_, i) => ({ color: 'Preto', size: `T${i}`, sku: uid('sku'), costPrice: '20.00', ...(initialStock ? { initialStock } : {}) })),
      } as never,
      manager,
    );
    return { id: doc.id, name: doc.name, variants: doc.variants.map((v) => v.id).sort((x, y) => x - y) };
  }
  type Product = Awaited<ReturnType<typeof product>>;

  const state = (id: number) =>
    one<VariantState>(
      (t) => t.raw.sql`SELECT v.sku, v."costPrice"::text AS cost, v."physicalStock" AS physical, v."reservedStock" AS reserved, v."minimumStock" AS minimum,
          (SELECT count(*)::int FROM "StockMovement" m WHERE m."variantId" = v.id) AS moves,
          coalesce((SELECT m."averageCostAfter"::text FROM "StockMovement" m WHERE m."variantId" = v.id ORDER BY m.id DESC LIMIT 1), '-') AS "lastCost",
          coalesce((SELECT m."physicalStockAfter" FROM "StockMovement" m WHERE m."variantId" = v.id ORDER BY m.id DESC LIMIT 1), 0) AS "lastPhysical"
        FROM "ProductVariant" v WHERE v.id = ${id}`,
      { sku: 'pg/text@1', cost: 'pg/text@1', physical: 'pg/int4@1', reserved: 'pg/int4@1', minimum: 'pg/int4@1', moves: 'pg/int4@1', lastCost: 'pg/text@1', lastPhysical: 'pg/int4@1' },
    );
  const productRow = (id: number) => one<{ name: string; price: string }>((t) => t.raw.sql`SELECT name, "salePrice"::text AS price FROM "Product" WHERE id = ${id}`, { name: 'pg/text@1', price: 'pg/text@1' });

  const entry = (client: Client, ids: number[], unitCost = '25.00', holdMs = 0) =>
    settle(ops(client, holdMs).entry({ idempotencyKey: key(), items: ids.map((variantId) => ({ variantId, quantity: 4, unitCost })) }, manager));
  const editVariant = (client: Client, p: Product, dto: UpdateVariantDto, holdMs = 0) => settle(products(client, holdMs).updateVariant(p.id, p.variants[0]!, dto, manager));
  const editProduct = (client: Client, p: Product, dto: Partial<UpdateProductDto>, holdMs = 0, repo?: ProductsRepository) =>
    settle(products(client, holdMs, repo).update(p.id, { name: p.name, salePrice: '100.00', ...dto } as UpdateProductDto, manager));
  /** PENDING order (site channel) reserving 1 piece of each variant, in the given line order. */
  const order = async (client: Client, p: Product, ids: number[], holdMs = 0, wrap: (t: Tx) => Tx = (t) => t) => {
    const r = await settle(
      tx(client, (t) => draft.createPendingOrder(wrap(t), { channel: 'SITE', idempotencyKey: key(), customerName: 'Concorrência', customerPhone: '11900000000', items: ids.map((variantId) => ({ productId: p.id, variantId, quantity: 1 })) }), holdMs),
    );
    if (r.ok) orders.push(r.value.orderId);
    return r;
  };

  beforeAll(async () => {
    assertIsolated(url!, process.env['DATABASE_URL']);
    a = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    b = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    manager = await user('MANAGER');
    seller = await user('SELLER');
  });

  afterAll(async () => {
    try {
      if (session) await closeSession().catch(() => undefined);
      for (const id of orders) await tx(a, (t) => reservations.cancelOrder(t, id, manager.id, `${TAG} limpeza`)).catch(() => undefined);
      await tx(a, (t) => t.execute(t.raw.sql`UPDATE "Product" SET active = false WHERE name LIKE ${`%${TAG.toUpperCase()}%`}`.affectedCount().build())).catch(() => undefined);
      await tx(a, (t) => t.execute(t.raw.sql`UPDATE "User" SET active = false WHERE login LIKE ${`${TAG}-%`}`.affectedCount().build())).catch(() => undefined);
    } finally {
      await a?.close();
      await b?.close();
    }
  });

  async function closeSession() {
    const live = await one<{ live: string }>(
      (t) => t.raw.sql`SELECT (s."openingAmount" + coalesce((SELECT sum(CASE m.type WHEN 'WITHDRAWAL' THEN -m.amount ELSE m.amount END) FROM "CashMovement" m WHERE m."sessionId" = s.id), 0))::text AS live
        FROM "CashSession" s WHERE s.id = ${session}`,
      { live: 'pg/text@1' },
    );
    await cash().close(session, { idempotencyKey: key(), countedAmount: live.live, note: `${TAG} limpeza` }, manager);
    session = 0;
  }

  it('PC01 - primeira entrada versus alteração de SKU: a edição espera a entrada e é recusada (SKU_LOCKED)', async () => {
    const p = await product();
    const v = p.variants[0]!;
    const before = await state(v);
    expect(before).toMatchObject({ moves: 0, physical: 0, cost: '20.00' });
    const entering = entry(a, [v], '25.00', 400);
    await sleep(150);
    const t0 = Date.now();
    const edit = await editVariant(b, p, { sku: uid('novo') });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(100); // really blocked on the entry's lock
    expect((await entering).ok).toBe(true);
    expect(edit).toMatchObject({ ok: false, code: 'SKU_LOCKED' });
    expect(await state(v)).toMatchObject({ sku: before.sku, cost: '25.00', lastCost: '25.00', physical: 4, lastPhysical: 4, moves: 1 });
  });

  it('PC02 - primeira entrada versus alteração de custo: a edição é recusada (COST_LOCKED) e o custo médio é preservado', async () => {
    const p = await product();
    const v = p.variants[0]!;
    const entering = entry(a, [v], '25.00', 400);
    await sleep(150);
    const edit = await editVariant(b, p, { costPrice: '99.00' });
    expect((await entering).ok).toBe(true);
    expect(edit).toMatchObject({ ok: false, code: 'COST_LOCKED' });
    expect(await state(v)).toMatchObject({ cost: '25.00', lastCost: '25.00', physical: 4, lastPhysical: 4, moves: 1 });
  });

  it('PC03 - primeira movimentação versus edição completa do produto: recusada por inteiro (entrada e reserva de pedido)', async () => {
    // Purchase entry; the refused edit rolls back the product data and the other variant too.
    const p = await product(2);
    const [v1, v2] = p.variants as [number, number];
    const before = [await state(v1), await state(v2)] as const;
    const entering = entry(a, [v2], '25.00', 400);
    await sleep(150);
    const edit = await editProduct(b, p, { name: `${p.name} ALTERADO`, salePrice: '150.00', variantChanges: [{ id: v1, sku: uid('novo') }, { id: v2, sku: uid('novo'), costPrice: '99.00' }] });
    expect((await entering).ok).toBe(true);
    expect(edit).toMatchObject({ ok: false, code: 'SKU_LOCKED' });
    expect(await productRow(p.id)).toEqual({ name: p.name, price: '100.00' });
    expect(await state(v1)).toEqual(before[0]);
    expect(await state(v2)).toMatchObject({ sku: before[1].sku, cost: '25.00', lastCost: '25.00', physical: 4, moves: 1 });

    // Order reservation: the variant's first history is an order line plus a RESERVE movement.
    const q = await product();
    const w = q.variants[0]!;
    // Pieces without history (as rows older than the movements table): only the order creates it.
    await tx(a, (t) => t.execute(t.raw.sql`UPDATE "ProductVariant" SET "physicalStock" = 3 WHERE id = ${w}`.affectedCount().build()));
    const sku = (await state(w)).sku;
    const reserving = order(a, q, [w], 400);
    await sleep(150);
    const late = await editVariant(b, q, { sku: uid('novo') });
    expect((await reserving).ok).toBe(true);
    expect(late).toMatchObject({ ok: false, code: 'SKU_LOCKED' });
    expect(await state(w)).toMatchObject({ sku, cost: '20.00', physical: 3, reserved: 1, moves: 1 });
  });

  it('PC04 - edição concluída antes da movimentação: SKU e custo novos valem, e a entrada parte deles', async () => {
    const p = await product();
    const v = p.variants[0]!;
    const sku = uid('novo');
    const editing = editVariant(a, p, { sku, costPrice: '30.00' }, 400);
    await sleep(150);
    const t0 = Date.now();
    const entering = await entry(b, [v], '25.00');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(100); // the entry waited for the edit
    expect((await editing).ok).toBe(true);
    expect(entering.ok).toBe(true);
    expect(entering.value!.movements).toEqual([expect.objectContaining({ averageCostBefore: '30.00', averageCostAfter: '25.00', physicalStockBefore: 0, physicalStockAfter: 4 })]);
    expect(await state(v)).toMatchObject({ sku, cost: '25.00', lastCost: '25.00', physical: 4, moves: 1 });
    // From now on the history locks both.
    expect(await editVariant(a, p, { sku: uid('novo') })).toMatchObject({ ok: false, code: 'SKU_LOCKED' });
    expect(await editVariant(a, p, { costPrice: '30.00' })).toMatchObject({ ok: false, code: 'COST_LOCKED' });
  });

  it('PC05 - campos permitidos continuam editáveis com movimentação em curso; saldo, custo e histórico preservados', async () => {
    const p = await product(1, 5);
    const v = p.variants[0]!;
    const before = await state(v);
    expect(before).toMatchObject({ moves: 1, physical: 5, cost: '20.00' });
    const leaving = settle(ops(a, 400).exit({ idempotencyKey: key(), outReason: 'LOSS', reason: `${TAG} perda`, items: [{ variantId: v, quantity: 2 }] }, manager));
    await sleep(150);
    const name = `${p.name} NOVO`;
    // Same SKU and cost sent back by the form are not a change.
    const edit = await editProduct(b, p, { name, salePrice: '120.00', variantChanges: [{ id: v, sku: before.sku, costPrice: '20.00', barcode: uid('ean'), minimumStock: 7 }] });
    expect((await leaving).ok).toBe(true);
    expect(edit.ok, edit.code).toBe(true);
    expect(await productRow(p.id)).toEqual({ name, price: '120.00' });
    expect(await state(v)).toEqual({ ...before, minimum: 7, physical: 3, lastPhysical: 3, moves: 2 });
  });

  it('PC06 - edição de várias variações em ordem inversa versus entrada com os mesmos SKUs: sem deadlock', async () => {
    const p = await product(2, 5);
    const [v1, v2] = p.variants as [number, number];
    const editing = editProduct(a, p, { variantChanges: [{ id: v2, minimumStock: 8 }, { id: v1, minimumStock: 9 }] }, 0, new SlowProductsRepository());
    await sleep(100);
    const entering = await entry(b, [v1, v2], '20.00');
    const edit = await editing;
    expect([edit.code, entering.code]).toEqual([undefined, undefined]);
    expect(await state(v1)).toMatchObject({ minimum: 9, physical: 9, lastPhysical: 9, moves: 2 });
    expect(await state(v2)).toMatchObject({ minimum: 8, physical: 9, lastPhysical: 9, moves: 2 });
  });

  it('PC07 - edição do produto durante uma venda do PDV: sem deadlock; as duas concluem', async () => {
    const open = await one<{ n: number }>((t) => t.raw.sql`SELECT count(*)::int AS n FROM "CashSession" WHERE status = 'OPEN'`, { n: 'pg/int4@1' });
    if (open.n > 0) throw new Error(`${URL_VAR}: já existe um caixa aberto no banco isolado; esta suíte não vende nele.`);
    const p = await product(1, 5);
    const v = p.variants[0]!;
    session = (await cash().open({ idempotencyKey: key(), openingAmount: '100.00', note: `${TAG} abertura` }, manager)).session.id;
    const items = [{ productId: p.id, variantId: v, quantity: 1 }];
    const quote = await tx(a, (t) => cart.quote(t, { items, discount: null }, seller));
    const sales = new PosSalesService(new ClientDb(a), new SlowSalesRepository(), cart, {} as never, reservations, stock);
    const selling = settle(
      sales.finalize(
        { idempotencyKey: key(), cashSessionId: session, sellerId: seller.id, items, payments: [{ method: 'CASH', amount: '100.00' }], expectedFingerprint: quote.fingerprint, expectedTotal: quote.total } as FinalizeSaleDto,
        seller,
      ),
    );
    await sleep(150); // the sale holds the variant and has not written its items yet
    const edit = await editProduct(b, p, { salePrice: '130.00', variantChanges: [{ id: v, minimumStock: 6 }] });
    const sale = await selling;
    expect([sale.code, edit.code]).toEqual([undefined, undefined]);
    expect(sale.value!.sale.total).toBe('100.00');
    expect(await productRow(p.id)).toMatchObject({ price: '130.00' });
    expect(await state(v)).toMatchObject({ minimum: 6, physical: 4, lastPhysical: 4, moves: 2, cost: '20.00' });
    await closeSession();
  });

  it('PC08 - disputas sem tempo forçado: resultado sempre equivalente a uma ordem sequencial, sem deadlock', async () => {
    for (let i = 0; i < 12; i++) {
      // First entry against an edit of SKU and cost.
      const p = await product();
      const v = p.variants[0]!;
      const old = (await state(v)).sku;
      const sku = uid('novo');
      const [edit, entering] = await Promise.all([editVariant(a, p, { sku, costPrice: '99.00' }), entry(b, [v], '25.00')]);
      expect(entering.ok, entering.code).toBe(true);
      if (!edit.ok) expect(edit.code).toBe('SKU_LOCKED');
      expect(await state(v)).toMatchObject({ sku: edit.ok ? sku : old, cost: '25.00', lastCost: '25.00', physical: 4, moves: 1 });
      expect(entering.value!.movements[0]).toMatchObject({ averageCostBefore: edit.ok ? '99.00' : '20.00' });

      // Order with lines in descending id against an edit of the same variants.
      const q = await product(3, 5);
      const [reserved, multi] = await Promise.all([
        order(a, q, [...q.variants].reverse()),
        editProduct(b, q, { variantChanges: q.variants.map((id) => ({ id, minimumStock: 6 })) }),
      ]);
      expect([reserved.code, multi.code]).toEqual([undefined, undefined]);
      for (const id of q.variants) expect(await state(id)).toMatchObject({ minimum: 6, physical: 5, reserved: 1, moves: 2 });
    }
  });

  it('PC09 - pedido gravando linhas em ordem inversa versus edição das mesmas variações: sem deadlock', async () => {
    const p = await product(3, 5);
    const reserving = order(a, p, [...p.variants].reverse(), 0, slowWrites);
    await sleep(100); // the first line (highest id) is written, the others are not
    const edit = await editProduct(b, p, { variantChanges: p.variants.map((id) => ({ id, minimumStock: 6 })) });
    const reserved = await reserving;
    expect([reserved.code, edit.code]).toEqual([undefined, undefined]);
    for (const id of p.variants) expect(await state(id)).toMatchObject({ minimum: 6, physical: 5, reserved: 1, moves: 2 });
  });
});
