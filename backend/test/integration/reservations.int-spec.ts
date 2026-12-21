/**
 * Stock reservations (order finalization, expiration, cancellation,
 * acceptance) inside the rolled-back test transaction. Real concurrency is
 * in test/concurrency/reservations.concurrency-spec.ts. Time is controlled
 * by moving expiresAt/createdAt back (never by waiting 30 minutes).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CatalogDb } from '../../src/catalog/shared/catalog-db';
import { OrderDraftService, type DraftOrder } from '../../src/catalog/stock/order-draft.service';
import { ReservationExpiryJob } from '../../src/catalog/stock/reservation-expiry.job';
import { RESERVATION_MINUTES, ReservationService } from '../../src/catalog/stock/reservation.service';
import { buildCatalogApp, count, type CatalogApp } from './catalog-harness';
import { exec, uid, withRollback, type Tx } from './helpers';

interface Ctx {
  t: CatalogApp;
  tx: Tx;
  draft: OrderDraftService;
  res: ReservationService;
  /** Runs fn in a savepoint that is rolled back when fn throws (the caller's transaction). */
  atomic: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
}

async function scenario(fn: (c: Ctx) => Promise<void>) {
  await withRollback(async (tx) => {
    const t = await buildCatalogApp(tx);
    try {
      const db = t.app.get(CatalogDb);
      await fn({ t, tx, draft: t.app.get(OrderDraftService), res: t.app.get(ReservationService), atomic: (f) => db.run(f) });
    } finally {
      await t.close();
    }
  });
}

const key = () => randomUUID().replace(/-/g, '');
const code = (p: Promise<unknown>) => p.then(() => 'OK', (e: { response?: { code?: string } }) => e?.response?.code ?? (e instanceof Error ? e.message : 'UNKNOWN'));

