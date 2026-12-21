/**
 * PDV cash drawer (/cash) over the full HTTP stack, against PostgreSQL,
 * always rolled back (real-auth mode: sessions checked against the "User"
 * rows of the test transaction). With migration 20261221T1858_pos_cash_sessions
 * pending, the cash tables exist as temp tables of the transaction (no
 * guard triggers there: those are covered by db-integrity T19).
 *
 * The suite needs "no cash session open" in the database it runs on: if the
 * store left one open, the tests are skipped instead of interfering with it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, type TestContext } from 'vitest';
import { buildCatalogApp, count, type CatalogApp } from './catalog-harness';
import { db, exec, TAG, uid, withRollback, type Tx } from './helpers';

afterAll(async () => {
  await db.close();
});

/** Tagged idempotency key (rollback evidence finds any leftover). */
const key = () => `${TAG}_${randomUUID().replace(/-/g, '')}`.slice(0, 100);
const note = (s: string) => `${TAG} ${s}`;

async function scenario(ctx: TestContext, fn: (t: CatalogApp, tx: Tx) => Promise<void>) {
  await withRollback(async (tx) => {
    const t = await buildCatalogApp(tx, { realAuth: true });
    try {
      if ((await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "CashSession" WHERE status = 'OPEN'`)) > 0) {
        ctx.skip('há um caixa aberto neste banco: a suíte não interfere nele');
        return;
      }
      await fn(t, tx);
    } finally {
      await t.close();
    }
  });
}

const FINANCIAL = /openingAmount|suppliesTotal|withdrawalsTotal|expectedAmount|countedAmount|difference|closingNote|movements|amount/i;

const open = (t: CatalogApp, role: 'OWNER' | 'MANAGER' | 'SELLER', openingAmount = '100.00', k = key()) =>
  t.as(role).post('/cash/sessions', { idempotencyKey: k, openingAmount, note: note('abertura') });
const move = (t: CatalogApp, role: 'OWNER' | 'MANAGER' | 'SELLER', sessionId: number, kind: 'supplies' | 'withdrawals', amount: string, k = key(), reason = note('motivo')) =>
  t.as(role).post(`/cash/sessions/${sessionId}/${kind}`, { idempotencyKey: k, amount, reason });
const close = (t: CatalogApp, role: 'OWNER' | 'MANAGER' | 'SELLER', sessionId: number, countedAmount: string, n?: string, k = key()) =>
  t.as(role).post(`/cash/sessions/${sessionId}/close`, { idempotencyKey: k, countedAmount, ...(n ? { note: n } : {}) });

async function sideEffects(tx: Tx) {
  return {
    movements: await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement"`),
    reservations: await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockReservation"`),
    orders: await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "Order"`),
    payments: await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "Payment"`),
    stock: await count(tx, tx.raw.sql`SELECT coalesce(sum("physicalStock" + "reservedStock"), 0)::int AS n FROM "ProductVariant"`),
  };
}

describe('Caixa do PDV (/cash) + PostgreSQL (rollback)', () => {
  it('C01 - autenticação e permissões: anônimo 401; vendedor sem sangria, suprimento, histórico ou valores', async (ctx) => {
    await scenario(ctx, async (t) => {
      const anon = t.as(null);
      for (const res of [
        await anon.get('/cash/current'),
        await anon.post('/cash/sessions', { idempotencyKey: key(), openingAmount: '0' }),
        await anon.get('/cash/sessions'),
        await anon.post('/cash/sessions/1/close', { idempotencyKey: key(), countedAmount: '0', note: 'x' }),
      ])
        expect(res.status).toBe(401);

      const closed = await t.as('SELLER').get('/cash/current');
      expect(closed.body).toEqual({ open: false, session: null });

      const s = await open(t, 'OWNER', '150.00');
      expect(s.status, JSON.stringify(s.body)).toBe(201);
      const id = s.body.session.id as number;
      await move(t, 'OWNER', id, 'supplies', '25.00');

      const seller = t.as('SELLER');
      const cur = await seller.get('/cash/current');
      expect(cur.status).toBe(200);
      expect(cur.body.open).toBe(true);
      expect(Object.keys(cur.body.session).sort()).toEqual(['businessDate', 'closedAt', 'fromPreviousDay', 'id', 'openedAt', 'openedBy', 'status']);
      expect(JSON.stringify(cur.body)).not.toMatch(FINANCIAL);
      for (const res of [
        await move(t, 'SELLER', id, 'supplies', '1.00'),
        await move(t, 'SELLER', id, 'withdrawals', '1.00'),
        await seller.get('/cash/sessions'),
        await seller.get(`/cash/sessions/${id}`),
      ])
        expect(res.status).toBe(403);

      // OWNER and MANAGER see the indicators.
      for (const role of ['OWNER', 'MANAGER'] as const) {
        const full = await t.as(role).get('/cash/current');
        expect(full.body.session).toMatchObject({ openingAmount: '150.00', suppliesTotal: '25.00', withdrawalsTotal: '0.00', expectedAmount: '175.00', openedBy: { id: t.users.OWNER } });
        expect(full.body.movements).toHaveLength(1);
      }
    });
  });

  it('C02 - abertura: saldo zero, abertura duplicada recusada, reenvio idempotente e chave com outros dados', async (ctx) => {
    await scenario(ctx, async (t) => {
      expect((await open(t, 'OWNER', '-1')).status).toBe(400);
      expect((await open(t, 'OWNER', '1,50')).status).toBe(400);
      expect((await open(t, 'OWNER', '10.999')).status).toBe(400);
      expect((await t.as('OWNER').post('/cash/sessions', { idempotencyKey: 'curta', openingAmount: '0' })).status).toBe(400);
      // The operator is the session user: a forged user id is not even accepted.
      expect((await t.as('OWNER').post('/cash/sessions', { idempotencyKey: key(), openingAmount: '0', openedById: t.users.SELLER })).status).toBe(400);

      const k = key();
      const first = await open(t, 'MANAGER', '0', k);
      expect(first.status).toBe(201);
      expect(first.body).toMatchObject({ replayed: false, session: { status: 'OPEN', openingAmount: '0.00', expectedAmount: '0.00', openedBy: { id: t.users.MANAGER } } });
      const again = await open(t, 'MANAGER', '0', k);
      expect(again.body).toMatchObject({ replayed: true, session: { id: first.body.session.id } });
      expect((await open(t, 'MANAGER', '5.00', k)).body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
      const dup = await open(t, 'OWNER', '0');
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('CASH_ALREADY_OPEN');
      expect((await open(t, 'SELLER', '0')).body.code).toBe('CASH_ALREADY_OPEN');
    });
  });

  it('C03 - suprimentos e sangrias: valores positivos, justificativa, saldo insuficiente e idempotência', async (ctx) => {
    await scenario(ctx, async (t) => {
      const id = (await open(t, 'OWNER', '100.00')).body.session.id as number;
      expect((await move(t, 'OWNER', id, 'supplies', '0')).body.code).toBe('AMOUNT_NOT_POSITIVE');
      expect((await move(t, 'OWNER', id, 'supplies', '-5')).status).toBe(400);
      expect((await move(t, 'OWNER', id, 'supplies', '5.00', key(), '   ')).status).toBe(400);

      const k = key();
      const sup = await move(t, 'MANAGER', id, 'supplies', '50.5', k);
      expect(sup.status, JSON.stringify(sup.body)).toBe(201);
      expect(sup.body).toMatchObject({ replayed: false, movement: { type: 'SUPPLY', amount: '50.50', user: { id: t.users.MANAGER } }, session: { expectedAmount: '150.50' } });
      expect((await move(t, 'MANAGER', id, 'supplies', '50.5', k)).body).toMatchObject({ replayed: true, movement: { id: sup.body.movement.id } });
      expect((await move(t, 'MANAGER', id, 'supplies', '60.00', k)).body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
      // Same key by another operator is a different request.
      expect((await move(t, 'OWNER', id, 'supplies', '50.5', k)).body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');

      const over = await move(t, 'OWNER', id, 'withdrawals', '150.51');
      expect(over.status).toBe(409);
      expect(over.body.code).toBe('INSUFFICIENT_CASH');
      const w = await move(t, 'OWNER', id, 'withdrawals', '150.50');
      expect(w.body.session).toMatchObject({ withdrawalsTotal: '150.50', expectedAmount: '0.00' });
      expect((await move(t, 'OWNER', id, 'withdrawals', '0.01')).body.code).toBe('INSUFFICIENT_CASH');
      expect((await move(t, 'OWNER', 999999999, 'supplies', '1.00')).status).toBe(404);
    });
  });

  it('C04 - fechamento pelo gerente: divergência justificada, valores preservados, caixa encerrado e requisição antiga', async (ctx) => {
    await scenario(ctx, async (t) => {
      const id = (await open(t, 'OWNER', '100.00')).body.session.id as number;
      await move(t, 'OWNER', id, 'supplies', '20.00');
      await move(t, 'OWNER', id, 'withdrawals', '30.00');

      const unjustified = await close(t, 'MANAGER', id, '85.00');
      expect(unjustified.body.code).toBe('CLOSING_NOTE_REQUIRED');
      expect(unjustified.body.message).toContain('falta');
      const k = key();
      const closed = await close(t, 'MANAGER', id, '85.00', note('faltaram 5 reais'), k);
      expect(closed.status, JSON.stringify(closed.body)).toBe(200);
      expect(closed.body.session).toMatchObject({
        status: 'CLOSED',
        expectedAmount: '90.00',
        countedAmount: '85.00',
        difference: '-5.00',
        suppliesTotal: '20.00',
        withdrawalsTotal: '30.00',
        blindClose: false,
        closedBy: { id: t.users.MANAGER },
      });
      expect((await close(t, 'MANAGER', id, '85.00', note('faltaram 5 reais'), k)).body.replayed).toBe(true);
      expect((await close(t, 'MANAGER', id, '90.00', undefined, k)).body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
      expect((await close(t, 'OWNER', id, '90.00')).body.code).toBe('CASH_SESSION_CLOSED');
      expect((await move(t, 'OWNER', id, 'supplies', '1.00')).body.code).toBe('CASH_SESSION_CLOSED');
      expect((await move(t, 'OWNER', id, 'withdrawals', '1.00')).body.code).toBe('CASH_SESSION_CLOSED');
      expect((await t.as('OWNER').get('/cash/current')).body.open).toBe(false);

      // A new sequential session the same day; a stale request for the old one never reaches it.
      const next = (await open(t, 'OWNER', '0')).body.session.id as number;
      expect(next).not.toBe(id);
      expect((await move(t, 'OWNER', id, 'supplies', '10.00')).body.code).toBe('CASH_SESSION_CLOSED');
      expect((await t.as('OWNER').get('/cash/current')).body.session).toMatchObject({ id: next, suppliesTotal: '0.00' });
      // Exact closing needs no note; surplus is recorded.
      expect((await close(t, 'OWNER', next, '0.00')).body.session).toMatchObject({ difference: '0.00', closingNote: null });
      const third = (await open(t, 'OWNER', '10.00')).body.session.id as number;
      expect((await close(t, 'OWNER', third, '12.00', note('sobra'))).body.session).toMatchObject({ difference: '2.00' });

      // History keeps the closing values.
      const detail = await t.as('OWNER').get(`/cash/sessions/${id}`);
      expect(detail.body.session).toMatchObject({ expectedAmount: '90.00', countedAmount: '85.00', difference: '-5.00' });
      expect(detail.body.movements.map((m: { type: string }) => m.type)).toEqual(['SUPPLY', 'WITHDRAWAL']);
    });
  });

  it('C05 - fechamento às cegas pelo vendedor: observação obrigatória, nada que revele o esperado e divergência só para gerentes', async (ctx) => {
    await scenario(ctx, async (t, tx) => {
      const opened = await open(t, 'SELLER', '80.00');
      expect(opened.status).toBe(201);
      expect(JSON.stringify(opened.body)).not.toMatch(FINANCIAL);
      const id = opened.body.session.id as number;
      await move(t, 'OWNER', id, 'supplies', '20.00');

      // Without the conference note: the same refusal whatever the counted amount (right or wrong).
      const right = await close(t, 'SELLER', id, '100.00');
      const wrong = await close(t, 'SELLER', id, '7.00');
      expect(right.status).toBe(400);
      expect(right.body).toEqual(wrong.body);
      expect(right.body.code).toBe('CLOSING_NOTE_REQUIRED');
      expect(JSON.stringify(right.body)).not.toMatch(/100|esperado|falta|sobra/i);

      const k = key();
      const res = await close(t, 'SELLER', id, '93.00', note('conferido duas vezes'), k);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(Object.keys(res.body.session).sort()).toEqual(['businessDate', 'closedAt', 'closedBy', 'fromPreviousDay', 'id', 'openedAt', 'openedBy', 'status']);
      expect(JSON.stringify(res.body)).not.toMatch(FINANCIAL);
      expect(JSON.stringify(res.body)).not.toMatch(/-7|7\.00|100\.00/);
      // Retries reveal nothing either.
      expect(JSON.stringify((await close(t, 'SELLER', id, '93.00', note('conferido duas vezes'), k)).body)).not.toMatch(FINANCIAL);
      const probe = await close(t, 'SELLER', id, '100.00', note('outra tentativa'));
      expect(probe.body.code).toBe('CASH_SESSION_CLOSED');
      expect(JSON.stringify(probe.body)).not.toMatch(/100|93|-7|esperado/);

      // Recorded internally, visible to managers only.
      const rows = await tx.query(
        tx.raw.sql`SELECT difference::text AS d, "blindClose" AS b, "closedById" AS u FROM "CashSession" WHERE id = ${id}`
          .returnsRow({ d: 'pg/text@1', b: 'pg/bool@1', u: 'pg/int4@1' })
          .build(),
      );
      expect(rows[0]).toEqual({ d: '-7.00', b: true, u: t.users.SELLER });
      expect((await t.as('MANAGER').get(`/cash/sessions/${id}`)).body.session).toMatchObject({ difference: '-7.00', blindClose: true, closedBy: { id: t.users.SELLER } });
      expect((await t.as('SELLER').get(`/cash/sessions/${id}`)).status).toBe(403);
    });
  });

  it('C06 - histórico: filtros por situação, resultado e período (dia comercial America/Bahia) e paginação', async (ctx) => {
    await scenario(ctx, async (t) => {
      const a = (await open(t, 'OWNER', '10.00')).body.session.id as number;
      await close(t, 'OWNER', a, '10.00');
      const b = (await open(t, 'OWNER', '10.00')).body.session.id as number;
      await close(t, 'OWNER', b, '9.00', note('falta'));
      const c = (await open(t, 'OWNER', '0')).body.session.id as number;

      const ids = async (q: string) => (await t.as('MANAGER').get(`/cash/sessions?pageSize=100&${q}`)).body.items.map((s: { id: number }) => s.id);
      expect(await ids('status=OPEN')).toEqual([c]);
      expect(await ids('result=divergent')).toContain(b);
      expect(await ids('result=divergent')).not.toContain(a);
      expect(await ids('result=exact')).toContain(a);
      const today = (await t.as('OWNER').get('/cash/current')).body.session.businessDate as string;
      expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(await ids(`from=${today}&to=${today}`)).toEqual(expect.arrayContaining([a, b, c]));
      expect(await ids('from=2000-01-01&to=2000-01-02')).toEqual([]);
      expect((await t.as('MANAGER').get('/cash/sessions?from=2026-12-31&to=2026-01-01')).body.code).toBe('INVALID_PERIOD');
      const p1 = await t.as('MANAGER').get(`/cash/sessions?from=${today}&pageSize=2&page=1`);
      expect(p1.body.items).toHaveLength(2);
      expect(p1.body.items[0].id).toBe(c);
      expect(p1.body.total).toBeGreaterThanOrEqual(3);
      expect((await t.as('MANAGER').get('/cash/sessions/999999999')).status).toBe(404);
    });
  });

  it('C07 - funcionário desativado: histórico preservado e caixa operável por outro usuário autorizado', async (ctx) => {
    await scenario(ctx, async (t, tx) => {
      const id = (await open(t, 'MANAGER', '50.00')).body.session.id as number;
      await move(t, 'MANAGER', id, 'supplies', '10.00');
      await exec(tx, tx.raw.sql`UPDATE "User" SET active = false, "updatedAt" = now() + interval '1 second' WHERE id = ${t.users.MANAGER}`);
      expect((await t.as('MANAGER').get('/cash/current')).status).toBe(401);
      const cur = await t.as('OWNER').get('/cash/current');
      expect(cur.body.session).toMatchObject({ id, openedBy: { id: t.users.MANAGER, active: false }, expectedAmount: '60.00' });
      expect(cur.body.movements[0]).toMatchObject({ user: { id: t.users.MANAGER } });
      await move(t, 'OWNER', id, 'withdrawals', '5.00');
      const closed = await close(t, 'SELLER', id, '55.00', note('conferido'));
      expect(closed.status).toBe(200);
      const detail = await t.as('OWNER').get(`/cash/sessions/${id}`);
      expect(detail.body.session).toMatchObject({ openedBy: { id: t.users.MANAGER }, closedBy: { id: t.users.SELLER }, difference: '0.00' });
      expect(detail.body.movements).toHaveLength(2);
    });
  });

  it('C08 - caixa não altera estoque, reservas, pedidos nem pagamentos; PDV segue funcionando com caixa fechado', async (ctx) => {
    await scenario(ctx, async (t, tx) => {
      const p = await t.as('MANAGER').post('/products', {
        type: 'SIMPLE',
        name: uid('Caixa'),
        salePrice: '50.00',
        variants: [{ color: 'Azul', size: 'M', costPrice: '20.00', initialStock: 3 }],
      });
      expect(p.status).toBe(201);
      const items = [{ productId: p.body.id, variantId: p.body.variants[0].id, quantity: 1 }];
      // Cash closed: quote and held sales still work.
      expect((await t.as('SELLER').post('/pos/cart/quote', { items })).status).toBe(200);
      expect((await t.as('SELLER').post('/pos/held-sales', { items, sellerId: t.users.SELLER })).status).toBe(201);

      const before = await sideEffects(tx);
      const id = (await open(t, 'SELLER', '10.00')).body.session.id as number;
      await move(t, 'OWNER', id, 'supplies', '5.00');
      await move(t, 'OWNER', id, 'withdrawals', '2.00');
      await close(t, 'SELLER', id, '13.00', note('ok'));
      expect(await sideEffects(tx)).toEqual(before);
    });
  });

  it('C09 - representação monetária: totais zerados, saldo esperado zero e divergência zero sempre com duas casas', async (ctx) => {
    const MONEY = /^-?\d+\.\d{2}$/;
    const ALWAYS = ['openingAmount', 'suppliesTotal', 'withdrawalsTotal', 'expectedAmount'] as const;
    /** Every non-null money field of a full session view has exactly two decimals; counted/difference are null while open. */
    const shape = (s: Record<string, unknown>, where: string) => {
      for (const f of ALWAYS) expect(s[f], `${where}.${f}`).toMatch(MONEY);
      if (s['status'] === 'OPEN') {
        expect(s['countedAmount'], `${where}.countedAmount`).toBeNull();
        expect(s['difference'], `${where}.difference`).toBeNull();
      } else {
        expect(s['countedAmount'], `${where}.countedAmount`).toMatch(MONEY);
        expect(s['difference'], `${where}.difference`).toMatch(MONEY);
      }
    };
    await scenario(ctx, async (t) => {
      const owner = t.as('OWNER');
      const views = async (id: number, where: string) => {
        const cur = (await owner.get('/cash/current')).body;
        if (cur.open) shape(cur.session, `${where}/current`);
        const detail = (await owner.get(`/cash/sessions/${id}`)).body;
        shape(detail.session, `${where}/detail`);
        for (const m of detail.movements) expect(m.amount, `${where}/movement`).toMatch(MONEY);
        const listed = (await t.as('MANAGER').get('/cash/sessions?pageSize=100')).body.items.find((s: { id: number }) => s.id === id);
        shape(listed, `${where}/list`);
        return detail.session as Record<string, unknown>;
      };

      // 1. No movements, opening zero: expected zero.
      const k0 = key();
      const o0 = await open(t, 'OWNER', '0', k0);
      shape(o0.body.session, 'open');
      expect(o0.body.session).toMatchObject({ openingAmount: '0.00', suppliesTotal: '0.00', withdrawalsTotal: '0.00', expectedAmount: '0.00' });
      shape((await open(t, 'OWNER', '0', k0)).body.session, 'open/replay');
      const a = o0.body.session.id as number;
      expect(await views(a, 'sem-movimento')).toMatchObject({ suppliesTotal: '0.00', withdrawalsTotal: '0.00', expectedAmount: '0.00' });
      const kc = key();
      const ca = await close(t, 'OWNER', a, '0', undefined, kc);
      expect(ca.status, JSON.stringify(ca.body)).toBe(200);
      shape(ca.body.session, 'close');
      expect(ca.body.session).toMatchObject({ suppliesTotal: '0.00', withdrawalsTotal: '0.00', expectedAmount: '0.00', countedAmount: '0.00', difference: '0.00' });
      shape((await close(t, 'OWNER', a, '0', undefined, kc)).body.session, 'close/replay');
      expect(await views(a, 'sem-movimento-fechado')).toMatchObject({ difference: '0.00' });

      // 2. Supplies only.
      const b = (await open(t, 'OWNER', '10.5')).body.session.id as number;
      const ks = key();
      const sup = await move(t, 'OWNER', b, 'supplies', '1', ks);
      expect(sup.body.movement.amount).toBe('1.00');
      shape(sup.body.session, 'supply');
      expect(sup.body.session).toMatchObject({ suppliesTotal: '1.00', withdrawalsTotal: '0.00', expectedAmount: '11.50' });
      shape((await move(t, 'OWNER', b, 'supplies', '1', ks)).body.session, 'supply/replay');
      expect(await views(b, 'so-suprimento')).toMatchObject({ withdrawalsTotal: '0.00' });
      expect((await close(t, 'OWNER', b, '11.50')).body.session).toMatchObject({ withdrawalsTotal: '0.00', difference: '0.00' });

      // 3. Withdrawals only, down to an expected balance of zero.
      const c = (await open(t, 'OWNER', '150.25')).body.session.id as number;
      const kw = key();
      const w = await move(t, 'OWNER', c, 'withdrawals', '150.25', kw);
      shape(w.body.session, 'withdrawal');
      expect(w.body.session).toMatchObject({ suppliesTotal: '0.00', withdrawalsTotal: '150.25', expectedAmount: '0.00' });
      shape((await move(t, 'OWNER', c, 'withdrawals', '150.25', kw)).body.session, 'withdrawal/replay');
      expect(await views(c, 'so-sangria')).toMatchObject({ suppliesTotal: '0.00', expectedAmount: '0.00' });

      // 4. Negative difference keeps two decimals too; a SELLER still sees no amount.
      const cc = await close(t, 'MANAGER', c, '0.00');
      expect(cc.body.session).toMatchObject({ expectedAmount: '0.00', countedAmount: '0.00', difference: '0.00' });
      const d = (await open(t, 'SELLER', '20')).body;
      expect(JSON.stringify(d)).not.toMatch(FINANCIAL);
      expect(JSON.stringify((await t.as('SELLER').get('/cash/current')).body)).not.toMatch(FINANCIAL);
      const seller = await close(t, 'SELLER', d.session.id as number, '10', note('conferido'));
      expect(seller.status).toBe(200);
      expect(JSON.stringify(seller.body)).not.toMatch(FINANCIAL);
      expect(await views(d.session.id as number, 'cego')).toMatchObject({ expectedAmount: '20.00', countedAmount: '10.00', difference: '-10.00', suppliesTotal: '0.00', withdrawalsTotal: '0.00' });
    });
  });
});
