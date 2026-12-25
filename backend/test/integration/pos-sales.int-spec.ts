/**
 * PDV sale finalization (Sprint 08.3.1) over the full HTTP stack, against
 * PostgreSQL, always rolled back (real-auth mode).
 *
 * Requires migration 20261221T2206_pos_sales_payments APPLIED: it alters
 * existing tables (Order, Payment, CashSession, CashMovement) and installs
 * the guard triggers, so it cannot be emulated with temp tables. Skipped
 * otherwise, and skipped when a real cash session is open in the database.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { PasswordService } from '../../src/auth/password.service';
import { normalizeReference, PAYMENT_METHODS, type PaymentMethod } from '../../src/pos/pos-payments';
import { buildCatalogApp, count, type CatalogApp } from './catalog-harness';
import { db, exec, pgFailure, TAG, uid, withRollback, type Tx } from './helpers';
import { migrationState, type MigrationState } from './migration-state';

const PDV_SALES = '20261221T2206_pos_sales_payments';
const PIX_E2E = '20261224T0517_pix_end_to_end_id';
let state: MigrationState;
beforeAll(async () => {
  state = await migrationState(db);
});
afterAll(async () => {
  await db.close();
});

type Role = 'OWNER' | 'MANAGER' | 'SELLER';
const key = () => `${TAG}_${randomUUID().replace(/-/g, '')}`.slice(0, 100);

interface Ctx {
  t: CatalogApp;
  tx: Tx;
  session: number;
}

async function scenario(ctx: TestContext, fn: (c: Ctx) => Promise<void>, opts: { openCash?: boolean; requires?: string } = {}) {
  const required = opts.requires ?? PDV_SALES;
  if (!state.isApplied(required)) return ctx.skip(`requer a migration ${required} aplicada`);
  await withRollback(async (tx) => {
    const t = await buildCatalogApp(tx, { realAuth: true });
    try {
      if ((await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "CashSession" WHERE status = 'OPEN'`)) > 0) {
        ctx.skip('há um caixa aberto neste banco: a suíte não interfere nele');
        return;
      }
      let session = 0;
      if (opts.openCash !== false) {
        const s = await t.as('MANAGER').post('/cash/sessions', { idempotencyKey: key(), openingAmount: '100.00', note: `${TAG} abertura` });
        expect(s.status, JSON.stringify(s.body)).toBe(201);
        session = s.body.session.id;
      }
      await fn({ t, tx, session });
    } finally {
      await t.close();
    }
  });
}

async function product(t: CatalogApp, stock: number, salePrice = '100.00', extra: Record<string, unknown> = {}) {
  const res = await t.as('MANAGER').post('/products', {
    type: 'SIMPLE',
    name: uid('Venda PDV'),
    salePrice,
    visibleOnSite: true,
    variants: [{ color: 'Azul', size: 'M', costPrice: '40.00', ...(stock ? { initialStock: stock } : {}) }],
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.id as number, name: res.body.name as string, variant: res.body.variants[0].id as number };
}

type Line = { productId: number; quantity: number; variantId?: number; components?: { kitComponentId: number; variantId: number }[] };
const line = (p: { id: number; variant: number }, quantity = 1): Line => ({ productId: p.id, variantId: p.variant, quantity });

/** Quote → finalize, with the server fingerprint/total of the reviewed cart. */
async function sell(
  c: Ctx,
  items: Line[],
  payments: object[],
  o: { role?: Role; seller?: Role; discount?: object; authorization?: object; k?: string; customerName?: string; session?: number } = {},
) {
  const role = o.role ?? 'SELLER';
  const sellerId = c.t.users[o.seller ?? role];
  const q = await c.t.as(role).post('/pos/cart/quote', { items, ...(o.discount ? { discount: o.discount } : {}), sellerId, ...(o.authorization ? { authorization: o.authorization } : {}) });
  expect(q.status, JSON.stringify(q.body)).toBe(200);
  const res = await c.t.as(role).post('/pos/sales', {
    idempotencyKey: o.k ?? key(),
    cashSessionId: o.session ?? c.session,
    sellerId,
    items,
    ...(o.discount ? { discount: o.discount } : {}),
    ...(o.authorization ? { authorization: o.authorization } : {}),
    ...(o.customerName ? { customerName: o.customerName } : {}),
    payments,
    expectedFingerprint: q.body.fingerprint,
    expectedTotal: q.body.total,
  });
  return { res, quote: q.body };
}

/** Balances and moving average cost: ProductVariant."costPrice" IS the average (StockService.receive); "averageCost*" exists only in StockMovement. */
async function variant(tx: Tx, id: number) {
  const [r] = await tx.query(
    tx.raw.sql`SELECT "physicalStock" AS p, "reservedStock" AS r, "costPrice"::text AS c FROM "ProductVariant" WHERE id = ${id}`
      .returnsRow({ p: 'pg/int4@1', r: 'pg/int4@1', c: 'pg/text@1' })
      .build(),
  );
  return r!;
}

async function drawer(tx: Tx, session: number) {
  const rows = await tx.query(
    tx.raw.sql`SELECT type, amount::text AS amount, "paymentId" FROM "CashMovement" WHERE "sessionId" = ${session} ORDER BY id`
      .returnsRow({ type: 'pg/text@1', amount: 'pg/text@1', paymentId: 'pg/int4@1' })
      .build(),
  );
  return rows;
}

