/**
 * Stock module through the full HTTP stack (rollback). Real concurrency
 * (independent connections and commits) is in test/concurrency/.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildCatalogApp, count, type CatalogApp } from './catalog-harness';
import { exec, uid, withRollback, type Tx } from './helpers';
import { assertReservationRules } from './reservation-cases';

async function scenario(fn: (t: CatalogApp, tx: Tx) => Promise<void>) {
  await withRollback(async (tx) => {
    const t = await buildCatalogApp(tx);
    try {
      await fn(t, tx);
    } finally {
      await t.close();
    }
  });
}

const key = () => randomUUID();

/** SIMPLE product; each variant: [color, size, initialStock, cost]. */
async function product(t: CatalogApp, variants: [string, string, number, string][], extra: Record<string, unknown> = {}) {
  const res = await t.as('MANAGER').post('/products', {
    type: 'SIMPLE',
    name: uid('Estoque'),
    salePrice: '100.00',
    variants: variants.map(([color, size, initialStock, costPrice]) => ({ color, size, costPrice, ...(initialStock ? { initialStock } : {}) })),
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: number; name: string; salePrice: string; promotionalPrice: string | null; variants: { id: number; sku: string; color: string }[] };
}

async function variantState(t: CatalogApp, productId: number) {
  const res = await t.as('MANAGER').get(`/stock/variants?productId=${productId}&status=all`);
  expect(res.status).toBe(200);
  return res.body.items as { variantId: number; physicalStock: number; reservedStock: number; availableStock: number; costPrice: string; stockVersion: number; status: string }[];
}

const setReserved = (tx: Tx, variantId: number, reserved: number) =>
  exec(tx, tx.raw.sql`UPDATE "ProductVariant" SET "reservedStock" = ${reserved} WHERE id = ${variantId}`);

const movementCount = (tx: Tx, variantId: number) => count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement" m WHERE m."variantId" = ${variantId}`);

describe('Estoque (integração, rollback)', () => {
  it('E01 - entrada simples: custo médio ponderado, saldos, responsável; preço de venda preservado', async () => {
    await scenario(async (t) => {
      const p = await product(t, [['Preto', 'M', 10, '20.00']], { promotionalPrice: '89.90' });
      const v = p.variants[0];
      const res = await t.as('MANAGER').post('/stock/entries', { idempotencyKey: key(), note: 'NF 123', items: [{ variantId: v.id, quantity: 10, unitCost: '25.00' }] });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body).toMatchObject({ kind: 'PURCHASE', replayed: false, note: 'NF 123', user: { id: t.users.MANAGER } });
      expect(res.body.movements).toEqual([
        expect.objectContaining({
          type: 'PURCHASE', quantity: 10, physicalStockBefore: 10, physicalStockAfter: 20, reservedStockBefore: 0, reservedStockAfter: 0,
          unitCost: '25.00', averageCostBefore: '20.00', averageCostAfter: '22.50', note: 'NF 123', reason: 'Entrada de mercadoria',
          user: { id: t.users.MANAGER, name: expect.any(String) },
        }),
      ]);
      const [state] = await variantState(t, p.id);
      expect(state).toMatchObject({ physicalStock: 20, costPrice: '22.50', availableStock: 20 });
      const after = await t.as('MANAGER').get(`/products/${p.id}`);
      expect(after.body).toMatchObject({ salePrice: '100.00', promotionalPrice: '89.90' });
    });
  });

  it('E02 - entrada em lote numa única operação; saldo anterior zero usa o custo da entrada', async () => {
    await scenario(async (t) => {
      const p = await product(t, [['Azul', 'P', 0, '30.00'], ['Azul', 'M', 4, '30.00'], ['Azul', 'G', 0, '30.00']]);
      const [a, b, c] = p.variants;
      const res = await t.as('OWNER').post('/stock/entries', {
        idempotencyKey: key(),
        items: [{ variantId: c.id, quantity: 3, unitCost: '33.33' }, { variantId: a.id, quantity: 2, unitCost: '40' }, { variantId: b.id, quantity: 1, unitCost: '35.00' }],
      });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      // Processed in ascending variant id (deterministic lock order), one operation.
      expect(res.body.movements.map((m: { variant: { id: number }; operationId: number }) => m.variant.id)).toEqual([a.id, b.id, c.id]);
      expect(new Set(res.body.movements.map((m: { operationId: number }) => m.operationId)).size).toBe(1);
      const states = await variantState(t, p.id);
      expect(states.map((s) => [s.physicalStock, s.costPrice])).toEqual([
        [2, '40.00'], // anterior zero → custo da entrada
        [5, '31.00'], // (4 × 30 + 1 × 35) / 5
        [3, '33.33'],
      ]);
    });
  });

  it('X01 - saída manual e avaria: sinal negativo, motivo obrigatório, custo médio inalterado', async () => {
    await scenario(async (t, tx) => {
      const p = await product(t, [['Verde', 'U', 10, '15.00']]);
      const v = p.variants[0];
      const out = await t.as('MANAGER').post('/stock/exits', { idempotencyKey: key(), outReason: 'INTERNAL_USE', reason: 'Vitrine', items: [{ variantId: v.id, quantity: 2 }] });
      expect(out.status, JSON.stringify(out.body)).toBe(200);
      expect(out.body.movements[0]).toMatchObject({ type: 'MANUAL_OUT', quantity: -2, outReason: 'INTERNAL_USE', physicalStockBefore: 10, physicalStockAfter: 8, averageCostAfter: '15.00' });
      const loss = await t.as('OWNER').post('/stock/exits', { idempotencyKey: key(), outReason: 'DAMAGE', reason: 'Rasgada no provador', items: [{ variantId: v.id, quantity: 1 }] });
      expect(loss.body.movements[0]).toMatchObject({ type: 'LOSS', quantity: -1, outReason: 'DAMAGE', physicalStockAfter: 7, user: { id: t.users.OWNER } });

      const invalid = [
        { outReason: 'DAMAGE', reason: '   ', items: [{ variantId: v.id, quantity: 1 }] },
        { outReason: 'SALE', reason: 'Venda', items: [{ variantId: v.id, quantity: 1 }] },
        { outReason: 'DAMAGE', reason: 'x', items: [{ variantId: v.id, quantity: 0 }] },
        { outReason: 'DAMAGE', reason: 'x', items: [{ variantId: v.id, quantity: -1 }] },
        { outReason: 'DAMAGE', reason: 'x', items: [{ variantId: v.id, quantity: 1.5 }] },
        { outReason: 'DAMAGE', reason: 'x', items: [] },
        { outReason: 'DAMAGE', reason: 'x', items: [{ variantId: v.id, quantity: 1 }, { variantId: v.id, quantity: 1 }] },
      ];
      for (const body of invalid) {
        const r = await t.as('MANAGER').post('/stock/exits', { idempotencyKey: key(), ...body });
        expect(r.status, JSON.stringify(body)).toBe(400);
      }
      const negative = await t.as('MANAGER').post('/stock/exits', { idempotencyKey: key(), outReason: 'LOSS', reason: 'Sumiu', items: [{ variantId: v.id, quantity: 8 }] });
      expect(negative.status).toBe(409);
      expect(negative.body.code).toBe('INSUFFICIENT_AVAILABLE_STOCK');
      expect(await movementCount(tx, v.id)).toBe(3); // INITIAL + 2
    });
  });

  it('X02 - peças reservadas não podem sair: físico 10, reservado 3 → 8 recusado, 7 aceito', async () => {
    await scenario(async (t, tx) => {
      const p = await product(t, [['Rosa', 'M', 10, '10.00']]);
      const v = p.variants[0];
      await setReserved(tx, v.id, 3);
      const eight = await t.as('MANAGER').post('/stock/exits', { idempotencyKey: key(), outReason: 'THEFT', reason: 'Furto', items: [{ variantId: v.id, quantity: 8 }] });
      expect(eight.status).toBe(409);
      expect(eight.body.message).toMatch(/reservada/);
      const seven = await t.as('MANAGER').post('/stock/exits', { idempotencyKey: key(), outReason: 'THEFT', reason: 'Furto', items: [{ variantId: v.id, quantity: 7 }] });
      expect(seven.status, JSON.stringify(seven.body)).toBe(200);
      expect(seven.body.movements[0]).toMatchObject({ physicalStockAfter: 3, reservedStockBefore: 3, reservedStockAfter: 3 });
      expect((await variantState(t, p.id))[0]).toMatchObject({ physicalStock: 3, reservedStock: 3, availableStock: 0, status: 'out' });
    });
  });

  it('A01 - ajuste de inventário: positivo, negativo, sem diferença, abaixo do reservado e contagem desatualizada', async () => {
    await scenario(async (t, tx) => {
      const p = await product(t, [['Bege', 'P', 15, '12.00'], ['Bege', 'M', 2, '12.00']]);
      const [a, b] = p.variants;
      let [sa, sb] = await variantState(t, p.id);
      const adjust = (items: object[], reason = 'Inventário mensal') => t.as('MANAGER').post('/stock/adjustments', { idempotencyKey: key(), reason, items });

      const neg = await adjust([{ variantId: a.id, countedQuantity: 13, stockVersion: sa!.stockVersion }, { variantId: b.id, countedQuantity: 5, stockVersion: sb!.stockVersion }]);
      expect(neg.status, JSON.stringify(neg.body)).toBe(200);
      expect(neg.body.movements.map((m: { type: string; quantity: number; physicalStockAfter: number; averageCostAfter: string }) => [m.type, m.quantity, m.physicalStockAfter, m.averageCostAfter])).toEqual([
        ['ADJUSTMENT', -2, 13, '12.00'],
        ['ADJUSTMENT', 3, 5, '12.00'], // positivo usa o custo médio existente
      ]);

      // Stale count: the form was opened before the adjustment above.
      const stale = await adjust([{ variantId: a.id, countedQuantity: 10, stockVersion: sa!.stockVersion }]);
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('STOCK_CHANGED');

      [sa, sb] = await variantState(t, p.id);
      const same = await adjust([{ variantId: a.id, countedQuantity: 13, stockVersion: sa!.stockVersion }]);
      expect(same.status).toBe(200);
      expect(same.body.movements).toEqual([]);
      expect(await movementCount(tx, a.id)).toBe(2);

      await setReserved(tx, b.id, 4);
      const below = await adjust([{ variantId: b.id, countedQuantity: 3, stockVersion: sb!.stockVersion }]);
      expect(below.status).toBe(409);
      expect(below.body.code).toBe('COUNT_BELOW_RESERVED');
      expect((await adjust([{ variantId: a.id, countedQuantity: 1, stockVersion: sa!.stockVersion }], '')).status).toBe(400);
    });
  });

  it('I01 - idempotência: mesma chave e dados → resultado anterior; dados diferentes → conflito', async () => {
    await scenario(async (t, tx) => {
      const p = await product(t, [['Cinza', 'G', 0, '10.00']]);
      const v = p.variants[0];
      const k = key();
      const body = { idempotencyKey: k, items: [{ variantId: v.id, quantity: 5, unitCost: '11.00' }] };
      const first = await t.as('MANAGER').post('/stock/entries', body);
      const again = await t.as('MANAGER').post('/stock/entries', { ...body, items: [{ variantId: v.id, quantity: 5, unitCost: '11' }] }); // same value, other spelling
      expect(again.status).toBe(200);
      expect(again.body.replayed).toBe(true);
      expect(again.body.id).toBe(first.body.id);
      expect(again.body.movements).toEqual(first.body.movements);
      expect(await movementCount(tx, v.id)).toBe(1);
      expect((await variantState(t, p.id))[0]!.physicalStock).toBe(5);

      const different = await t.as('MANAGER').post('/stock/entries', { ...body, items: [{ variantId: v.id, quantity: 6, unitCost: '11.00' }] });
      expect(different.status).toBe(409);
      expect(different.body.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
      const otherUser = await t.as('OWNER').post('/stock/entries', body);
      expect(otherUser.status).toBe(409);
      expect((await t.as('MANAGER').post('/stock/exits', { idempotencyKey: k, outReason: 'LOSS', reason: 'x', items: [{ variantId: v.id, quantity: 1 }] })).status).toBe(409);
      expect(await movementCount(tx, v.id)).toBe(1);
    });
  });

  it('R01 - falha parcial desfaz a operação inteira (e libera a chave)', async () => {
    await scenario(async (t, tx) => {
      const p = await product(t, [['Roxo', 'P', 5, '10.00'], ['Roxo', 'M', 1, '10.00']]);
      const [a, b] = p.variants;
      const k = key();
      const res = await t.as('MANAGER').post('/stock/exits', {
        idempotencyKey: k, outReason: 'DAMAGE', reason: 'Lote manchado',
        items: [{ variantId: a.id, quantity: 2 }, { variantId: b.id, quantity: 2 }],
      });
      expect(res.status).toBe(409);
      expect((await variantState(t, p.id)).map((s) => s.physicalStock)).toEqual([5, 1]);
      expect(await movementCount(tx, a.id)).toBe(1);
      expect(await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockOperation" o WHERE o."idempotencyKey" = ${k}`)).toBe(0);
      const retry = await t.as('MANAGER').post('/stock/exits', { idempotencyKey: k, outReason: 'DAMAGE', reason: 'Lote manchado', items: [{ variantId: a.id, quantity: 2 }] });
      expect(retry.status).toBe(200);
    });
  });

  it('H01 - histórico: filtros, responsável e imutabilidade', async () => {
    await scenario(async (t, tx) => {
      const p = await product(t, [['Laranja', 'GG', 3, '10.00']]);
      const v = p.variants[0];
      await t.as('OWNER').post('/stock/entries', { idempotencyKey: key(), items: [{ variantId: v.id, quantity: 2, unitCost: '12.00' }] });
      await t.as('MANAGER').post('/stock/exits', { idempotencyKey: key(), outReason: 'GIFT', reason: 'Sorteio', note: 'Instagram', items: [{ variantId: v.id, quantity: 1 }] });

      const all = await t.as('MANAGER').get(`/stock/movements?search=${v.sku}`);
      expect(all.status).toBe(200);
      expect(all.body.items.map((m: { type: string }) => m.type)).toEqual(['MANUAL_OUT', 'PURCHASE', 'INITIAL']);
      expect(all.body.items[0]).toMatchObject({ reason: 'Sorteio', note: 'Instagram', physicalStockBefore: 5, physicalStockAfter: 4, user: { id: t.users.MANAGER }, product: { id: p.id }, variant: { color: 'Laranja', size: 'GG' } });
      expect(all.body.items[2]).toMatchObject({ type: 'INITIAL', physicalStockBefore: 0, physicalStockAfter: 3, unitCost: '10.00' });

      const byType = await t.as('MANAGER').get(`/stock/movements?productId=${p.id}&type=PURCHASE`);
      expect(byType.body.items).toHaveLength(1);
      const byUser = await t.as('MANAGER').get(`/stock/movements?productId=${p.id}&userId=${t.users.OWNER}`);
      expect(byUser.body.items.map((m: { type: string }) => m.type)).toEqual(['PURCHASE']);
      const future = await t.as('MANAGER').get(`/stock/movements?productId=${p.id}&from=${encodeURIComponent(new Date(Date.now() + 86_400_000).toISOString())}`);
      expect(future.body.items).toHaveLength(0);
      const byColor = await t.as('MANAGER').get(`/stock/movements?productId=${p.id}&color=laranja&size=GG`);
      expect(byColor.body.total).toBe(3);

      // No endpoint edits or deletes history; the application role cannot either.
      expect((await t.as('OWNER').patch(`/stock/movements/${all.body.items[0].id}`, { quantity: 1 })).status).toBe(404);
      const priv = await tx.query(
        tx.raw.sql`SELECT has_table_privilege('"public"."StockMovement"', 'UPDATE') OR has_table_privilege('"public"."StockMovement"', 'DELETE') AS writable`
          .returnsRow({ writable: 'pg/bool@1' })
          .build(),
      );
      expect(priv[0]!.writable).toBe(false);
      if (t.mode === 'migrated') {
        const op = await tx.query(
          tx.raw.sql`SELECT has_table_privilege('"public"."StockOperation"', 'UPDATE') OR has_table_privilege('"public"."StockOperation"', 'DELETE') AS writable`
            .returnsRow({ writable: 'pg/bool@1' })
            .build(),
        );
        expect(op[0]!.writable).toBe(false);
      }
    });
  });

  it('S01 - indicadores: valorização física x disponibilidade comercial, promoção, inativos e conjuntos', async () => {
    await scenario(async (t, tx) => {
      const money = (v: string) => Math.round(Number(v) * 100);
      const before = (await t.as('OWNER').get('/stock/summary')).body;

      const a = await product(t, [['Preto', 'P', 10, '20.00'], ['Preto', 'M', 5, '30.00']], { promotionalPrice: '80.00' });
      await setReserved(tx, a.variants[0].id, 2);
      expect((await t.as('MANAGER').patch(`/products/${a.id}/variants/${a.variants[1].id}/status`, { active: false })).status).toBe(200);
      const c = await product(t, [['Branco', 'U', 4, '10.00']], { salePrice: '50.00' });
      expect((await t.as('MANAGER').patch(`/products/${c.id}/status`, { active: false })).status).toBe(200);
      const kit = await t.as('MANAGER').post('/products', { type: 'KIT', name: uid('Kit'), salePrice: '150.00', kitComponents: [{ componentProductId: a.id, quantity: 2 }] });
      expect(kit.status).toBe(201);

      const after = (await t.as('OWNER').get('/stock/summary')).body;
      const d = (k: string) => after[k] - before[k];
      const dm = (k: string) => money(after[k]) - money(before[k]);
      expect(d('productsWithStock')).toBe(1); // kit is not counted
      expect(d('physicalPieces')).toBe(19); // includes inactive goods
      expect(d('reservedPieces')).toBe(2);
      expect(d('availablePieces')).toBe(8); // only active variants of active products
      expect(d('inactiveVariants')).toBe(2);
      expect(d('inactivePhysicalPieces')).toBe(9);
      expect(dm('physicalValueAtCost')).toBe(money('390.00')); // 10×20 + 5×30 + 4×10
      expect(dm('potentialRevenue')).toBe(money('640.00')); // 8 × 80 (promoção)
      expect(dm('potentialGrossProfit')).toBe(money('480.00')); // 8 × (80 − 20)
      expect(d('lowStockVariants')).toBe(0);

      // Stock rows never include kits.
      const kitRows = await t.as('MANAGER').get(`/stock/variants?productId=${kit.body.id}&status=all`);
      expect(kitRows.body.total).toBe(0);
      const entry = await t.as('MANAGER').post('/stock/entries', { idempotencyKey: key(), items: [{ variantId: a.variants[0].id, quantity: 1, unitCost: '1.00' }] });
      expect(entry.status).toBe(200);
    });
  });

  it('P01 - permissões: vendedor só consulta disponibilidade comercial; sem sessão, 401', async () => {
    await scenario(async (t, tx) => {
      const p = await product(t, [['Vermelho', 'M', 10, '20.00'], ['Vermelho', 'G', 3, '20.00']]);
      await setReserved(tx, p.variants[0].id, 3);
      await t.as('MANAGER').patch(`/products/${p.id}/variants/${p.variants[1].id}/status`, { active: false });

      const summary = await t.as('SELLER').get('/stock/summary');
      expect(summary.status).toBe(200);
      expect(Object.keys(summary.body).sort()).toEqual(['availablePieces', 'lowStockVariants', 'outOfStockVariants', 'productsWithStock']);

      const list = await t.as('SELLER').get(`/stock/variants?productId=${p.id}&status=all`);
      expect(list.status).toBe(200);
      expect(list.body.items).toHaveLength(1); // inactive variant hidden even with status=all
      expect(list.body.items[0]).toMatchObject({ availableStock: 7, salePrice: '100.00' });
      for (const k of ['costPrice', 'physicalStock', 'reservedStock', 'stockVersion', 'margin']) expect(list.body.items[0]).not.toHaveProperty(k);
      expect((await t.as('SELLER').get('/stock/options')).body.users).toEqual([]);

      const k = key();
      for (const res of [
        await t.as('SELLER').get('/stock/movements'),
        await t.as('SELLER').post('/stock/entries', { idempotencyKey: k, items: [{ variantId: p.variants[0].id, quantity: 1, unitCost: '1.00' }] }),
        await t.as('SELLER').post('/stock/exits', { idempotencyKey: k, outReason: 'LOSS', reason: 'x', items: [{ variantId: p.variants[0].id, quantity: 1 }] }),
        await t.as('SELLER').post('/stock/adjustments', { idempotencyKey: k, reason: 'x', items: [{ variantId: p.variants[0].id, countedQuantity: 1, stockVersion: 0 }] }),
      ]) {
        expect(res.status).toBe(403);
      }
      for (const res of [await t.as(null).get('/stock/summary'), await t.as(null).get('/stock/variants'), await t.as(null).post('/stock/entries', {})]) {
        expect(res.status).toBe(401);
      }
      const manager = await t.as('MANAGER').get(`/stock/variants?productId=${p.id}&status=all`);
      expect(manager.body.items[0]).toMatchObject({ physicalStock: 10, reservedStock: 3, availableStock: 7, costPrice: '20.00' });
      expect(manager.body.items).toHaveLength(2);
    });
  });

  it('R02 - banco garante as regras de RESERVE e RELEASE (schema de todas as migrations)', async () => {
    // Runs on the real schema when fully migrated, otherwise on the replayed shadow schema.
    await scenario(async (_t, tx) => {
      await assertReservationRules(tx);
    });
  });
});