/** SIMPLE product; variants: [color, size, initialStock]. */
async function product(t: CatalogApp, variants: [string, string, number][], extra: Record<string, unknown> = {}) {
  const res = await t.as('MANAGER').post('/products', {
    type: 'SIMPLE',
    name: uid('Reserva'),
    salePrice: '100.00',
    visibleOnSite: true,
    variants: variants.map(([color, size, initialStock]) => ({ color, size, costPrice: '40.00', ...(initialStock ? { initialStock } : {}) })),
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: number; variants: { id: number; sku: string; color: string; size: string }[] };
}

async function kit(c: Ctx, components: { productId: number; quantity: number }[], extra: Record<string, unknown> = {}) {
  const res = await c.t.as('MANAGER').post('/products', {
    type: 'KIT',
    name: uid('Conjunto'),
    salePrice: '250.00',
    visibleOnSite: true,
    kitComponents: components.map((k) => ({ componentProductId: k.productId, quantity: k.quantity })),
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const rows = await c.tx.query(
    c.tx.raw.sql`SELECT id, "componentProductId" AS p FROM "KitComponent" WHERE "kitProductId" = ${res.body.id} AND "removedAt" IS NULL ORDER BY id`
      .returnsRow({ id: 'pg/int4@1', p: 'pg/int4@1' })
      .build(),
  );
  return { id: res.body.id as number, componentOf: (productId: number) => rows.find((r) => r.p === productId)!.id };
}

const order = (items: DraftOrder['items'], extra: Partial<DraftOrder> = {}): DraftOrder => ({
  channel: 'SITE',
  idempotencyKey: key(),
  customerName: 'Cliente Teste',
  customerPhone: '11999990000',
  items,
  ...extra,
});

async function balances(tx: Tx, variantId: number) {
  const [r] = await tx.query(
    tx.raw.sql`SELECT "physicalStock" AS p, "reservedStock" AS r, "costPrice"::text AS cost FROM "ProductVariant" WHERE id = ${variantId}`
      .returnsRow({ p: 'pg/int4@1', r: 'pg/int4@1', cost: 'pg/text@1' })
      .build(),
  );
  return r!;
}

async function orderRow(tx: Tx, orderId: number) {
  const [r] = await tx.query(
    tx.raw.sql`SELECT status::text AS status, "paymentStatus"::text AS payment, "acceptedById" AS "acceptedBy", ("acceptedAt" IS NOT NULL) AS accepted, ("canceledAt" IS NOT NULL) AS canceled
      FROM "Order" WHERE id = ${orderId}`
      .returnsRow({ status: 'pg/text@1', payment: 'pg/text@1', acceptedBy: 'pg/int4@1', accepted: 'pg/bool@1', canceled: 'pg/bool@1' })
      .build(),
  );
  return r!;
}

async function reservationsOf(tx: Tx, orderId: number) {
  return tx.query(
    tx.raw.sql`SELECT id, "variantId", quantity, status::text AS status, ("resolvedAt" IS NOT NULL) AS resolved, "expiresAt"::text AS "expiresAt"
      FROM "StockReservation" WHERE "orderId" = ${orderId} ORDER BY id`
      .returnsRow({ id: 'pg/int4@1', variantId: 'pg/int4@1', quantity: 'pg/int4@1', status: 'pg/text@1', resolved: 'pg/bool@1', expiresAt: 'pg/text@1' })
      .build(),
  ).toArray();
}

async function movementsOf(tx: Tx, orderId: number) {
  return tx.query(
    tx.raw.sql`SELECT type::text AS type, quantity, "variantId", "physicalStockBefore" AS pb, "physicalStockAfter" AS pa, "reservedStockBefore" AS rb, "reservedStockAfter" AS ra,
        "reservationId", "userId", reason, "unitCost"::text AS "unitCost"
      FROM "StockMovement" WHERE "orderId" = ${orderId} ORDER BY id`
      .returnsRow({
        type: 'pg/text@1', quantity: 'pg/int4@1', variantId: 'pg/int4@1', pb: 'pg/int4@1', pa: 'pg/int4@1', rb: 'pg/int4@1', ra: 'pg/int4@1',
        reservationId: 'pg/int4@1', userId: 'pg/int4@1', reason: 'pg/text@1', unitCost: 'pg/text@1',
      })
      .build(),
  ).toArray();
}

/** Moves the order's reservations into the past (overdue by `secondsAgo`), keeping expiresAt > createdAt. */
const makeOverdue = (tx: Tx, orderId: number, secondsAgo = 60) =>
  exec(
    tx,
    tx.raw.sql`UPDATE "StockReservation" SET "createdAt" = clock_timestamp() - make_interval(mins => ${RESERVATION_MINUTES}, secs => ${secondsAgo}),
        "expiresAt" = clock_timestamp() - make_interval(secs => ${secondsAgo})
      WHERE "orderId" = ${orderId} AND status = 'ACTIVE'`,
  );

describe('Reservas de estoque (integração, rollback)', () => {
  it('V01 - reserva simples: prazo de 30 min pelo servidor, reservado incrementado, físico preservado, RESERVE vinculado', async () => {
    await scenario(async (c) => {
      const p = await product(c.t, [['Preto', 'M', 5]]);
      const v = p.variants[0]!;
      const r = await c.draft.createPendingOrder(c.tx, order([{ productId: p.id, quantity: 2, variantId: v.id }]));
      expect(r).toMatchObject({ status: 'PENDING', replayed: false, reservations: [{ variantId: v.id, quantity: 2 }] });
      const [lifetime] = await c.tx.query(
        c.tx.raw.sql`SELECT extract(epoch FROM r."expiresAt" - clock_timestamp())::float8 AS s FROM "StockReservation" r WHERE r."orderId" = ${r.orderId}`
          .returnsRow({ s: 'pg/float8@1' })
          .build(),
      );
      expect(lifetime!.s).toBeGreaterThan(RESERVATION_MINUTES * 60 - 30);
      expect(lifetime!.s).toBeLessThanOrEqual(RESERVATION_MINUTES * 60);
      expect(await balances(c.tx, v.id)).toMatchObject({ p: 5, r: 2 });
      expect(await reservationsOf(c.tx, r.orderId)).toMatchObject([{ status: 'ACTIVE', quantity: 2, resolved: false }]);
      expect(await movementsOf(c.tx, r.orderId)).toEqual([
        expect.objectContaining({ type: 'RESERVE', quantity: 2, pb: 5, pa: 5, rb: 0, ra: 2, reservationId: r.reservations[0]!.id, userId: null }),
      ]);
      expect(await orderRow(c.tx, r.orderId)).toMatchObject({ status: 'PENDING', payment: 'UNPAID' });
    });
  });

  it('V02 - vários produtos, conjunto (componentes com cor/tamanho próprios) e consolidação do mesmo SKU', async () => {
    await scenario(async (c) => {
      const top = await product(c.t, [['Preta', 'M', 10], ['Branca', 'G', 10]]);
      const bottom = await product(c.t, [['Azul', '40', 10]]);
      const other = await product(c.t, [['Verde', 'P', 3]]);
      const k = await kit(c, [{ productId: top.id, quantity: 1 }, { productId: bottom.id, quantity: 2 }]);
      const [pretaM, brancaG] = top.variants;
      const azul = bottom.variants[0]!;
      const r = await c.draft.createPendingOrder(
        c.tx,
        order([
          { productId: top.id, quantity: 1, variantId: pretaM!.id },
          { productId: k.id, quantity: 2, components: [{ kitComponentId: k.componentOf(top.id), variantId: pretaM!.id }, { kitComponentId: k.componentOf(bottom.id), variantId: azul.id }] },
          { productId: other.id, quantity: 3, variantId: other.variants[0]!.id },
        ]),
      );
      const rows = await reservationsOf(c.tx, r.orderId);
      // Preta M: 1 alone + 2 kits × 1; Azul 40: 2 kits × 2. One reservation per SKU, one shared expiry.
      expect(rows.map((x) => [x.variantId, x.quantity])).toEqual([[pretaM!.id, 3], [azul.id, 4], [other.variants[0]!.id, 3]].sort((a, b) => a[0]! - b[0]!));
      expect(new Set(rows.map((x) => x.expiresAt)).size).toBe(1);
      expect(await balances(c.tx, pretaM!.id)).toMatchObject({ p: 10, r: 3 });
      expect(await balances(c.tx, brancaG!.id)).toMatchObject({ p: 10, r: 0 });
      expect(await balances(c.tx, azul.id)).toMatchObject({ p: 10, r: 4 });
      expect((await movementsOf(c.tx, r.orderId)).map((m) => [m.type, m.quantity])).toEqual(rows.map((x) => ['RESERVE', x.quantity]));
      // Kit price allocated to the component lines; kits hold no stock of their own.
      const [alloc] = await c.tx.query(
        c.tx.raw.sql`SELECT sum(iv."allocatedTotal")::text AS a, (SELECT i."totalPrice"::text FROM "OrderItem" i WHERE i."orderId" = ${r.orderId} AND i.type = 'KIT') AS t
          FROM "OrderItemVariant" iv JOIN "OrderItem" i ON i.id = iv."orderItemId" WHERE i."orderId" = ${r.orderId} AND i.type = 'KIT'`
          .returnsRow({ a: 'pg/text@1', t: 'pg/text@1' })
          .build(),
      );
      expect(alloc).toEqual({ a: '500.00', t: '500.00' });
    });
  });

  it('V03 - estoque insuficiente em um SKU: rollback integral (nenhum pedido, reserva ou movimento)', async () => {
    await scenario(async (c) => {
      const p = await product(c.t, [['Preto', 'M', 5], ['Preto', 'G', 1]]);
      const [m, g] = p.variants;
      const before = await count(c.tx, c.tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement"`);
      const input = order([{ productId: p.id, quantity: 2, variantId: m!.id }, { productId: p.id, quantity: 2, variantId: g!.id }]);
      const err = await c.atomic((tx) => c.draft.createPendingOrder(tx, input)).then(
        () => undefined,
        (e: { response?: { code?: string; message?: string } }) => e.response,
      );
      expect(err).toMatchObject({ code: 'INSUFFICIENT_AVAILABLE_STOCK' });
      expect(err!.message).toContain(g!.sku);
      expect(await count(c.tx, c.tx.raw.sql`SELECT count(*)::int AS n FROM "Order" WHERE "idempotencyKey" = ${input.idempotencyKey}`)).toBe(0);
      expect(await count(c.tx, c.tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement"`)).toBe(before);
      expect(await balances(c.tx, m!.id)).toMatchObject({ p: 5, r: 0 });
      expect(await balances(c.tx, g!.id)).toMatchObject({ p: 1, r: 0 });
      // The last piece is available to the next order.
      await c.draft.createPendingOrder(c.tx, order([{ productId: p.id, quantity: 1, variantId: g!.id }]));
      expect(await balances(c.tx, g!.id)).toMatchObject({ p: 1, r: 1 });
    });
  });

  it('V04 - inativos, visibilidade no site, composição do conjunto e quantidades validadas no servidor', async () => {
    await scenario(async (c) => {
      const p = await product(c.t, [['Preto', 'M', 5], ['Preto', 'G', 5]]);
      const hidden = await product(c.t, [['Cinza', 'M', 5]], { visibleOnSite: false });
      const b = await product(c.t, [['Azul', '40', 5]]);
      const k = await kit(c, [{ productId: p.id, quantity: 1 }, { productId: b.id, quantity: 1 }]);
      const [m, g] = p.variants;
      const run = (input: DraftOrder) => code(c.atomic((tx) => c.draft.createPendingOrder(tx, input)));

      await exec(c.tx, c.tx.raw.sql`UPDATE "ProductVariant" SET active = false WHERE id = ${g!.id}`);
      expect(await run(order([{ productId: p.id, quantity: 1, variantId: g!.id }]))).toBe('PRODUCT_UNAVAILABLE');
      expect(await run(order([{ productId: hidden.id, quantity: 1, variantId: hidden.variants[0]!.id }]))).toBe('PRODUCT_UNAVAILABLE');
      expect(await run(order([{ productId: hidden.id, quantity: 1, variantId: hidden.variants[0]!.id }], { channel: 'WHATSAPP' }))).toBe('OK');
      expect(await run(order([{ productId: p.id, quantity: 1, variantId: b.variants[0]!.id }]))).toBe('ORDER_COMPOSITION_INVALID');
      expect(await run(order([{ productId: k.id, quantity: 1, components: [{ kitComponentId: k.componentOf(p.id), variantId: m!.id }] }]))).toBe('ORDER_COMPOSITION_INVALID');
      expect(
        await run(order([{ productId: k.id, quantity: 1, components: [{ kitComponentId: k.componentOf(p.id), variantId: b.variants[0]!.id }, { kitComponentId: k.componentOf(b.id), variantId: m!.id }] }])),
      ).toBe('ORDER_COMPOSITION_INVALID');
      expect(await run(order([{ productId: p.id, quantity: 0, variantId: m!.id }]))).toBe('INVALID_STOCK_QUANTITY');
      expect(await run(order([{ productId: p.id, quantity: 1.5, variantId: m!.id }]))).toBe('INVALID_STOCK_QUANTITY');
      await exec(c.tx, c.tx.raw.sql`UPDATE "Product" SET active = false WHERE id = ${b.id}`);
      expect(await run(order([{ productId: k.id, quantity: 1, components: [{ kitComponentId: k.componentOf(p.id), variantId: m!.id }, { kitComponentId: k.componentOf(b.id), variantId: b.variants[0]!.id }] }]))).toBe(
        'PRODUCT_UNAVAILABLE',
      );
      expect(await balances(c.tx, m!.id)).toMatchObject({ p: 5, r: 0 });
    });
  });

  it('V05 - idempotência: mesma chave e mesmos itens devolvem o pedido; dados diferentes geram conflito', async () => {
    await scenario(async (c) => {
      const p = await product(c.t, [['Preto', 'M', 5]]);
      const v = p.variants[0]!;
      const input = order([{ productId: p.id, quantity: 2, variantId: v.id }]);
      const first = await c.draft.createPendingOrder(c.tx, input);
      const again = await c.draft.createPendingOrder(c.tx, input);
      expect(again).toMatchObject({ orderId: first.orderId, replayed: true, status: 'PENDING', reservations: first.reservations, movements: [] });
      expect(await code(c.atomic((tx) => c.draft.createPendingOrder(tx, { ...input, items: [{ productId: p.id, quantity: 3, variantId: v.id }] })))).toBe('IDEMPOTENCY_KEY_CONFLICT');
      expect(await c.res.reserveOrder(c.tx, first.orderId)).toMatchObject({ replayed: true, movements: [] });
      expect(await movementsOf(c.tx, first.orderId)).toHaveLength(1);
      expect(await balances(c.tx, v.id)).toMatchObject({ p: 5, r: 2 });
    });
  });

  it('V06 - aceite consome as reservas: físico e reservado baixam juntos, custo médio preservado, pagamento inalterado', async () => {
    await scenario(async (c) => {
      const p = await product(c.t, [['Preto', 'M', 5], ['Preto', 'G', 4]], { promotionalPrice: '89.90' });
      const [m, g] = p.variants;
      const r = await c.draft.createPendingOrder(c.tx, order([{ productId: p.id, quantity: 2, variantId: m!.id }, { productId: p.id, quantity: 1, variantId: g!.id }]));
      const acc = await c.res.acceptOrder(c.tx, r.orderId, c.t.users.MANAGER);
      expect(acc).toMatchObject({ status: 'ACCEPTED', replayed: false });
      expect(await balances(c.tx, m!.id)).toEqual({ p: 3, r: 0, cost: '40.00' });
      expect(await balances(c.tx, g!.id)).toEqual({ p: 3, r: 0, cost: '40.00' });
      expect((await reservationsOf(c.tx, r.orderId)).map((x) => [x.status, x.resolved])).toEqual([['CONSUMED', true], ['CONSUMED', true]]);
      const sales = (await movementsOf(c.tx, r.orderId)).filter((x) => x.type === 'SALE');
      expect(sales).toEqual([
        expect.objectContaining({ variantId: m!.id, quantity: -2, pb: 5, pa: 3, rb: 2, ra: 0, unitCost: '40.00', userId: c.t.users.MANAGER }),
        expect.objectContaining({ variantId: g!.id, quantity: -1, pb: 4, pa: 3, rb: 1, ra: 0, unitCost: '40.00', userId: c.t.users.MANAGER }),
      ]);
      expect(await orderRow(c.tx, r.orderId)).toMatchObject({ status: 'ACCEPTED', payment: 'UNPAID', acceptedBy: c.t.users.MANAGER, accepted: true });
      const [prices] = await c.tx.query(
        c.tx.raw.sql`SELECT "salePrice"::text AS s, "promotionalPrice"::text AS pr FROM "Product" WHERE id = ${p.id}`.returnsRow({ s: 'pg/text@1', pr: 'pg/text@1' }).build(),
      );
      expect(prices).toEqual({ s: '100.00', pr: '89.90' });

      // Repeated acceptance: same result, nothing discounted twice. Cancel after acceptance is refused.
      expect(await c.res.acceptOrder(c.tx, r.orderId, c.t.users.OWNER)).toMatchObject({ status: 'ACCEPTED', replayed: true, movements: [] });
      expect(await code(c.atomic((tx) => c.res.cancelOrder(tx, r.orderId, c.t.users.MANAGER, 'Desistência')))).toBe('ORDER_NOT_PENDING');
      expect(await movementsOf(c.tx, r.orderId)).toHaveLength(4);
      expect(await balances(c.tx, m!.id)).toMatchObject({ p: 3, r: 0 });
    });
  });

  it('V07 - cancelamento: motivo obrigatório, RELEASE com responsável, físico preservado, repetição sem efeito', async () => {
    await scenario(async (c) => {
      const p = await product(c.t, [['Preto', 'M', 5]]);
      const v = p.variants[0]!;
      const r = await c.draft.createPendingOrder(c.tx, order([{ productId: p.id, quantity: 2, variantId: v.id }]));
      expect(await code(c.atomic((tx) => c.res.cancelOrder(tx, r.orderId, c.t.users.MANAGER, '  ')))).toBe('REASON_REQUIRED');
      const canceled = await c.res.cancelOrder(c.tx, r.orderId, c.t.users.MANAGER, 'Cliente desistiu');
      expect(canceled).toMatchObject({ status: 'CANCELED', replayed: false });
      expect(await balances(c.tx, v.id)).toMatchObject({ p: 5, r: 0 });
      expect(await reservationsOf(c.tx, r.orderId)).toMatchObject([{ status: 'RELEASED', resolved: true }]);
      expect((await movementsOf(c.tx, r.orderId))[1]).toMatchObject({ type: 'RELEASE', quantity: -2, pb: 5, pa: 5, rb: 2, ra: 0, userId: c.t.users.MANAGER, reason: expect.stringContaining('Cliente desistiu') });
      expect(await orderRow(c.tx, r.orderId)).toMatchObject({ status: 'CANCELED', canceled: true, payment: 'UNPAID' });

      expect(await c.res.cancelOrder(c.tx, r.orderId, c.t.users.OWNER, 'Outra vez')).toMatchObject({ replayed: true, movements: [] });
      expect(await code(c.atomic((tx) => c.res.acceptOrder(tx, r.orderId, c.t.users.MANAGER)))).toBe('ORDER_CANCELED');
      expect(await movementsOf(c.tx, r.orderId)).toHaveLength(2);
      expect(await balances(c.tx, v.id)).toMatchObject({ p: 5, r: 0 });
    });
  });

  it('V08 - reserva vencida antes do job: aceite recusado; saída de estoque expira a reserva na mesma transação', async () => {
    await scenario(async (c) => {
      const p = await product(c.t, [['Preto', 'M', 5]]);
      const v = p.variants[0]!;
      const r = await c.draft.createPendingOrder(c.tx, order([{ productId: p.id, quantity: 2, variantId: v.id }]));
      await makeOverdue(c.tx, r.orderId);
      expect(await code(c.atomic((tx) => c.res.acceptOrder(tx, r.orderId, c.t.users.MANAGER)))).toBe('RESERVATION_EXPIRED');
      expect(await balances(c.tx, v.id)).toMatchObject({ p: 5, r: 2 });

      // 5 physical, 2 reserved but overdue: all 5 can leave.
      const exit = await c.t.as('MANAGER').post('/stock/exits', { idempotencyKey: key(), outReason: 'DAMAGE', reason: 'Avaria', items: [{ variantId: v.id, quantity: 5 }] });
      expect(exit.status, JSON.stringify(exit.body)).toBe(200);
      expect(await balances(c.tx, v.id)).toMatchObject({ p: 0, r: 0 });
      expect(await orderRow(c.tx, r.orderId)).toMatchObject({ status: 'EXPIRED', payment: 'UNPAID' });
      expect(await reservationsOf(c.tx, r.orderId)).toMatchObject([{ status: 'EXPIRED', resolved: true }]);
      expect((await movementsOf(c.tx, r.orderId)).map((m) => [m.type, m.quantity, m.userId])).toEqual([['RESERVE', 2, null], ['RELEASE', -2, null]]);
    });
  });

  it('V09 - expiração automática em lote e recuperação após reinício (estado apenas no banco)', async () => {
    await scenario(async (c) => {
      const p = await product(c.t, [['Preto', 'M', 10]]);
      const v = p.variants[0]!;
      const overdue = await c.draft.createPendingOrder(c.tx, order([{ productId: p.id, quantity: 2, variantId: v.id }]));
      const overdue2 = await c.draft.createPendingOrder(c.tx, order([{ productId: p.id, quantity: 1, variantId: v.id }]));
      const valid = await c.draft.createPendingOrder(c.tx, order([{ productId: p.id, quantity: 3, variantId: v.id }]));
      await makeOverdue(c.tx, overdue.orderId);
      await makeOverdue(c.tx, overdue2.orderId, 3600);

      // "Restart": a brand-new application instance; nothing about the reservations lives in memory.
      const restarted = await buildCatalogApp(c.tx);
      try {
        const job = restarted.app.get(ReservationExpiryJob);
        expect(await job.runOnce()).toBe(2);
        expect(await job.runOnce()).toBe(0);
      } finally {
        await restarted.close();
      }
      for (const id of [overdue.orderId, overdue2.orderId]) {
        expect(await orderRow(c.tx, id)).toMatchObject({ status: 'EXPIRED', payment: 'UNPAID' });
        expect(await reservationsOf(c.tx, id)).toMatchObject([{ status: 'EXPIRED', resolved: true }]);
        const ms = await movementsOf(c.tx, id);
        expect(ms.map((m) => m.type)).toEqual(['RESERVE', 'RELEASE']);
        expect(ms[1]!.pa).toBe(ms[1]!.pb);
      }
      expect(await orderRow(c.tx, valid.orderId)).toMatchObject({ status: 'PENDING' });
      expect(await balances(c.tx, v.id)).toMatchObject({ p: 10, r: 3 });
      // An expired order can no longer be accepted or canceled.
      expect(await code(c.atomic((tx) => c.res.acceptOrder(tx, overdue.orderId, c.t.users.MANAGER)))).toBe('ORDER_EXPIRED');
      expect(await code(c.atomic((tx) => c.res.cancelOrder(tx, overdue.orderId, c.t.users.MANAGER, 'x')))).toBe('ORDER_EXPIRED');
    });
  });

  it('V10 - inventário: reservas não invalidam a contagem física; contagem abaixo do reservado é recusada', async () => {
    await scenario(async (c) => {
      const p = await product(c.t, [['Preto', 'M', 5]]);
      const v = p.variants[0]!;
      const read = await c.t.as('MANAGER').get(`/stock/variants?productId=${p.id}`);
      const version = read.body.items[0].stockVersion as number;
      await c.draft.createPendingOrder(c.tx, order([{ productId: p.id, quantity: 2, variantId: v.id }]));
      const adjust = (countedQuantity: number) =>
        c.t.as('MANAGER').post('/stock/adjustments', { idempotencyKey: key(), reason: 'Inventário', items: [{ variantId: v.id, countedQuantity, stockVersion: version }] });
      expect((await adjust(1)).body.code).toBe('COUNT_BELOW_RESERVED');
      const ok = await adjust(4);
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(await balances(c.tx, v.id)).toMatchObject({ p: 4, r: 2 });
      // A physical movement still makes an old count stale.
      expect((await adjust(4)).body.code).toBe('STOCK_CHANGED');
    });
  });

  it('V11 - permissões, indicadores e histórico do pedido (sem dados pessoais do cliente)', async () => {
    await scenario(async (c) => {
      const p = await product(c.t, [['Preto', 'M', 10]]);
      const v = p.variants[0]!;
      const a = await c.draft.createPendingOrder(c.tx, order([{ productId: p.id, quantity: 2, variantId: v.id }]));
      const soon = await c.draft.createPendingOrder(c.tx, order([{ productId: p.id, quantity: 1, variantId: v.id }]));
      const gone = await c.draft.createPendingOrder(c.tx, order([{ productId: p.id, quantity: 3, variantId: v.id }]));
      await exec(c.tx, c.tx.raw.sql`UPDATE "StockReservation" SET "expiresAt" = clock_timestamp() + make_interval(mins => 2) WHERE "orderId" = ${soon.orderId}`);
      await makeOverdue(c.tx, gone.orderId);
      await c.res.expireOverdue(c.tx);

      expect((await c.t.as(null).get('/stock/reservations')).status).toBe(401);
      expect((await c.t.as('SELLER').get('/stock/reservations')).status).toBe(403);
      expect((await c.t.as('SELLER').get('/stock/reservations/summary')).status).toBe(403);
      expect((await c.t.as('SELLER').get(`/stock/movements?orderId=${a.orderId}`)).status).toBe(403);
      expect((await c.t.as('MANAGER').post('/stock/reservations', {})).status).toBe(404); // no public/independent reservation endpoint

      const list = await c.t.as('MANAGER').get(`/stock/reservations?orderId=${a.orderId}`);
      expect(list.status).toBe(200);
      expect(list.body).toMatchObject({ total: 1, serverTime: expect.any(String) });
      expect(list.body.items[0]).toMatchObject({ orderId: a.orderId, status: 'ACTIVE', quantity: 2, overdue: false, variant: { sku: v.sku, color: 'Preto', size: 'M' } });
      expect(list.body.items[0].remainingSeconds).toBeGreaterThan(RESERVATION_MINUTES * 60 - 60);
      expect(JSON.stringify(list.body)).not.toMatch(/Cliente Teste|11999990000|customer/i);
      expect((await c.t.as('OWNER').get(`/stock/reservations?search=${encodeURIComponent(v.sku)}&status=EXPIRED`)).body.total).toBe(1);

      const summary = await c.t.as('MANAGER').get('/stock/reservations/summary');
      expect(summary.body.activeReservations).toBeGreaterThanOrEqual(2);
      expect(summary.body.reservedPieces).toBeGreaterThanOrEqual(3);
      expect(summary.body.expiringSoon).toBeGreaterThanOrEqual(1);
      expect(summary.body.expiredToday).toBeGreaterThanOrEqual(1);

      const history = await c.t.as('MANAGER').get(`/stock/movements?orderId=${gone.orderId}`);
      expect(history.body.items.map((m: { type: string }) => m.type).sort()).toEqual(['RELEASE', 'RESERVE']);
      // SELLER keeps commercial availability only (10 − 3 active).
      const seller = await c.t.as('SELLER').get(`/stock/variants?productId=${p.id}`);
      expect(seller.body.items[0]).toMatchObject({ availableStock: 7 });
      expect(seller.body.items[0].costPrice).toBeUndefined();
    });
  });
});