const counts = async (tx: Tx) => ({
  orders: await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "Order"`),
  payments: await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "Payment"`),
  moves: await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement"`),
  cash: await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "CashMovement"`),
});

const FORBIDDEN = ['costPrice', 'unitCost', 'averageCost', 'margin', 'profit', 'passwordHash', 'tokenHash'];
function keysOf(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      keysOf(x, out);
    }
  }
  return out;
}
const expectNoCost = (body: unknown) => {
  const keys = [...keysOf(body)].map((k) => k.toLowerCase());
  for (const f of FORBIDDEN) expect(keys.some((k) => k.includes(f.toLowerCase())), `payload exposes "${f}"`).toBe(false);
};

/** A MANAGER/OWNER able to authorize (the harness users have no real password). */
async function authorizer(tx: Tx, role: 'MANAGER' | 'OWNER') {
  const login = `aut-${role.toLowerCase()}-${randomUUID().slice(0, 8)}`;
  const password = `Senha-${randomUUID()}`;
  const hash = await new PasswordService().hash(password);
  const [r] = await tx.query(
    tx.raw.sql`INSERT INTO "User"(login, name, "passwordHash", role) VALUES (${login}, ${`Autorizador ${role}`}, ${hash}, ${role}) RETURNING id`.returnsRow({ id: 'pg/int4@1' }).build(),
  );
  return { id: r!.id, login, password };
}

describe('PDV — finalização de vendas (PostgreSQL, rollback)', () => {
  it('S01 - dinheiro com troco: baixa direta do disponível, movimento SALE, só o líquido entra na gaveta', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 5);
      const before = await variant(c.tx, p.variant);
      const { res } = await sell(c, [line(p, 2)], [{ method: 'CASH', amount: '250.00' }], { customerName: 'Maria' });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body).toMatchObject({ change: '50.00', replayed: false, sale: { total: '200.00', subtotal: '200.00', channel: 'PDV', cashReceived: '250.00' } });
      expect(res.body.sale.payments).toEqual([expect.objectContaining({ method: 'CASH', amount: '200.00', receivedAmount: '250.00', changeAmount: '50.00' })]);
      expect(res.body.sale.operator.id).toBe(c.t.users.SELLER);
      expectNoCost(res.body);

      const after = await variant(c.tx, p.variant);
      expect(after).toEqual({ p: before.p - 2, r: 0, c: before.c }); // average cost unchanged on exit
      const [mv] = await c.tx.query(
        c.tx.raw.sql`SELECT type, quantity, "orderId", "userId", "unitCost"::text AS cost FROM "StockMovement" WHERE "variantId" = ${p.variant} ORDER BY id DESC LIMIT 1`
          .returnsRow({ type: 'pg/text@1', quantity: 'pg/int4@1', orderId: 'pg/int4@1', userId: 'pg/int4@1', cost: 'pg/text@1' })
          .build(),
      );
      expect(mv).toMatchObject({ type: 'SALE', quantity: -2, orderId: res.body.sale.id, userId: c.t.users.SELLER });
      expect((await drawer(c.tx, c.session)).filter((m) => m.type === 'SALE').map((m) => m.amount)).toEqual(['200.00']);
      expect(await count(c.tx, c.tx.raw.sql`SELECT count(*)::int AS n FROM "StockReservation" WHERE "orderId" = ${res.body.sale.id}`)).toBe(0);
    });
  });

  it('S02 - misto Pix 100 + dinheiro 100 sobre 150: troco 50, gaveta +50, Pix fora da gaveta', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 3, '150.00');
      const { res } = await sell(c, [line(p)], [
        { method: 'PIX', amount: '100.00', confirmed: true, reference: 'E2E123' },
        { method: 'CASH', amount: '100.00' },
      ]);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body.change).toBe('50.00');
      const byMethod = Object.fromEntries(res.body.sale.payments.map((x: { method: string }) => [x.method, x]));
      expect(byMethod.CASH).toMatchObject({ amount: '50.00', receivedAmount: '100.00', changeAmount: '50.00' });
      expect(byMethod.PIX).toMatchObject({ amount: '100.00', changeAmount: '0.00', reference: 'E2E123' });
      expect((await drawer(c.tx, c.session)).filter((m) => m.type === 'SALE').map((m) => m.amount)).toEqual(['50.00']);

      const cur = await c.t.as('MANAGER').get(`/cash/sessions/${c.session}`);
      expect(cur.body.session).toMatchObject({ cashSalesTotal: '50.00', pixTotal: '100.00', salesTotal: '150.00', salesCount: 1, expectedAmount: '150.00' });
      expect(cur.body.movements.some((m: { type: string }) => m.type === 'SALE')).toBe(false);
    });
  });

  it('S03 - débito à vista e crédito parcelado com centavos indivisíveis; Pix/cartão sem confirmação são recusados', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 5, '100.00');
      const credit = await sell(c, [line(p)], [{ method: 'CREDIT', amount: '100.00', installments: 3, confirmed: true }]);
      expect(credit.res.status, JSON.stringify(credit.res.body)).toBe(201);
      expect(credit.res.body.sale.payments[0]).toMatchObject({ installments: 3, installmentAmounts: ['33.34', '33.33', '33.33'] });
      const debit = await sell(c, [line(p)], [{ method: 'DEBIT', amount: '100.00', confirmed: true }]);
      expect(debit.res.status).toBe(201);
      const before = await counts(c.tx);
      for (const pay of [
        { method: 'PIX', amount: '100.00' },
        { method: 'DEBIT', amount: '100.00', confirmed: true, installments: 2 },
        { method: 'CREDIT', amount: '100.00', confirmed: true, installments: 13 },
        { method: 'PIX', amount: '100.01', confirmed: true },
      ]) {
        const r = await sell(c, [line(p)], [pay]);
        expect(r.res.status, JSON.stringify(pay)).toBe(400);
      }
      const short = await sell(c, [line(p)], [{ method: 'CASH', amount: '99.99' }]);
      expect(short.res.body.code).toBe('INSUFFICIENT_PAYMENT');
      expect(await counts(c.tx)).toEqual(before);
      expect((await drawer(c.tx, c.session)).some((m) => m.type === 'SALE')).toBe(false);
    });
  });

  it('S04 - estoque: respeita reservas (físico 5, reservado 2: vende 3, recusa 4) sem nada gravar', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 5);
      await exec(c.tx, c.tx.raw.sql`UPDATE "ProductVariant" SET "reservedStock" = 2 WHERE id = ${p.variant}`);
      const before = await counts(c.tx);
      const four = await sell(c, [line(p, 4)], [{ method: 'CASH', amount: '400.00' }]);
      expect(four.res.status).toBe(409);
      expect(await counts(c.tx)).toEqual(before);
      const three = await sell(c, [line(p, 3)], [{ method: 'CASH', amount: '300.00' }]);
      expect(three.res.status, JSON.stringify(three.res.body)).toBe(201);
      expect(await variant(c.tx, p.variant)).toMatchObject({ p: 2, r: 2 });
    });
  });

  it('S05 - sem caixa aberto ou com caixa de outra sessão: recusa; caixa fechado durante a revisão: recusa', async (ctx) => {
    await scenario(
      ctx,
      async (c) => {
        const p = await product(c.t, 5);
        const none = await sell(c, [line(p)], [{ method: 'CASH', amount: '100.00' }], { session: 999999 });
        expect(none.res.status).toBe(404);
        const s = await c.t.as('MANAGER').post('/cash/sessions', { idempotencyKey: key(), openingAmount: '0.00' });
        const session = s.body.session.id as number;
        await c.t.as('MANAGER').post(`/cash/sessions/${session}/close`, { idempotencyKey: key(), countedAmount: '0.00' });
        const closed = await sell(c, [line(p)], [{ method: 'CASH', amount: '100.00' }], { session });
        expect(closed.res.status).toBe(409);
        expect(closed.res.body.code).toBe('CASH_SESSION_CLOSED');
      },
      { openCash: false },
    );
  });

  it('S06 - preço alterado após a revisão: conflito estruturado; Pix já confirmado gera aviso de conciliação', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 5);
      const q = await c.t.as('SELLER').post('/pos/cart/quote', { items: [line(p)], sellerId: c.t.users.SELLER });
      // PATCH /products/:id takes the whole product form (name and salePrice are required), as the admin sends it.
      const repriced = await c.t.as('MANAGER').patch(`/products/${p.id}`, { name: p.name, salePrice: '120.00' });
      expect(repriced.status, JSON.stringify(repriced.body)).toBe(200);
      const before = await counts(c.tx);
      const res = await c.t.as('SELLER').post('/pos/sales', {
        idempotencyKey: key(),
        cashSessionId: c.session,
        sellerId: c.t.users.SELLER,
        items: [line(p)],
        payments: [{ method: 'PIX', amount: '100.00', confirmed: true }],
        expectedFingerprint: q.body.fingerprint,
        expectedTotal: q.body.total,
      });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'SALE_REVIEW_REQUIRED', reason: 'PRICES_CHANGED', quote: { total: '120.00' }, reconciliation: { required: true, methods: ['PIX'] } });
      expect(await counts(c.tx)).toEqual(before);
    });
  });

  it('S07 - idempotência: reenvio devolve o original (mesmo após o fechamento); mesma chave com outros dados é conflito', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 5);
      const k = key();
      const first = await sell(c, [line(p)], [{ method: 'CASH', amount: '100.00' }], { k });
      expect(first.res.status).toBe(201);
      const before = await counts(c.tx);
      const again = await sell(c, [line(p)], [{ method: 'CASH', amount: '100.00' }], { k });
      expect(again.res.status).toBe(201);
      expect(again.res.body).toMatchObject({ replayed: true, sale: { id: first.res.body.sale.id } });
      const other = await sell(c, [line(p, 2)], [{ method: 'CASH', amount: '200.00' }], { k });
      expect(other.res.status).toBe(409);
      expect(other.res.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
      expect(await counts(c.tx)).toEqual(before);

      await c.t.as('MANAGER').post(`/cash/sessions/${c.session}/close`, { idempotencyKey: key(), countedAmount: '200.00' });
      const late = await sell(c, [line(p)], [{ method: 'CASH', amount: '100.00' }], { k });
      expect(late.res.body).toMatchObject({ replayed: true, sale: { id: first.res.body.sale.id } });
    });
  });

  it('S08 - desconto acima do limite: autorização gerencial de uso único, vinculada ao carrinho, sem sessão emitida', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 5);
      const discount = { type: 'PERCENT', value: '10' };
      // A refused discount leaves the reviewed total at the full price: the payment covers it, so the refusal is the discount's.
      const denied = await sell(c, [line(p)], [{ method: 'CASH', amount: '100.00' }], { discount });
      expect(denied.res.status).toBe(403);
      expect(denied.res.body.code).toBe('DISCOUNT_REQUIRES_AUTHORIZATION');

      const m = await authorizer(c.tx, 'MANAGER');
      const body = { items: [line(p)], discount, sellerId: c.t.users.SELLER, login: m.login };
      const wrong = await c.t.as('SELLER').post('/pos/discount-authorizations', { ...body, password: 'errada' });
      expect(wrong.status).toBe(403);
      expect(wrong.body.code).toBe('AUTHORIZATION_DENIED');
      const ok = await c.t.as('SELLER').post('/pos/discount-authorizations', { ...body, password: m.password });
      expect(ok.status, JSON.stringify(ok.body)).toBe(201);
      expect(ok.headers['set-cookie']).toBeUndefined();
      expect(JSON.stringify(ok.body)).not.toContain(m.password);
      const authorization = { id: ok.body.authorization.id, token: ok.body.token };

      // Another cart (other quantity) does not match the approval.
      const mismatch = await sell(c, [line(p, 2)], [{ method: 'CASH', amount: '200.00' }], { discount, authorization });
      expect(mismatch.res.status).toBe(409);
      const sale = await sell(c, [line(p)], [{ method: 'CASH', amount: '90.00' }], { discount, authorization });
      expect(sale.res.status, JSON.stringify(sale.res.body)).toBe(201);
      expect(sale.res.body.sale.discount).toMatchObject({ amount: '10.00', authorization: { authorizer: { id: m.id } } });
      const reuse = await sell(c, [line(p)], [{ method: 'CASH', amount: '100.00' }], { discount, authorization });
      expect(reuse.res.status).toBe(409);
      expect(reuse.res.body.code).toBe('AUTHORIZATION_USED');

      // Sprint 08.3.2: a password change (or role/active change, logout) of the authorizer after the grant invalidates it.
      const again = await c.t.as('SELLER').post('/pos/discount-authorizations', { ...body, password: m.password });
      expect(again.status, JSON.stringify(again.body)).toBe(201);
      await c.tx.execute(
        c.tx.raw.sql`UPDATE "User" SET "passwordHash" = ${await new PasswordService().hash(`Nova-${randomUUID()}`)},
            "updatedAt" = GREATEST(clock_timestamp(), "updatedAt" + interval '1 millisecond') WHERE id = ${m.id}`
          .affectedCount()
          .build(),
      );
      const changed = await sell(c, [line(p)], [{ method: 'CASH', amount: '100.00' }], { discount, authorization: { id: again.body.authorization.id, token: again.body.token } });
      expect(changed.res.status).toBe(403);
      expect(changed.res.body.code).toBe('AUTHORIZATION_INVALID');
    });
  });

  it('S09 - 100% só com OWNER e justificativa: total zero, sem pagamento nem entrada de caixa, baixa de estoque feita', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 2);
      const noReason = await sell(c, [line(p)], [], { role: 'OWNER', discount: { type: 'PERCENT', value: '100' } });
      expect(noReason.res.status).toBe(400);
      const cashBefore = (await drawer(c.tx, c.session)).length;
      const ok = await sell(c, [line(p)], [], { role: 'OWNER', discount: { type: 'PERCENT', value: '100', reason: 'Cortesia de troca' } });
      expect(ok.res.status, JSON.stringify(ok.res.body)).toBe(201);
      expect(ok.res.body.sale).toMatchObject({ total: '0.00', fullyDiscounted: true, payments: [] });
      expect((await drawer(c.tx, c.session)).length).toBe(cashBefore);
      expect((await variant(c.tx, p.variant)).p).toBe(1);
      const manager = await sell(c, [line(p)], [{ method: 'CASH', amount: '100.00' }], { role: 'MANAGER', discount: { type: 'PERCENT', value: '100', reason: 'x' } });
      expect(manager.res.status).toBe(403);
    });
  });

  it('S10 - kit com componente compartilhado com item avulso: consome o real, consolidado', async (ctx) => {
    await scenario(ctx, async (c) => {
      const top = await product(c.t, 3, '80.00');
      const bottom = await product(c.t, 3, '70.00');
      const k = await c.t.as('MANAGER').post('/products', {
        type: 'KIT',
        name: uid('Conjunto'),
        salePrice: '130.00',
        kitComponents: [{ componentProductId: top.id, quantity: 1 }, { componentProductId: bottom.id, quantity: 1 }],
      });
      expect(k.status, JSON.stringify(k.body)).toBe(201);
      const comps = await c.tx.query(
        c.tx.raw.sql`SELECT id, "componentProductId" AS p FROM "KitComponent" WHERE "kitProductId" = ${k.body.id} AND "removedAt" IS NULL ORDER BY id`
          .returnsRow({ id: 'pg/int4@1', p: 'pg/int4@1' })
          .build(),
      );
      const kitLine: Line = {
        productId: k.body.id,
        quantity: 2,
        components: comps.map((r) => ({ kitComponentId: r.id, variantId: r.p === top.id ? top.variant : bottom.variant })),
      };
      // 2 kits + 2 avulsas = 4 blusas > 3: recusa tudo.
      const tooMany = await sell(c, [kitLine, line(top, 2)], [{ method: 'CASH', amount: '420.00' }]);
      expect(tooMany.res.status).toBe(409);
      const ok = await sell(c, [kitLine, line(top, 1)], [{ method: 'CASH', amount: '340.00' }]);
      expect(ok.res.status, JSON.stringify(ok.res.body)).toBe(201);
      expect((await variant(c.tx, top.variant)).p).toBe(0);
      expect((await variant(c.tx, bottom.variant)).p).toBe(1);
      const kitItem = ok.res.body.sale.items.find((i: { productId: number }) => i.productId === k.body.id);
      expect(kitItem.variants).toHaveLength(2);
    });
  });

  it('S11 - histórico: gestor vê tudo com filtros; vendedor só as suas, sem totais globais nem custos', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 10);
      const mine = await sell(c, [line(p)], [{ method: 'CASH', amount: '100.00' }]);
      const theirs = await sell(c, [line(p)], [{ method: 'PIX', amount: '100.00', confirmed: true }], { role: 'MANAGER' });
      expect(mine.res.status).toBe(201);
      expect(theirs.res.status).toBe(201);

      const all = await c.t.as('OWNER').get('/pos/sales?method=PIX');
      expect(all.status).toBe(200);
      expect(all.body.items.map((s: { id: number }) => s.id)).toContain(theirs.res.body.sale.id);
      expect(all.body.items.map((s: { id: number }) => s.id)).not.toContain(mine.res.body.sale.id);
      expect(all.body.totalSold).toBeDefined();

      const seller = await c.t.as('SELLER').get('/pos/sales');
      expect(seller.body.totalSold).toBeUndefined();
      expect(seller.body.items.map((s: { id: number }) => s.id)).toEqual([mine.res.body.sale.id]);
      expect((await c.t.as('SELLER').get(`/pos/sales/${theirs.res.body.sale.id}`)).status).toBe(404);
      const detail = await c.t.as('SELLER').get(`/pos/sales/${mine.res.body.sale.id}`);
      expect(detail.status).toBe(200);
      for (const b of [all.body, seller.body, detail.body]) expectNoCost(b);

      // Later product changes never alter history.
      const repriced = await c.t.as('MANAGER').patch(`/products/${p.id}`, { name: p.name, salePrice: '150.00' });
      expect(repriced.status, JSON.stringify(repriced.body)).toBe(200);
      expect(repriced.body.salePrice).toBe('150.00');
      expect((await c.t.as('OWNER').get(`/pos/sales/${mine.res.body.sale.id}`)).body.items[0].unitPrice).toBe('100.00');
    });
  });

  it('S15 - filtros do histórico: combinam-se, somem quando ausentes, e a venda mista aparece uma vez em cada forma', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 10);
      const pix = { method: 'PIX', confirmed: true };
      const sales = [
        await sell(c, [line(p)], [{ method: 'CASH', amount: '100.00' }]),
        await sell(c, [line(p)], [{ ...pix, amount: '100.00' }], { role: 'MANAGER' }),
        await sell(c, [line(p)], [{ ...pix, amount: '60.00' }, { method: 'CASH', amount: '40.00' }], { role: 'MANAGER', seller: 'SELLER' }),
        await sell(c, [line(p)], [{ method: 'CREDIT', amount: '100.00', installments: 2, confirmed: true }]),
        await sell(c, [line(p)], [{ method: 'DEBIT', amount: '100.00', confirmed: true }], { role: 'MANAGER' }),
      ];
      for (const s of sales) expect(s.res.status, JSON.stringify(s.res.body)).toBe(201);
      const [cash, pixOnly, mixed, credit, debit] = sales.map((s) => s.res.body.sale.id as number) as [number, number, number, number, number];
      const mine = new Set([cash, pixOnly, mixed, credit, debit]);
      const { SELLER, MANAGER } = c.t.users;
      const get = async (q: string) => {
        const r = await c.t.as('OWNER').get(`/pos/sales?pageSize=100${q}`);
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        return r.body as { items: { id: number; total: string; businessDate: string }[]; total: number; totalSold: string };
      };
      // The database may hold other sales: only this scenario's are compared.
      const ids = async (q: string) => (await get(q)).items.map((s) => s.id).filter((id) => mine.has(id)).sort((a, b) => a - b);

      expect(await ids('')).toEqual([cash, pixOnly, mixed, credit, debit]);
      expect(await ids('&method=CASH')).toEqual([cash, mixed]);
      expect(await ids('&method=PIX')).toEqual([pixOnly, mixed]);
      expect(await ids('&method=CREDIT')).toEqual([credit]);
      expect(await ids('&method=DEBIT')).toEqual([debit]);
      expect(await ids('&method=NONE')).toEqual([]);
      // Synthetic users exist only here, so count and total are exact.
      const seller = await get(`&sellerId=${SELLER}`);
      expect(seller.items.map((s) => s.id).sort((a, b) => a - b)).toEqual([cash, mixed, credit]);
      expect([seller.total, seller.totalSold]).toEqual([3, '300.00']);
      expect(await ids(`&operatorId=${MANAGER}`)).toEqual([pixOnly, mixed, debit]);
      const combined = await get(`&method=PIX&sellerId=${SELLER}&operatorId=${MANAGER}`);
      expect(combined.items.map((s) => s.id)).toEqual([mixed]);
      // The whole sale counts once, not the part paid with the filtered method.
      expect([combined.total, combined.totalSold]).toEqual([1, '100.00']);
      const day = seller.items[0]!.businessDate;
      expect(await ids(`&from=${day}&to=${day}&method=PIX`)).toEqual([pixOnly, mixed]);
      const empty = await get(`&sellerId=${SELLER}&to=2000-01-01`);
      expect([empty.items.length, empty.total, empty.totalSold]).toEqual([0, 0, '0.00']);
      expect(await ids('')).toEqual([cash, pixOnly, mixed, credit, debit]);
    });
  });

  it('S16 - filtros inválidos: 400 em português, sem erro interno nem detalhe do banco; a transação continua utilizável', async (ctx) => {
    await scenario(ctx, async (c) => {
      const owner = c.t.as('OWNER');
      const paths = ['from=2026-02-31', 'to=2025-02-29', 'from=0000-01-01', 'sellerId=2147483648', 'operatorId=99999999999'].map((q) => `/pos/sales?${q}`);
      for (const path of [...paths, '/pos/sales/2147483648', '/pos/sales/99999999999', '/pos/sales/0', '/pos/sales/-1']) {
        const r = await owner.get(path);
        expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(400);
        expect(JSON.stringify(r.body)).not.toMatch(/internal|sql|postgres|int4|out of range|date\/time/i);
      }
      expect((await owner.get('/pos/sales/2147483647')).status).toBe(404);
      expect((await owner.get('/pos/sales?from=2024-02-29&sellerId=2147483647')).body).toMatchObject({ items: [], total: 0 });
    });
  });

  it('S17 - Pix com EndToEndId: gravado como informado, em venda mista; reenvio e recuperação devolvem a mesma venda', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 9);
      const e2e = 'E12345678202612240130abcDEF12345';
      const pay = (reference: string) => [{ method: 'PIX', amount: '60.00', confirmed: true, reference }, { method: 'CASH', amount: '50.00' }];
      const k = key();
      const first = await sell(c, [line(p)], pay(e2e), { k });
      expect(first.res.status, JSON.stringify(first.res.body)).toBe(201);
      const id = first.res.body.sale.id as number;
      const ref = (b: { payments: { method: string; reference: string | null }[] }) => Object.fromEntries(b.payments.map((x) => [x.method, x.reference]));
      expect(ref(first.res.body.sale)).toEqual({ PIX: e2e, CASH: null });
      const after = await counts(c.tx);
      const again = await sell(c, [line(p)], pay(e2e), { k });
      expect(again.res.body).toMatchObject({ replayed: true, sale: { id } });
      const changed = await sell(c, [line(p)], pay('E12345678202612240130abcDEF12346'), { k });
      expect([changed.res.status, changed.res.body.code]).toEqual([409, 'IDEMPOTENCY_KEY_CONFLICT']);
      const found = await c.t.as('SELLER').get(`/pos/sale-attempts/${k}`);
      expect(found.body).toMatchObject({ status: 'COMPLETED', sale: { id } });
      expect(ref(found.body.sale)).toEqual({ PIX: e2e, CASH: null });
      expect(await counts(c.tx)).toEqual(after);
      // Agent code with letters, pasted with spaces; and the optional reference left out.
      const pasted = await sell(c, [line(p)], [{ method: 'PIX', amount: '100.00', confirmed: true, reference: ' EA1B2C3D4 202612240130 ABCdef00000 ' }]);
      expect(ref(pasted.res.body.sale)).toEqual({ PIX: 'EA1B2C3D4202612240130ABCdef00000' });
      const none = await sell(c, [line(p)], [{ method: 'PIX', amount: '100.00', confirmed: true }]);
      expect(ref(none.res.body.sale)).toEqual({ PIX: null });
      // Same visibility as before: whoever sees the sale sees the reference; nobody else.
      expect(ref((await c.t.as('MANAGER').get(`/pos/sales/${id}`)).body)).toMatchObject({ PIX: e2e });
      const own = await sell(c, [line(p)], [{ method: 'PIX', amount: '100.00', confirmed: true, reference: e2e }], { role: 'MANAGER' });
      const hidden = await c.t.as('SELLER').get(`/pos/sales/${own.res.body.sale.id}`);
      expect(hidden.status).toBeGreaterThanOrEqual(403);
      expect(JSON.stringify(hidden.body)).not.toContain(e2e);
    }, { requires: PIX_E2E });
  });

  it('S18 - referência inválida: 400 sem detalhe do banco nem o valor, e nenhum registro parcial', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 5);
      const before = await counts(c.tx);
      const stock = await variant(c.tx, p.variant);
      const cases: [string, string][] = [
        ['PIX', 'E12345678202613240130abcDEF12345'],
        ['PIX', 'E12345678202602290130abcDEF12345'],
        ['PIX', 'E12345678202612242400abcDEF12345'],
        ['PIX', 'E12345678202612240130abcDEF1234'],
        ['PIX', 'E12345678202612240130abc!EF12345'],
        ['PIX', '4111111111111111'],
        ['DEBIT', 'E12345678202612240130abcDEF12345'],
        ['CREDIT', 'EA1B2C3DX202612240130ABCdef00000'],
        ['CREDIT', '4111 1111 1111 1111'],
      ];
      for (const [method, reference] of cases) {
        const { res } = await sell(c, [line(p)], [{ method, amount: '100.00', confirmed: true, reference }]);
        expect([res.status, res.body.code], `${method} ${reference}`).toEqual([400, 'INVALID_REFERENCE']);
        expect(JSON.stringify(res.body)).not.toMatch(/payment_external|constraint|sql/i);
        expect(JSON.stringify(res.body)).not.toContain(reference);
      }
      // Valid identifier, but not confirmed by the operator: still refused.
      const { res } = await sell(c, [line(p)], [{ method: 'PIX', amount: '100.00', reference: 'E12345678202612240130abcDEF12345' }]);
      expect([res.status, res.body.code]).toEqual([400, 'PAYMENT_NOT_CONFIRMED']);
      expect(await counts(c.tx)).toEqual(before);
      expect(await variant(c.tx, p.variant)).toEqual(stock);
    });
  });

  it('S19 - equivalência: o banco aceita tudo que a API aceita, e recusa os mesmos E2E inválidos e números de cartão', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 2);
      const sale = await sell(c, [line(p)], [{ method: 'CASH', amount: '100.00' }]);
      const order = await c.tx.query(c.tx.raw.sql`INSERT INTO "Order"("idempotencyKey", channel, "customerName", "customerPhone", subtotal, total) SELECT ${key()}, 'SITE', ${'Comprador'}, ${'71999990000'}, subtotal, total FROM "Order" WHERE id = ${sale.res.body.sale.id} RETURNING id`.returnsRow({ id: 'pg/int4@1' }).build());
      /** Constraint broken by a direct INSERT (null: accepted). */
      const inDb = async (method: PaymentMethod, reference: string) => {
        await exec(c.tx, c.tx.raw.sql`SAVEPOINT eq`);
        let broken: string | null = null;
        try {
          await exec(c.tx, c.tx.raw.sql`INSERT INTO "Payment"("idempotencyKey", method, amount, "receivedAmount", "orderId", "externalId")
            VALUES (${key()}, ${method}, 1, CASE WHEN ${method} = 'CASH' THEN 1 END, ${order[0]!.id}, ${reference})`);
        } catch (e) {
          broken = pgFailure(e)?.constraint ?? String(e);
        }
        await exec(c.tx, c.tx.raw.sql`ROLLBACK TO SAVEPOINT eq`);
        return broken;
      };
      const api = (method: PaymentMethod, v: string) => {
        try {
          return normalizeReference(v, method);
        } catch {
          return null;
        }
      };
      const e2e = (agent: string, stamp: string, tail = 'abcDEF12345') => `E${agent}${stamp}${tail}`;
      const strict = [
        ...['202612240130', '202402292359', '202001010000', '209912312359', '202604300000', '209602291200'].map((s) => e2e('12345678', s)),
        ...['202613240130', '202600240130', '202604310130', '202602290130', '202102290130', '202602300130', '202612000130', '202612320130', '202612242400', '202612240160', '201912240130', '210001010000'].map((s) => e2e('12345678', s)),
        ...['', '1', '123456789012'].map((t) => e2e('12345678', '202612240130', t)),
        '4111111111111111',
        'E4111111111111111',
        '378282246310005',
      ];
      let accepted = 0;
      for (const method of PAYMENT_METHODS) {
        for (const v of strict) {
          const ok = method !== 'CASH' && api(method, v) !== null;
          if (ok) accepted++;
          const broken = await inDb(method, v);
          if (ok) expect(broken, `${method} ${v}`).toBeNull();
          else expect(broken, `${method} ${v}`).toMatch(/^payment_external_id_valid/);
        }
        if (method === 'CASH') continue;
        for (const v of ['E2E123', 'NSU 123456', 'Eabcdef1234567890abcdef123456789', 'x'.repeat(60), e2e('A1B2C3D4', '202612240130'), e2e('ABCDEFGH', '202612240130')]) {
          const stored = api(method, v);
          if (stored) expect(await inDb(method, stored), `${method} ${v}`).toBeNull();
        }
      }
      expect(accepted).toBe(6); // only the six valid ones, only as PIX
    }, { requires: PIX_E2E });
  });

  it('S12 - fechamento após vendas: esperado = abertura + suprimentos + dinheiro líquido − sangrias; cego preservado', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 5, '150.00');
      await sell(c, [line(p)], [{ method: 'PIX', amount: '100.00', confirmed: true }, { method: 'CASH', amount: '100.00' }]);
      await c.t.as('MANAGER').post(`/cash/sessions/${c.session}/withdrawals`, { idempotencyKey: key(), amount: '20.00', reason: `${TAG} sangria` });
      const seller = await c.t.as('SELLER').get('/cash/current');
      expect(JSON.stringify(seller.body)).not.toMatch(/cashSalesTotal|pixTotal|salesTotal|expectedAmount/);
      const closed = await c.t.as('MANAGER').post(`/cash/sessions/${c.session}/close`, { idempotencyKey: key(), countedAmount: '130.00' });
      expect(closed.status, JSON.stringify(closed.body)).toBe(200); // closing updates a session (@HttpCode(200)); 201 is only for opening
      expect(closed.body.session).toMatchObject({ expectedAmount: '130.00', difference: '0.00', cashSalesTotal: '50.00', pixTotal: '100.00' });
    });
  });

  it('S13 - recuperação após F5: a tentativa é consultada pela chave, só pelo próprio operador, mesmo após o fechamento', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 5);
      const k = key();
      const unknown = await c.t.as('SELLER').get(`/pos/sale-attempts/${k}`);
      expect(unknown.status).toBe(200);
      expect(unknown.body).toMatchObject({ status: 'NOT_FOUND' });
      const sale = await sell(c, [line(p)], [{ method: 'CASH', amount: '120.00' }], { k });
      expect(sale.res.status).toBe(201);
      const after = await counts(c.tx);

      const found = await c.t.as('SELLER').get(`/pos/sale-attempts/${k}`);
      expect(found.status).toBe(200);
      expect(found.headers['cache-control']).toContain('no-store');
      expect(found.body).toMatchObject({ status: 'COMPLETED', change: '20.00', sale: { id: sale.res.body.sale.id, total: '100.00' } });
      expectNoCost(found.body);
      // Read only: nothing was written by the lookup.
      expect(await counts(c.tx)).toEqual(after);
      // Another operator (even a manager) cannot recover it through the attempt.
      const other = await c.t.as('MANAGER').get(`/pos/sale-attempts/${k}`);
      expect(other.status).toBe(403);
      expect(other.body.code).toBe('SALE_ATTEMPT_FORBIDDEN');
      expect(JSON.stringify(other.body)).not.toContain(String(sale.res.body.sale.total));
      expect((await c.t.as('SELLER').get('/pos/sale-attempts/..%2F..%2Fx')).status).toBe(400);

      // The cash session closed afterwards: the result is still recoverable.
      const closed = await c.t.as('MANAGER').post(`/cash/sessions/${c.session}/close`, { idempotencyKey: key(), countedAmount: '200.00' });
      expect(closed.status, JSON.stringify(closed.body)).toBe(200); // closing updates a session (@HttpCode(200)); 201 is only for opening
      const late = await c.t.as('SELLER').get(`/pos/sale-attempts/${k}`);
      expect(late.body).toMatchObject({ status: 'COMPLETED', sale: { id: sale.res.body.sale.id } });
    });
  });

  it('S14 - custo: a venda registra o custo médio ponderado vigente; entradas posteriores mudam a média, nunca o histórico', async (ctx) => {
    await scenario(ctx, async (c) => {
      const p = await product(c.t, 5); // 5 × 40,00
      const entry = (quantity: number, unitCost: string) => c.t.as('MANAGER').post('/stock/entries', { idempotencyKey: key(), items: [{ variantId: p.variant, quantity, unitCost }] });
      const first = await entry(5, '60.00'); // (5 × 40 + 5 × 60) / 10 = 50,00
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(await variant(c.tx, p.variant)).toEqual({ p: 10, r: 0, c: '50.00' });

      const sale = await sell(c, [line(p, 2)], [{ method: 'CASH', amount: '200.00' }]);
      expect(sale.res.status, JSON.stringify(sale.res.body)).toBe(201);
      expectNoCost(sale.res.body);
      const history = async () => {
        const [r] = await c.tx.query(
          c.tx.raw.sql`SELECT v."unitCost"::text AS sold, m."unitCost"::text AS moved, m."averageCostBefore"::text AS before, m."averageCostAfter"::text AS after
              FROM "OrderItem" i JOIN "OrderItemVariant" v ON v."orderItemId" = i.id JOIN "StockMovement" m ON m."orderId" = i."orderId" AND m."variantId" = v."variantId"
              WHERE i."orderId" = ${sale.res.body.sale.id}`
            .returnsRow({ sold: 'pg/text@1', moved: 'pg/text@1', before: 'pg/text@1', after: 'pg/text@1' })
            .build(),
        );
        return r;
      };
      const frozen = { sold: '50.00', moved: '50.00', before: '50.00', after: '50.00' };
      expect(await history()).toEqual(frozen);
      expect(await variant(c.tx, p.variant)).toEqual({ p: 8, r: 0, c: '50.00' });

      const later = await entry(8, '70.00'); // (8 × 50 + 8 × 70) / 16 = 60,00
      expect(later.status, JSON.stringify(later.body)).toBe(200);
      expect(await variant(c.tx, p.variant)).toEqual({ p: 16, r: 0, c: '60.00' });
      expect(await history()).toEqual(frozen);
    });
  });
});
