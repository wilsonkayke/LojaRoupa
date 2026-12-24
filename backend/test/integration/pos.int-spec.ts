/**
 * PDV (Sprint 08.1): search, server-side cart, discounts and held sales,
 * through the full HTTP stack inside the always-rolled-back test transaction.
 * If 20261221T1619_pos_held_sales is not applied yet, PosHeldSale exists only
 * as a temp table of the transaction (see catalog-harness).
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildCatalogApp, count, type CatalogApp } from './catalog-harness';
import { exec, uid, withRollback, type Tx } from './helpers';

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

interface Created {
  id: number;
  name: string;
  variants: { id: number; sku: string; barcode: string | null; color: string; size: string }[];
}

/** SIMPLE product; variants: [color, size, initialStock, barcode?]. */
async function product(t: CatalogApp, variants: [string, string, number, string?][], extra: Record<string, unknown> = {}): Promise<Created> {
  const res = await t.as('MANAGER').post('/products', {
    type: 'SIMPLE',
    name: uid('PDV'),
    salePrice: '100.00',
    visibleOnSite: true,
    variants: variants.map(([color, size, initialStock, barcode]) => ({
      color,
      size,
      costPrice: '40.00',
      ...(initialStock ? { initialStock } : {}),
      ...(barcode ? { barcode } : {}),
    })),
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as Created;
}

async function kit(t: CatalogApp, tx: Tx, components: { productId: number; quantity: number }[], extra: Record<string, unknown> = {}) {
  const res = await t.as('MANAGER').post('/products', {
    type: 'KIT',
    name: uid('Conjunto PDV'),
    salePrice: '250.00',
    kitComponents: components.map((k) => ({ componentProductId: k.productId, quantity: k.quantity })),
    ...extra,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const rows = await tx.query(
    tx.raw.sql`SELECT id, "componentProductId" AS p FROM "KitComponent" WHERE "kitProductId" = ${res.body.id} AND "removedAt" IS NULL ORDER BY id`
      .returnsRow({ id: 'pg/int4@1', p: 'pg/int4@1' })
      .build(),
  );
  return { id: res.body.id as number, componentOf: (productId: number) => rows.find((r) => r.p === productId)!.id };
}

const rkey = () => randomUUID().replace(/-/g, '');

const FORBIDDEN_KEYS = ['costPrice', 'unitCost', 'averageCost', 'physicalStock', 'reservedStock', 'margin', 'profit', 'passwordHash', 'login', 'role'];

/** Every key of a JSON payload, nested objects and arrays included. */
function keysOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => keysOf(v, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      keysOf(v, out);
    }
  }
  return out;
}
const expectNoRestricted = (body: unknown) => {
  const keys = [...keysOf(body)].map((k) => k.toLowerCase());
  for (const f of FORBIDDEN_KEYS) expect(keys.some((k) => k.includes(f.toLowerCase())), `payload exposes "${f}"`).toBe(false);
};

async function stockSnapshot(tx: Tx) {
  const [row] = await tx.query(
    tx.raw.sql`SELECT (SELECT coalesce(sum("physicalStock"), 0) FROM "ProductVariant")::int AS physical,
        (SELECT coalesce(sum("reservedStock"), 0) FROM "ProductVariant")::int AS reserved,
        (SELECT count(*) FROM "StockMovement")::int AS movements,
        (SELECT count(*) FROM "StockReservation")::int AS reservations,
        (SELECT count(*) FROM "Order")::int AS orders,
        (SELECT count(*) FROM "Payment")::int AS payments`
      .returnsRow({ physical: 'pg/int4@1', reserved: 'pg/int4@1', movements: 'pg/int4@1', reservations: 'pg/int4@1', orders: 'pg/int4@1', payments: 'pg/int4@1' })
      .build(),
  );
  return row!;
}

describe('PDV', () => {
  it('P01 - acesso: OWNER, MANAGER e SELLER; sem sessão, 401; payloads sem custos, margens ou dados de login', async () => {
    await scenario(async (t) => {
      const p = await product(t, [['Azul', 'M', 5]]);
      for (const role of ['OWNER', 'MANAGER', 'SELLER'] as const) {
        const list = await t.as(role).get(`/pos/products?search=${encodeURIComponent(p.name)}`);
        expect(list.status).toBe(200);
        expect(list.body.items).toHaveLength(1);
        const detail = await t.as(role).get(`/pos/products/${p.id}`);
        expect(detail.status).toBe(200);
        const sellers = await t.as(role).get('/pos/sellers');
        expect(sellers.status).toBe(200);
        expect(Object.keys(sellers.body[0]).sort()).toEqual(['id', 'name']);
        const quote = await t.as(role).post('/pos/cart/quote', { items: [{ productId: p.id, variantId: p.variants[0]!.id, quantity: 1 }] });
        expect(quote.status).toBe(200);
        const lookup = await t.as(role).get(`/pos/lookup?code=${p.variants[0]!.sku}`);
        for (const body of [list.body, detail.body, sellers.body, quote.body, lookup.body]) expectNoRestricted(body);
      }
      expect((await t.as(null).get('/pos/products')).status).toBe(401);
      expect((await t.as(null).post('/pos/cart/quote', { items: [] })).status).toBe(401);
      expect((await t.as(null).get('/pos/held-sales')).status).toBe(401);
      // The PDV grants SELLER nothing administrative: catalog writes and stock history stay forbidden.
      expect((await t.as('SELLER').patch(`/products/${p.id}/status`, { active: false })).status).toBe(403);
      expect((await t.as('SELLER').get('/stock/movements')).status).toBe(403);
    });
  });

  it('P02 - pesquisa por nome, SKU e código de barras; busca exata direciona para a variação', async () => {
    await scenario(async (t) => {
      const barcode = `789${Date.now().toString().slice(-9)}`;
      const p = await product(t, [
        ['Preto', 'P', 3, barcode],
        ['Preto', 'G', 2],
      ]);
      const [vp, vg] = p.variants;
      const byName = await t.as('SELLER').get(`/pos/products?search=${encodeURIComponent(p.name.slice(0, -2))}`);
      expect(byName.body.items.map((i: { id: number }) => i.id)).toContain(p.id);
      const bySku = await t.as('SELLER').get(`/pos/products?search=${encodeURIComponent(vg!.sku.toLowerCase())}`);
      expect(bySku.body.items.map((i: { id: number }) => i.id)).toEqual([p.id]);
      const byBarcode = await t.as('SELLER').get(`/pos/products?search=${barcode}`);
      expect(byBarcode.body.items.map((i: { id: number }) => i.id)).toEqual([p.id]);

      const skuHit = await t.as('SELLER').get(`/pos/lookup?code=${encodeURIComponent(` ${vg!.sku.toLowerCase()} `)}`);
      expect(skuHit.body).toMatchObject({ status: 'match', productId: p.id, variantId: vg!.id, color: 'Preto', size: 'G', availableStock: 2 });
      const barcodeHit = await t.as('SELLER').get(`/pos/lookup?code=${barcode}`);
      expect(barcodeHit.body).toMatchObject({ status: 'match', variantId: vp!.id });
      expect((await t.as('SELLER').get(`/pos/lookup?code=${uid('NADA').toUpperCase()}`)).body.status).toBe('not_found');
      expect((await t.as('SELLER').get('/pos/lookup')).status).toBe(400);
      expect((await t.as('SELLER').get('/pos/products?pageSize=500')).status).toBe(400);
    });
  });

  it('P03 - produto inativo não é vendido; ativo oculto da loja virtual é vendido normalmente', async () => {
    await scenario(async (t) => {
      const hidden = await product(t, [['Verde', 'M', 4]], { visibleOnSite: false });
      const inactive = await product(t, [['Cinza', 'M', 4]]);
      expect((await t.as('MANAGER').patch(`/products/${inactive.id}/status`, { active: false })).status).toBe(200);

      const hiddenSearch = await t.as('SELLER').get(`/pos/products?search=${encodeURIComponent(hidden.name)}`);
      expect(hiddenSearch.body.items).toHaveLength(1);
      const hiddenQuote = await t.as('SELLER').post('/pos/cart/quote', { items: [{ productId: hidden.id, variantId: hidden.variants[0]!.id, quantity: 2 }] });
      expect(hiddenQuote.body).toMatchObject({ valid: true, subtotal: '200.00', total: '200.00' });

      for (const role of ['SELLER', 'OWNER'] as const) {
        expect((await t.as(role).get(`/pos/products?search=${encodeURIComponent(inactive.name)}`)).body.items).toHaveLength(0);
        expect((await t.as(role).get(`/pos/products/${inactive.id}`)).status).toBe(404);
        expect((await t.as(role).get(`/pos/lookup?code=${inactive.variants[0]!.sku}`)).body.status).toBe('inactive');
        const q = await t.as(role).post('/pos/cart/quote', { items: [{ productId: inactive.id, variantId: inactive.variants[0]!.id, quantity: 1 }] });
        expect(q.body.valid).toBe(false);
        expect(q.body.lines[0].issues.map((i: { code: string }) => i.code)).toContain('PRODUCT_INACTIVE');
      }
    });
  });

  it('P04 - preço vem do servidor e usa a promoção; preço enviado pelo cliente é recusado', async () => {
    await scenario(async (t) => {
      const p = await product(t, [['Azul', 'P', 10]], { salePrice: '120.00', promotionalPrice: '89.90' });
      const q = await t.as('SELLER').post('/pos/cart/quote', { items: [{ productId: p.id, variantId: p.variants[0]!.id, quantity: 3 }] });
      expect(q.body.lines[0]).toMatchObject({ salePrice: '120.00', promotionalPrice: '89.90', unitPrice: '89.90', onPromotion: true, lineTotal: '269.70' });
      expect(q.body).toMatchObject({ subtotal: '269.70', total: '269.70', pieceCount: 3, itemCount: 1 });
      const tampered = await t.as('SELLER').post('/pos/cart/quote', { items: [{ productId: p.id, variantId: p.variants[0]!.id, quantity: 1, unitPrice: '0.01' }] });
      expect(tampered.status).toBe(400);
    });
  });

  it('P05 - quantidade: inteira, positiva e limitada ao disponível (agrupando variações idênticas)', async () => {
    await scenario(async (t, tx) => {
      const p = await product(t, [['Rosa', 'M', 3]]);
      const v = p.variants[0]!.id;
      for (const quantity of [0, -1, 1.5, '2']) {
        expect((await t.as('SELLER').post('/pos/cart/quote', { items: [{ productId: p.id, variantId: v, quantity }] })).status).toBe(400);
      }
      const ok = await t.as('SELLER').post('/pos/cart/quote', { items: [{ productId: p.id, variantId: v, quantity: 3 }] });
      expect(ok.body).toMatchObject({ valid: true });
      expect(ok.body.lines[0].maxQuantity).toBe(3);
      const grouped = await t.as('SELLER').post('/pos/cart/quote', {
        items: [
          { productId: p.id, variantId: v, quantity: 2 },
          { productId: p.id, variantId: v, quantity: 2 },
        ],
      });
      expect(grouped.body.lines).toHaveLength(1);
      expect(grouped.body.lines[0].quantity).toBe(4);
      expect(grouped.body.valid).toBe(false);
      expect(grouped.body.lines[0].issues[0].code).toBe('INSUFFICIENT_STOCK');
      // Reserved pieces (online orders) are not available to the counter.
      await exec(tx, tx.raw.sql`UPDATE "ProductVariant" SET "reservedStock" = 1 WHERE id = ${v}`);
      const reserved = await t.as('SELLER').post('/pos/cart/quote', { items: [{ productId: p.id, variantId: v, quantity: 3 }] });
      expect(reserved.body.valid).toBe(false);
      expect(reserved.body.lines[0]).toMatchObject({ maxQuantity: 2, variant: { availableStock: 2 } });
    });
  });

  it('P06 - consumo agregado de SKUs compartilhados entre produto simples e conjuntos', async () => {
    await scenario(async (t, tx) => {
      const top = await product(t, [['Branco', 'M', 3]]);
      const bottom = await product(t, [['Preto', 'M', 10]]);
      const k = await kit(t, tx, [
        { productId: top.id, quantity: 2 },
        { productId: bottom.id, quantity: 1 },
      ]);
      const kitLine = (quantity: number) => ({
        productId: k.id,
        quantity,
        components: [
          { kitComponentId: k.componentOf(top.id), variantId: top.variants[0]!.id },
          { kitComponentId: k.componentOf(bottom.id), variantId: bottom.variants[0]!.id },
        ],
      });
      const simple = (quantity: number) => ({ productId: top.id, variantId: top.variants[0]!.id, quantity });

      const fits = await t.as('SELLER').post('/pos/cart/quote', { items: [simple(1), kitLine(1)] });
      expect(fits.body.valid).toBe(true);
      expect(fits.body.pieceCount).toBe(4);
      expect(fits.body.lines.map((l: { maxQuantity: number }) => l.maxQuantity)).toEqual([1, 1]);
      expect(fits.body.subtotal).toBe('350.00');

      // 2 avulsas + 1 conjunto (2 peças do mesmo SKU) = 4 > 3 disponíveis: as duas linhas são sinalizadas.
      const over = await t.as('SELLER').post('/pos/cart/quote', { items: [simple(2), kitLine(1)] });
      expect(over.body.valid).toBe(false);
      for (const line of over.body.lines) expect(line.issues.map((i: { code: string }) => i.code)).toContain('INSUFFICIENT_STOCK');

      // Composição incompleta do conjunto é recusada.
      const incomplete = await t.as('SELLER').post('/pos/cart/quote', { items: [{ ...kitLine(1), components: kitLine(1).components.slice(0, 1) }] });
      expect(incomplete.body.lines[0].issues.map((i: { code: string }) => i.code)).toContain('COMPOSITION_INVALID');
      // Variação de outro produto no lugar do componente.
      const wrong = await t.as('SELLER').post('/pos/cart/quote', {
        items: [{ productId: k.id, quantity: 1, components: [{ kitComponentId: k.componentOf(top.id), variantId: bottom.variants[0]!.id }, kitLine(1).components[1]] }],
      });
      expect(wrong.body.valid).toBe(false);

      const picker = await t.as('SELLER').get(`/pos/products/${k.id}`);
      expect(picker.body.components).toHaveLength(2);
      expect(picker.body.components[0].variants[0]).toMatchObject({ availableStock: 3 });
    });
  });

  it('P07 - descontos: limite de 5% para SELLER em % e em R$; gerente acima; nunca acima do subtotal', async () => {
    await scenario(async (t) => {
      const p = await product(t, [['Azul', 'G', 10]], { salePrice: '100.00', promotionalPrice: '80.00' });
      const items = [{ productId: p.id, variantId: p.variants[0]!.id, quantity: 2 }]; // subtotal efetivo 160,00
      const quote = (role: 'SELLER' | 'MANAGER' | 'OWNER', discount: object) => t.as(role).post('/pos/cart/quote', { items, discount });

      const five = await quote('SELLER', { type: 'PERCENT', value: '5' });
      expect(five.body).toMatchObject({ subtotal: '160.00', discountTotal: '8.00', total: '152.00', valid: true, discountLimitPercent: '5.00' });
      expect((await quote('SELLER', { type: 'AMOUNT', value: '8.00' })).body.total).toBe('152.00');

      for (const d of [
        { type: 'PERCENT', value: '5.01' },
        { type: 'AMOUNT', value: '8.01' },
        { type: 'PERCENT', value: '50' },
      ]) {
        const r = await quote('SELLER', d);
        expect(r.body.valid).toBe(false);
        expect(r.body.discount.error.code).toBe('DISCOUNT_REQUIRES_AUTHORIZATION');
        expect(r.body.total).toBe('160.00');
      }
      // Only one discount per sale: a second one (or extra fields) is rejected by validation.
      expect((await t.as('SELLER').post('/pos/cart/quote', { items, discount: [{ type: 'PERCENT', value: '5' }, { type: 'AMOUNT', value: '8' }] })).status).toBe(400);
      expect((await t.as('SELLER').post('/pos/cart/quote', { items, discount: { type: 'PERCENT', value: '5', extra: '5' } })).status).toBe(400);
      expect((await t.as('SELLER').post('/pos/cart/quote', { items, discounts: [] })).status).toBe(400);

      // Sprint 08.3.1 (regra aprovada): MANAGER até 20%; acima de 20% só OWNER e com justificativa.
      expect((await quote('MANAGER', { type: 'PERCENT', value: '20' })).body).toMatchObject({ valid: true, discountTotal: '32.00', total: '128.00', discountLimitPercent: '20.00' });
      const above = (await quote('MANAGER', { type: 'PERCENT', value: '30', reason: 'Avaria' })).body;
      expect(above.discount).toMatchObject({ requiredRole: 'OWNER', requestedAmount: '48.00', error: { code: 'DISCOUNT_REQUIRES_AUTHORIZATION' } });
      expect((await quote('OWNER', { type: 'PERCENT', value: '30' })).body.discount.error.code).toBe('DISCOUNT_REASON_REQUIRED');
      expect((await quote('OWNER', { type: 'PERCENT', value: '30', reason: 'Avaria' })).body).toMatchObject({ valid: true, discountTotal: '48.00', total: '112.00' });
      expect((await quote('OWNER', { type: 'AMOUNT', value: '160.00', reason: 'Cortesia' })).body).toMatchObject({ valid: true, total: '0.00' });
      expect((await quote('OWNER', { type: 'AMOUNT', value: '160.01' })).body.discount.error.code).toBe('DISCOUNT_EXCEEDS_SUBTOTAL');
      expect((await quote('OWNER', { type: 'PERCENT', value: '101' })).body.discount.error.code).toBe('DISCOUNT_EXCEEDS_SUBTOTAL');
      expect((await quote('OWNER', { type: 'AMOUNT', value: '-1' })).status).toBe(400);

      // Holding a sale enforces the same limit (403), also when the selected seller is a manager.
      const held = await t.as('SELLER').post('/pos/held-sales', { items, sellerId: t.users.MANAGER, discount: { type: 'PERCENT', value: '10' } });
      expect(held.status).toBe(403);
      expect(held.body.code).toBe('DISCOUNT_REQUIRES_AUTHORIZATION');
    });
  });

  it('P08 - carrinho, espera e recuperação não alteram estoque, reservas, pedidos nem pagamentos', async () => {
    await scenario(async (t, tx) => {
      const p = await product(t, [['Azul', 'M', 6]]);
      const before = await stockSnapshot(tx);
      const items = [{ productId: p.id, variantId: p.variants[0]!.id, quantity: 4 }];
      await t.as('SELLER').post('/pos/cart/quote', { items });
      const held = await t.as('SELLER').post('/pos/held-sales', { items, sellerId: t.users.SELLER });
      expect(held.status, JSON.stringify(held.body)).toBe(201);
      await t.as('SELLER').get(`/pos/held-sales/${held.body.id}`);
      const k = rkey();
      expect((await t.as('SELLER').post(`/pos/held-sales/${held.body.id}/resume`, { resumeKey: k })).status).toBe(200);
      expect((await t.as('SELLER').post(`/pos/held-sales/${held.body.id}/resume`, { resumeKey: k })).body.replayed).toBe(true);
      expect((await t.as('SELLER').post(`/pos/held-sales/${held.body.id}/confirm`, { resumeKey: k })).status).toBe(200);
      expect(await stockSnapshot(tx)).toEqual(before);
    });
  });

  it('P09 - vendas em espera: colocar, listar, recuperar uma única vez e excluir com registro do operador', async () => {
    await scenario(async (t, tx) => {
      const p = await product(t, [['Azul', 'M', 6], ['Azul', 'G', 6]]);
      const items = [
        { productId: p.id, variantId: p.variants[0]!.id, quantity: 1 },
        { productId: p.id, variantId: p.variants[1]!.id, quantity: 2 },
      ];
      const held = await t.as('SELLER').post('/pos/held-sales', {
        items,
        sellerId: t.users.OWNER,
        customerName: '  Maria   Silva ',
        customerPhone: '(11) 98888-7777',
        discount: { type: 'AMOUNT', value: '10.00' },
      });
      expect(held.status, JSON.stringify(held.body)).toBe(201);
      expect(held.body).toMatchObject({
        status: 'HELD',
        seller: { id: t.users.OWNER },
        createdBy: { id: t.users.SELLER },
        customerName: 'Maria Silva',
        customerPhoneMasked: '(11) *****-7777',
        itemCount: 2,
        pieceCount: 3,
        subtotal: '300.00',
        total: '290.00',
        discountType: 'AMOUNT',
        discountValue: '10.00',
      });
      const id = held.body.id as number;

      expect(held.body).not.toHaveProperty('customerPhone');
      const list = await t.as('MANAGER').get('/pos/held-sales');
      expect(list.body.items.map((h: { id: number }) => h.id)).toContain(id);
      // Privacy: the list never carries the full phone (nor the recovery key).
      expect(JSON.stringify(list.body)).not.toContain('11988887777');
      expect(JSON.stringify(list.body)).not.toContain('resumeKey');

      const preview = await t.as('SELLER').get(`/pos/held-sales/${id}`);
      expect(preview.body).toMatchObject({ divergences: [], seller: { id: t.users.OWNER }, quote: { valid: true, total: '290.00' }, customerPhone: null, customerPhoneMasked: '(11) *****-7777' });
      // Preview does not claim it.
      expect((await t.as('SELLER').get('/pos/held-sales')).body.items.map((h: { id: number }) => h.id)).toContain(id);

      const k = rkey();
      const resumed = await t.as('SELLER').post(`/pos/held-sales/${id}/resume`, { resumeKey: k });
      expect(resumed.status).toBe(200);
      expect(resumed.body).toMatchObject({ status: 'RESUMING', replayed: false, resumeKey: k, customerName: 'Maria Silva', customerPhone: '11988887777' });
      expect(resumed.body.items).toEqual(items);
      expect(resumed.body.discount).toEqual({ type: 'AMOUNT', value: '10.00' });
      const again = await t.as('MANAGER').post(`/pos/held-sales/${id}/resume`, { resumeKey: rkey() });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('HELD_SALE_CLAIMED_BY_OTHER');
      expect((await t.as('SELLER').delete(`/pos/held-sales/${id}`)).body.code).toBe('HELD_SALE_RESUME_IN_PROGRESS');
      expect((await t.as('SELLER').post(`/pos/held-sales/${id}/confirm`, { resumeKey: k })).body).toMatchObject({ status: 'RESUMED', replayed: false });
      expect((await t.as('MANAGER').post(`/pos/held-sales/${id}/resume`, { resumeKey: rkey() })).body.code).toBe('HELD_SALE_ALREADY_RESOLVED');
      expect((await t.as('SELLER').delete(`/pos/held-sales/${id}`)).status).toBe(409);
      expect((await t.as('SELLER').get('/pos/held-sales')).body.items.map((h: { id: number }) => h.id)).not.toContain(id);

      const other = await t.as('SELLER').post('/pos/held-sales', { items, sellerId: t.users.SELLER });
      const del = await t.as('SELLER').delete(`/pos/held-sales/${other.body.id}`);
      expect(del.status).toBe(200);
      expect((await t.as('SELLER').post(`/pos/held-sales/${other.body.id}/resume`, { resumeKey: rkey() })).status).toBe(409);
      expect((await t.as('SELLER').post(`/pos/held-sales/${other.body.id}/resume`)).status).toBe(400);
      expect((await t.as('SELLER').get('/pos/held-sales/999999999')).status).toBe(404);

      const rows = await tx.query(
        tx.raw.sql`SELECT status, "resolvedById" FROM "PosHeldSale" WHERE id IN (${id}, ${other.body.id}) ORDER BY id`
          .returnsRow({ status: 'pg/text@1', resolvedById: 'pg/int4@1' })
          .build(),
      );
      expect(rows.map((r) => [r.status, r.resolvedById])).toEqual([
        ['RESUMED', t.users.SELLER],
        ['DISCARDED', t.users.SELLER],
      ]);
      // No order, pending or otherwise, was created (reservation expiry never sees held sales).
      expect(await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "Order" WHERE "createdAt" >= now()`)).toBe(0);

      // Validation: seller must be an active user; empty cart and invalid phone are refused.
      expect((await t.as('SELLER').post('/pos/held-sales', { items, sellerId: 999999999 })).body.code).toBe('SELLER_INVALID');
      expect((await t.as('SELLER').post('/pos/held-sales', { items: [], sellerId: t.users.SELLER })).body.code).toBe('CART_EMPTY');
      expect((await t.as('SELLER').post('/pos/held-sales', { items, sellerId: t.users.SELLER, customerPhone: '123' })).body.code).toBe('INVALID_PHONE');
      await exec(tx, tx.raw.sql`UPDATE "User" SET active = false WHERE id = ${t.users.MANAGER}`);
      expect((await t.as('SELLER').post('/pos/held-sales', { items, sellerId: t.users.MANAGER })).body.code).toBe('SELLER_INVALID');
      expect((await t.as('SELLER').get('/pos/sellers')).body.map((s: { id: number }) => s.id)).not.toContain(t.users.MANAGER);
    });
  });

  it('P10 - ao recuperar, preço e disponibilidade são revalidados e as divergências informadas', async () => {
    await scenario(async (t, tx) => {
      const p = await product(t, [['Azul', 'M', 5]]);
      const v = p.variants[0]!.id;
      const held = await t.as('MANAGER').post('/pos/held-sales', {
        items: [{ productId: p.id, variantId: v, quantity: 4 }],
        sellerId: t.users.SELLER,
        discount: { type: 'PERCENT', value: '10' },
      });
      expect(held.status, JSON.stringify(held.body)).toBe(201);
      expect(held.body.total).toBe('360.00');

      await exec(tx, tx.raw.sql`UPDATE "Product" SET "salePrice" = ${'120.00'}::numeric WHERE id = ${p.id}`);
      await exec(tx, tx.raw.sql`UPDATE "ProductVariant" SET "reservedStock" = 2 WHERE id = ${v}`);

      // A SELLER resumes: the manager's 10% exceeds the seller's limit and is not reapplied.
      const preview = await t.as('SELLER').get(`/pos/held-sales/${held.body.id}`);
      const kinds = preview.body.divergences.map((d: { kind: string }) => d.kind);
      expect(kinds).toEqual(expect.arrayContaining(['PRICE_CHANGED', 'ITEM_UNAVAILABLE', 'DISCOUNT_REMOVED', 'TOTAL_CHANGED']));
      // Sprint 08.3.1: the held discount comes back pending a NEW manager authorization (never reused).
      expect(kinds).toContain('DISCOUNT_NEEDS_AUTHORIZATION');
      expect(preview.body.pendingDiscount).toMatchObject({ requiredRole: 'MANAGER' });
      expect(preview.body.divergences.find((d: { kind: string }) => d.kind === 'PRICE_CHANGED')).toMatchObject({ before: '100.00', after: '120.00' });
      expect(preview.body.quote).toMatchObject({ subtotal: '480.00', total: '480.00', valid: false });
      expect(preview.body.quote.lines[0].maxQuantity).toBe(3);
      expect(preview.body.discount).toBeNull();

      // The manager still keeps the discount.
      const asManager = await t.as('MANAGER').get(`/pos/held-sales/${held.body.id}`);
      expect(asManager.body.discount).toEqual({ type: 'PERCENT', value: '10.00' });
      expect(asManager.body.quote.total).toBe('432.00');

      // Inactive product held: reported, not hidden.
      await exec(tx, tx.raw.sql`UPDATE "Product" SET active = false WHERE id = ${p.id}`);
      const inactive = await t.as('MANAGER').post(`/pos/held-sales/${held.body.id}/resume`, { resumeKey: rkey() });
      expect(inactive.status).toBe(200);
      expect(inactive.body.divergences.some((d: { message?: string }) => d.message?.includes('inativo'))).toBe(true);
    });
  });
  it('P11 - recuperação em duas fases: repetição idempotente, queda após confirmação no servidor, retomada e devolução à espera', async () => {
    await scenario(async (t, tx) => {
      const p = await product(t, [['Azul', 'M', 6]]);
      const items = [{ productId: p.id, variantId: p.variants[0]!.id, quantity: 2 }];
      const before = await stockSnapshot(tx);
      const held = await t.as('SELLER').post('/pos/held-sales', { items, sellerId: t.users.SELLER, customerName: 'Ana', customerPhone: '75999994321' });
      const id = held.body.id as number;
      const url = `/pos/held-sales/${id}`;

      // The server claims it; the response is "lost". The same request (same key) replays the same recovery.
      const k1 = rkey();
      const first = await t.as('SELLER').post(`${url}/resume`, { resumeKey: k1 });
      expect(first.body).toMatchObject({ status: 'RESUMING', replayed: false });
      const retry = await t.as('SELLER').post(`${url}/resume`, { resumeKey: k1 });
      expect(retry.status).toBe(200);
      expect(retry.body).toMatchObject({ status: 'RESUMING', replayed: true, customerPhone: '75999994321', items });

      // A different key (another tab / a new independent attempt) is refused without retake.
      expect((await t.as('SELLER').post(`${url}/resume`, { resumeKey: rkey() })).body.code).toBe('HELD_SALE_RESUME_IN_PROGRESS');
      // The interrupted recovery stays visible (masked) and identifies who holds it.
      const listed = (await t.as('MANAGER').get('/pos/held-sales')).body.items.find((h: { id: number }) => h.id === id);
      expect(listed).toMatchObject({ status: 'RESUMING', claimedBy: { id: t.users.SELLER }, customerPhoneMasked: '(75) *****-4321' });

      // Another operator can neither take it, confirm it, nor get its data.
      const stolen = await t.as('OWNER').post(`${url}/resume`, { resumeKey: k1 });
      expect(stolen.body.code).toBe('HELD_SALE_CLAIMED_BY_OTHER');
      expect(JSON.stringify(stolen.body)).not.toContain('75999994321');
      expect((await t.as('OWNER').post(`${url}/confirm`, { resumeKey: k1 })).body.code).toBe('HELD_SALE_CLAIMED_BY_OTHER');

      // Same operator, explicit retake: new key; the old key can no longer confirm (no duplicated attendance).
      const k2 = rkey();
      expect((await t.as('SELLER').post(`${url}/resume`, { resumeKey: k2, retake: true })).body).toMatchObject({ status: 'RESUMING', replayed: false });
      expect((await t.as('SELLER').post(`${url}/confirm`, { resumeKey: k1 })).body.code).toBe('RESUME_KEY_SUPERSEDED');

      // Release back to the list (here by a manager; another SELLER is refused — see the concurrency suite).
      expect((await t.as('MANAGER').post(`${url}/release`)).body).toMatchObject({ status: 'HELD', replayed: false });
      expect((await t.as('MANAGER').post(`${url}/release`)).body).toMatchObject({ status: 'HELD', replayed: true });
      expect((await t.as('SELLER').post(`${url}/confirm`, { resumeKey: k2 })).body.code).toBe('HELD_SALE_RESUME_RELEASED');

      // Confirmation lands on the server, its response is lost; the retry is idempotent.
      const k3 = rkey();
      await t.as('SELLER').post(`${url}/resume`, { resumeKey: k3 });
      expect((await t.as('SELLER').post(`${url}/confirm`, { resumeKey: k3 })).body).toMatchObject({ status: 'RESUMED', replayed: false });
      expect((await t.as('SELLER').post(`${url}/confirm`, { resumeKey: k3 })).body).toMatchObject({ status: 'RESUMED', replayed: true });
      expect((await t.as('SELLER').post(`${url}/resume`, { resumeKey: k3 })).body.code).toBe('HELD_SALE_ALREADY_RESOLVED');
      expect((await t.as('SELLER').post(`${url}/release`)).body.code).toBe('HELD_SALE_ALREADY_RESOLVED');

      // A key is single-sale.
      const other = await t.as('SELLER').post('/pos/held-sales', { items, sellerId: t.users.SELLER });
      expect((await t.as('SELLER').post(`/pos/held-sales/${other.body.id}/resume`, { resumeKey: k3 })).body.code).toBe('RESUME_KEY_CONFLICT');

      const audit = await tx.query(
        tx.raw.sql`SELECT status, "claimedById", "resolvedById", "lastReleasedById", "resumeKey" FROM "PosHeldSale" WHERE id = ${id}`
          .returnsRow({ status: 'pg/text@1', claimedById: 'pg/int4@1', resolvedById: 'pg/int4@1', lastReleasedById: 'pg/int4@1', resumeKey: 'pg/text@1' })
          .build(),
      );
      expect(audit[0]).toEqual({ status: 'RESUMED', claimedById: t.users.SELLER, resolvedById: t.users.SELLER, lastReleasedById: t.users.MANAGER, resumeKey: k3 });
      expect(await stockSnapshot(tx)).toEqual(before);
    });
  });

  it('P12 - venda recuperada colocada em espera de novo encerra a recuperação original na mesma transação', async () => {
    await scenario(async (t) => {
      const p = await product(t, [['Azul', 'M', 6]]);
      const items = [{ productId: p.id, variantId: p.variants[0]!.id, quantity: 1 }];
      const held = await t.as('SELLER').post('/pos/held-sales', { items, sellerId: t.users.SELLER });
      const k = rkey();
      await t.as('SELLER').post(`/pos/held-sales/${held.body.id}/resume`, { resumeKey: k });
      // Confirmation never arrived; the operator holds the cart again.
      const again = await t.as('SELLER').post('/pos/held-sales', { items, sellerId: t.users.SELLER, resumedFrom: { heldSaleId: held.body.id, resumeKey: k } });
      expect(again.status, JSON.stringify(again.body)).toBe(201);
      const open = (await t.as('SELLER').get('/pos/held-sales')).body.items.map((h: { id: number }) => h.id);
      expect(open).toContain(again.body.id);
      expect(open).not.toContain(held.body.id);
      // With a wrong key nothing is created (the whole hold rolls back).
      const k2 = rkey();
      await t.as('SELLER').post(`/pos/held-sales/${again.body.id}/resume`, { resumeKey: k2 });
      const refused = await t.as('SELLER').post('/pos/held-sales', { items, sellerId: t.users.SELLER, resumedFrom: { heldSaleId: again.body.id, resumeKey: rkey() } });
      expect(refused.body.code).toBe('RESUME_KEY_SUPERSEDED');
      const ids = (await t.as('SELLER').get('/pos/held-sales')).body.items.map((h: { id: number }) => h.id);
      expect(ids.filter((x: number) => x === again.body.id || x === held.body.id)).toEqual([again.body.id]);
      expect((await t.as('SELLER').get(`/pos/held-sales/${again.body.id}`)).body.heldSale.status).toBe('RESUMING');
    });
  });
});
