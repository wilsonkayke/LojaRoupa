/**
 * Catalog (categories, products, variants, kits, initial stock) through the
 * full HTTP stack. Every test runs in a transaction that is always rolled
 * back; see catalog-harness.ts for the schema isolation.
 */
import { describe, expect, it } from 'vitest';
import { buildCatalogApp, count, type CatalogApp } from './catalog-harness';
import { uid, withRollback, type Tx } from './helpers';
import { CatalogDb } from '../../src/catalog/shared/catalog-db';
import { StockService } from '../../src/catalog/stock/stock.service';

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

const variant = (color: string, size: string, extra: Record<string, unknown> = {}) => ({ color, size, costPrice: '40.00', ...extra });

function simpleProduct(extra: Record<string, unknown> = {}) {
  return {
    type: 'SIMPLE',
    name: uid('Camiseta'),
    salePrice: '129.90',
    variants: [variant('Preta', 'M', { initialStock: 3 })],
    ...extra,
  };
}

async function createCategory(t: CatalogApp, name = uid('Categoria')) {
  const res = await t.as('MANAGER').post('/categories', { name });
  expect(res.status).toBe(201);
  return res.body as { id: number; name: string; active: boolean };
}

async function createProduct(t: CatalogApp, body: Record<string, unknown>) {
  const res = await t.as('MANAGER').post('/products', body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

describe('Catálogo (integração, rollback)', () => {
  it('C01 - cria categoria normalizada e impede nome duplicado (espaços e caixa)', async () => {
    await scenario(async (t) => {
      const name = uid('Camisas');
      const created = await createCategory(t, `  ${name}   Sociais `);
      expect(created).toMatchObject({ name: `${name} Sociais`, active: true, productCount: 0 });

      const dup = await t.as('OWNER').post('/categories', { name: `${name.toUpperCase()}  sociais` });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('CATEGORY_NAME_TAKEN');

      const other = await createCategory(t);
      const rename = await t.as('MANAGER').patch(`/categories/${other.id}`, { name: `${name} sociais` });
      expect(rename.status).toBe(409);
    });
  });

  it('C02 - inativa categoria sem apagar vínculos; vendedor vê só ativas; inativa não pode ser vinculada', async () => {
    await scenario(async (t) => {
      const cat = await createCategory(t);
      const p = await createProduct(t, simpleProduct({ categoryIds: [cat.id] }));
      const off = await t.as('MANAGER').patch(`/categories/${cat.id}/status`, { active: false });
      expect(off.body).toMatchObject({ active: false, productCount: 1 });

      const sellerList = await t.as('SELLER').get('/categories');
      expect(sellerList.body.some((c: { id: number }) => c.id === cat.id)).toBe(false);
      expect((await t.as('SELLER').get(`/categories/${cat.id}`)).status).toBe(404);

      const detail = await t.as('MANAGER').get(`/products/${p.id}`);
      expect(detail.body.categories).toEqual([{ id: cat.id, name: cat.name, active: false }]);

      const link = await t.as('MANAGER').post('/products', simpleProduct({ categoryIds: [cat.id] }));
      expect(link.status).toBe(400);
      expect(link.body.code).toBe('CATEGORY_INACTIVE');
    });
  });

  it('P01 - produto simples com grade de variações, SKUs gerados e movimentações do estoque inicial', async () => {
    await scenario(async (t, tx) => {
      const cat1 = await createCategory(t);
      const cat2 = await createCategory(t);
      const body = simpleProduct({
        promotionalPrice: '99.90',
        categoryIds: [cat1.id, cat2.id, cat1.id],
        variants: [
          variant(' preta ', 'p', { initialStock: 2 }),
          variant('Preta', 'M', { initialStock: 4 }),
          variant('PRETA', 'gg', { initialStock: 0 }),
          variant('azul   marinho', 'M', { initialStock: 1, minimumStock: 0 }),
          variant('Azul Marinho', '38 / 39', { sku: 'meia-am-3839', barcode: '0001234567890' }),
        ],
      });
      const p = await createProduct(t, body);
      expect(p).toMatchObject({ type: 'SIMPLE', salePrice: '129.90', promotionalPrice: '99.90', active: true, visibleOnSite: false });
      expect(p.categories).toHaveLength(2);
      expect(p.variants.map((v: { color: string; size: string }) => `${v.color}/${v.size}`)).toEqual([
        'Preta/P',
        'Preta/M',
        'Preta/GG',
        'Azul Marinho/M',
        'Azul Marinho/38/39',
      ]);
      const [pp, pm, pgg, am, meia] = p.variants;
      expect(pp.sku).toBe(`P${p.id}-PRETA-P`);
      expect(meia).toMatchObject({ sku: 'MEIA-AM-3839', barcode: '0001234567890', availableStock: 0, minimumStock: 2 });
      expect(am).toMatchObject({ availableStock: 1, minimumStock: 0, physicalStock: 1, reservedStock: 0 });
      expect(pm.availableStock).toBe(4);
      expect(pgg.availableStock).toBe(0);
      expect(p.availableStock).toBe(7);
      expect(p.stockStatus).toBe('low_stock'); // Preta/P has 2 <= minimum 2

      // One movement per positive entry, none for zero; responsible user recorded.
      const movements = await tx.query(
        tx.raw.sql`SELECT m."variantId", m.type, m.quantity, m."physicalStockAfter", m."reservedStockAfter", m."userId", m.reason
            FROM "StockMovement" m JOIN "ProductVariant" v ON v.id = m."variantId" WHERE v."productId" = ${p.id} ORDER BY m."variantId"`
          .returnsRow({ variantId: 'pg/int4@1', type: 'pg/text@1', quantity: 'pg/int4@1', physicalStockAfter: 'pg/int4@1', reservedStockAfter: 'pg/int4@1', userId: { codecId: 'pg/int4@1', nullable: true }, reason: 'pg/text@1' })
          .build(),
      );
      expect(movements).toEqual([
        { variantId: pp.id, type: 'INITIAL', quantity: 2, physicalStockAfter: 2, reservedStockAfter: 0, userId: t.users.MANAGER, reason: 'Estoque inicial no cadastro do produto' },
        { variantId: pm.id, type: 'INITIAL', quantity: 4, physicalStockAfter: 4, reservedStockAfter: 0, userId: t.users.MANAGER, reason: 'Estoque inicial no cadastro do produto' },
        { variantId: am.id, type: 'INITIAL', quantity: 1, physicalStockAfter: 1, reservedStockAfter: 0, userId: t.users.MANAGER, reason: 'Estoque inicial no cadastro do produto' },
      ]);

      // Balances are read-only after creation: the SKU of a variant with history is locked.
      const lock = await t.as('MANAGER').patch(`/products/${p.id}/variants/${pp.id}`, { sku: 'NOVO-SKU' });
      expect(lock.status).toBe(409);
      expect(lock.body.code).toBe('SKU_LOCKED');
      const edit = await t.as('MANAGER').patch(`/products/${p.id}/variants/${meia.id}`, { sku: 'meia novo', costPrice: '12.5', minimumStock: 5, barcode: null });
      expect(edit.status).toBe(200);
      expect(edit.body.variants[4]).toMatchObject({ sku: 'MEIA-NOVO', costPrice: '12.50', minimumStock: 5, barcode: null });
    });
  });

  it('P02 - conjunto: componentes simples, sem estoque próprio, sem autorreferência nem aninhamento', async () => {
    await scenario(async (t, tx) => {
      const top = await createProduct(t, simpleProduct({ variants: [variant('Branca', 'M', { initialStock: 5 })] }));
      const bottom = await createProduct(t, simpleProduct({ variants: [variant('Azul', '40', { initialStock: 2 })] }));
      const kitBody = { type: 'KIT', name: uid('Conjunto'), salePrice: '199.90', promotionalPrice: '179.90', kitComponents: [
        { componentProductId: top.id, quantity: 1 },
        { componentProductId: bottom.id, quantity: 1 },
      ] };
      const movementsBefore = await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement"`);
      const kit = await createProduct(t, kitBody);
      expect(kit).toMatchObject({ type: 'KIT', variants: [], promotionalPrice: '179.90', availableStock: 2 });
      expect(kit.kitComponents.map((c: { componentProductId: number }) => c.componentProductId)).toEqual([top.id, bottom.id]);
      expect(await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement"`)).toBe(movementsBefore);

      const withVariants = await t.as('MANAGER').post('/products', { ...kitBody, name: uid('Conjunto'), variants: [variant('Preta', 'M')] });
      expect(withVariants.body.code).toBe('VARIANTS_NOT_ALLOWED');
      const nested = await t.as('MANAGER').post('/products', { ...kitBody, name: uid('Conjunto'), kitComponents: [{ componentProductId: kit.id, quantity: 1 }] });
      expect(nested.body.code).toBe('COMPONENT_NOT_SIMPLE');
      const { type: _type, ...kitEdit } = kitBody;
      const self = await t.as('MANAGER').patch(`/products/${kit.id}`, { ...kitEdit, kitComponents: [{ componentProductId: kit.id, quantity: 1 }] });
      expect(self.body.code).toBe('COMPONENT_SELF');
      const repeated = await t.as('MANAGER').post('/products', { ...kitBody, name: uid('Conjunto'), kitComponents: [
        { componentProductId: top.id, quantity: 1 },
        { componentProductId: top.id, quantity: 2 },
      ] });
      expect(repeated.body.code).toBe('DUPLICATE_COMPONENT');

      // Removing a component is a soft removal; re-adding revives it.
      const edited = await t.as('MANAGER').patch(`/products/${kit.id}`, { ...kitEdit, kitComponents: [{ componentProductId: top.id, quantity: 2 }] });
      expect(edited.body.kitComponents).toEqual([expect.objectContaining({ componentProductId: top.id, quantity: 2 })]);
      expect(await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "KitComponent" WHERE "kitProductId" = ${kit.id}`)).toBe(2);
    });
  });

  it('P03 - SKU, código de barras e combinação duplicados', async () => {
    await scenario(async (t) => {
      const a = await createProduct(t, simpleProduct({ variants: [variant('Preta', 'M', { sku: 'CAM-001', barcode: '0078912345678' })] }));

      const sku = await t.as('MANAGER').post('/products', simpleProduct({ variants: [variant('Preta', 'G', { sku: ' cam-001 ' })] }));
      expect(sku.status).toBe(409);
      expect(sku.body.code).toBe('SKU_TAKEN');

      const barcode = await t.as('MANAGER').post('/products', simpleProduct({ variants: [variant('Preta', 'G', { barcode: '0078912345678' })] }));
      expect(barcode.status).toBe(409);
      expect(barcode.body.code).toBe('BARCODE_TAKEN');

      const inRequest = await t.as('MANAGER').post('/products', simpleProduct({ variants: [variant('Preta', 'M'), variant(' PRETA ', ' m ')] }));
      expect(inRequest.status).toBe(400);
      expect(inRequest.body.code).toBe('DUPLICATE_VARIANT');

      const existing = await t.as('MANAGER').post(`/products/${a.id}/variants`, { variants: [variant('preta', 'm')] });
      expect(existing.status).toBe(409);
      expect(existing.body.code).toBe('VARIANT_COMBINATION_TAKEN');

      // A generated SKU that collides with a manual one gets a suffix instead of failing.
      const b = await createProduct(t, simpleProduct({ variants: [variant('Preta', 'G', { sku: `P${a.id + 1}-PRETA-M` })] }));
      const added = await t.as('MANAGER').post(`/products/${b.id}/variants`, { variants: [variant('Preta', 'M')] });
      expect(added.status, JSON.stringify(added.body)).toBe(201);
      expect(added.body.variants.map((v: { sku: string }) => v.sku)).toContain(`P${b.id}-PRETA-M`);
    });
  });

  it('P04 - preços inválidos e estoque inicial negativo são rejeitados; saldos não são aceitos no DTO', async () => {
    await scenario(async (t) => {
      const post = (extra: Record<string, unknown>) => t.as('MANAGER').post('/products', simpleProduct(extra));
      expect((await post({ promotionalPrice: '129.90' })).body.code).toBe('INVALID_PROMOTIONAL_PRICE');
      expect((await post({ promotionalPrice: '150.00' })).body.code).toBe('INVALID_PROMOTIONAL_PRICE');
      expect((await post({ promotionalPrice: '0.00' })).body.code).toBe('INVALID_PROMOTIONAL_PRICE');
      expect((await post({ salePrice: '12,90' })).status).toBe(400);
      expect((await post({ salePrice: '-1.00' })).status).toBe(400);
      expect((await post({ salePrice: 129.9 })).status).toBe(400);
      expect((await post({ variants: [variant('Preta', 'M', { costPrice: '1.999' })] })).status).toBe(400);
      expect((await post({ variants: [variant('Preta', 'M', { initialStock: -1 })] })).status).toBe(400);
      expect((await post({ variants: [variant('Preta', 'M', { initialStock: 1.5 })] })).status).toBe(400);
      expect((await post({ variants: [variant('Preta', 'M', { physicalStock: 10 })] })).status).toBe(400);
      expect((await post({ variants: [variant('Preta', 'M', { reservedStock: 1 })] })).status).toBe(400);
      expect((await post({ variants: [variant('Preta', 'M', { minimumStock: -1 })] })).status).toBe(400);

      const p = await createProduct(t, simpleProduct());
      const edit = await t.as('MANAGER').post(`/products/${p.id}/variants`, { variants: [variant('Preta', 'G', { initialStock: 5 })] });
      expect(edit.status).toBe(400); // balances are read-only after creation (stock module: task 07)
    });
  });

  it('P05 - falha parcial desfaz toda a transação (produto, variações e movimentações)', async () => {
    await scenario(async (t, tx) => {
      await createProduct(t, simpleProduct({ variants: [variant('Preta', 'M', { barcode: '7890000000001' })] }));
      const products = await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "Product"`);
      const variants = await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "ProductVariant"`);
      const movements = await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement"`);

      const name = uid('Falha');
      const res = await t.as('MANAGER').post('/products', simpleProduct({
        name,
        variants: [variant('Branca', 'P', { initialStock: 5 }), variant('Branca', 'M', { initialStock: 3, barcode: '7890000000001' })],
      }));
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('BARCODE_TAKEN');
      expect(await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "Product" WHERE name = ${name}`)).toBe(0);
      expect(await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "Product"`)).toBe(products);
      expect(await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "ProductVariant"`)).toBe(variants);
      expect(await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement"`)).toBe(movements);
    });
  });

  it('P06 - duplicação copia estrutura sem saldos, códigos de barras, movimentações; cópia inativa e oculta', async () => {
    await scenario(async (t, tx) => {
      const cat = await createCategory(t);
      const src = await createProduct(t, simpleProduct({
        categoryIds: [cat.id],
        visibleOnSite: true,
        promotionalPrice: '119.90',
        variants: [variant('Preta', 'M', { initialStock: 6, barcode: '123456', minimumStock: 4 }), variant('Branca', 'G', { initialStock: 1 })],
        images: [
          { url: 'https://cdn.example.com/produto/frente.webp', isMain: true },
          { url: 'https://cdn.example.com/produto/preta.jpg', color: 'preta' },
        ],
      }));
      const res = await t.as('OWNER').post(`/products/${src.id}/duplicate`);
      expect(res.status).toBe(201);
      const copy = res.body;
      expect(copy.id).not.toBe(src.id);
      expect(copy).toMatchObject({ name: `${src.name} (cópia)`, active: false, visibleOnSite: false, salePrice: '129.90', promotionalPrice: '119.90', availableStock: 0 });
      expect(copy.categories.map((c: { id: number }) => c.id)).toEqual([cat.id]);
      expect(copy.images.map((i: { url: string; color: string | null; isMain: boolean }) => [i.url, i.color, i.isMain])).toEqual([
        ['https://cdn.example.com/produto/frente.webp', null, true],
        ['https://cdn.example.com/produto/preta.jpg', 'Preta', false],
      ]);
      expect(copy.variants).toHaveLength(2);
      for (const [i, v] of copy.variants.entries()) {
        expect(v).toMatchObject({ color: src.variants[i].color, size: src.variants[i].size, barcode: null, physicalStock: 0, reservedStock: 0, minimumStock: src.variants[i].minimumStock, costPrice: '40.00' });
        expect(v.sku).not.toBe(src.variants[i].sku);
        expect(v.sku.startsWith(`P${copy.id}-`)).toBe(true);
      }
      expect(await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement" m JOIN "ProductVariant" v ON v.id = m."variantId" WHERE v."productId" = ${copy.id}`)).toBe(0);
      const original = await t.as('MANAGER').get(`/products/${src.id}`);
      expect(original.body.availableStock).toBe(7);
    });
  });

  it('P07 - inativação, visibilidade no site e filtros da listagem', async () => {
    await scenario(async (t) => {
      const tag = uid('Lista');
      const site = await createProduct(t, simpleProduct({ name: `${tag} site`, visibleOnSite: true, variants: [variant('Preta', 'M', { initialStock: 10, barcode: '0099887766' })] }));
      const store = await createProduct(t, simpleProduct({ name: `${tag} loja`, variants: [variant('Preta', 'M', { initialStock: 0 })] }));

      const list = (q: string, role: 'MANAGER' | 'SELLER' = 'MANAGER') => t.as(role).get(`/products?search=${encodeURIComponent(tag)}&${q}`);
      expect((await list('visibility=site')).body.items.map((i: { id: number }) => i.id)).toEqual([site.id]);
      expect((await list('visibility=store_only')).body.items.map((i: { id: number }) => i.id)).toEqual([store.id]);
      expect((await list('availability=out_of_stock')).body.items.map((i: { id: number }) => i.id)).toEqual([store.id]);
      expect((await list('availability=in_stock')).body.items.map((i: { id: number }) => i.id)).toEqual([site.id]);

      // Search by SKU and by barcode (leading zeros preserved).
      const bySku = await t.as('MANAGER').get(`/products?search=${encodeURIComponent(store.variants[0].sku)}`);
      expect(bySku.body.items.map((i: { id: number }) => i.id)).toEqual([store.id]);
      const byBarcode = await t.as('MANAGER').get('/products?search=0099887766');
      expect(byBarcode.body.items.map((i: { id: number }) => i.id)).toEqual([site.id]);

      const hidden = await t.as('MANAGER').patch(`/products/${site.id}/visibility`, { visibleOnSite: false });
      expect(hidden.body.visibleOnSite).toBe(false);
      const off = await t.as('MANAGER').patch(`/products/${store.id}/status`, { active: false });
      expect(off.body.active).toBe(false);

      expect((await list('status=inactive')).body.items.map((i: { id: number }) => i.id)).toEqual([store.id]);
      const sellerView = await list('status=all', 'SELLER');
      expect(sellerView.body.items.map((i: { id: number }) => i.id)).toEqual([site.id]);
      expect((await t.as('SELLER').get(`/products/${store.id}`)).status).toBe(404);

      const page = await t.as('MANAGER').get(`/products?search=${encodeURIComponent(tag)}&pageSize=1&page=2&sort=name&order=asc`);
      expect(page.body).toMatchObject({ page: 2, pageSize: 1, total: 2, totalPages: 2 });
      expect(page.body.items).toHaveLength(1);
      const beyond = await t.as('MANAGER').get(`/products?search=${encodeURIComponent(tag)}&pageSize=1&page=9`);
      expect(beyond.body).toMatchObject({ total: 2, items: [] });
    });
  });

  it('P08 - imagens: URL validada, cor existente, principal única, reordenação sem exclusão física', async () => {
    await scenario(async (t, tx) => {
      const base = simpleProduct({ variants: [variant('Preta', 'M')] });
      const bad = (images: unknown[]) => t.as('MANAGER').post('/products', { ...base, name: uid('Img'), images });
      expect((await bad([{ url: 'http://cdn.example.com/a.jpg' }])).body.code).toBe('INVALID_IMAGE_URL');
      expect((await bad([{ url: 'https://cdn.example.com/a.exe' }])).body.code).toBe('INVALID_IMAGE_URL');
      expect((await bad([{ url: 'https://cdn.example.com/a.jpg', color: 'Verde' }])).body.code).toBe('IMAGE_COLOR_UNKNOWN');
      expect((await bad([{ url: 'https://cdn.example.com/a.jpg', isMain: true }, { url: 'https://cdn.example.com/b.jpg', isMain: true }])).body.code).toBe('MULTIPLE_MAIN_IMAGES');

      const p = await createProduct(t, { ...base, images: [{ url: 'https://cdn.example.com/a.jpg' }, { url: 'https://cdn.example.com/b.png', color: 'PRETA' }] });
      expect(p.images.map((i: { isMain: boolean; color: string | null }) => [i.isMain, i.color])).toEqual([[true, null], [false, 'Preta']]);
      const [a, b] = p.images;
      const { type: _t, variants: _v, ...edit } = base;
      const reordered = await t.as('MANAGER').patch(`/products/${p.id}`, { ...edit, images: [
        { id: b.id, url: b.url, color: 'Preta', isMain: true },
        { url: 'https://cdn.example.com/c.avif' },
      ] });
      expect(reordered.status, JSON.stringify(reordered.body)).toBe(200);
      expect(reordered.body.images.map((i: { id: number; position: number; isMain: boolean }) => [i.id === b.id, i.position, i.isMain])).toEqual([[true, 0, true], [false, 1, false]]);
      // Image "a" was soft-removed, not deleted.
      expect(await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "ProductImage" WHERE id = ${a.id} AND "removedAt" IS NOT NULL AND "isMain" = false`)).toBe(1);
    });
  });

  it('P09 - edição atômica: produto, variações existentes e novas combinações; falha desfaz tudo', async () => {
    await scenario(async (t, tx) => {
      await createProduct(t, simpleProduct({ variants: [variant('Azul', 'M', { barcode: '5550001' })] }));
      const p = await createProduct(t, simpleProduct({ variants: [variant('Preta', 'M', { initialStock: 2 }), variant('Cinza', 'M')] }));
      const { type: _t, variants: _v, ...base } = simpleProduct({ name: p.name });
      const vid = p.variants[0].id;
      const cinza = p.variants[1].id; // no movements: its cost can still be edited

      const failed = await t.as('MANAGER').patch(`/products/${p.id}`, {
        ...base,
        salePrice: '150.00',
        variantChanges: [{ id: cinza, costPrice: '55.00' }, { id: vid, active: false }],
        newVariants: [variant('Branca', 'G', { barcode: '5550001' })],
      });
      expect(failed.status).toBe(409);
      expect(failed.body.code).toBe('BARCODE_TAKEN');
      const unchanged = await t.as('MANAGER').get(`/products/${p.id}`);
      expect(unchanged.body).toMatchObject({ salePrice: '129.90' });
      expect(unchanged.body.variants).toEqual([
        expect.objectContaining({ id: vid, costPrice: '40.00', active: true }),
        expect.objectContaining({ id: cinza, costPrice: '40.00' }),
      ]);

      // After a movement the cost is the stock module's moving average: the catalog cannot change it.
      const locked = await t.as('MANAGER').patch(`/products/${p.id}`, { ...base, variantChanges: [{ id: vid, costPrice: '55.00' }] });
      expect(locked.status).toBe(409);
      expect(locked.body.code).toBe('COST_LOCKED');

      const ok = await t.as('MANAGER').patch(`/products/${p.id}`, {
        ...base,
        salePrice: '150.00',
        variantChanges: [{ id: cinza, costPrice: '55.00' }, { id: vid, costPrice: '40.00', minimumStock: 1 }],
        newVariants: [variant('Branca', 'G')],
        images: [{ url: 'https://cdn.example.com/branca.webp', color: 'Branca' }],
      });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
      expect(ok.body.salePrice).toBe('150.00');
      expect(ok.body.variants.map((v: { color: string; costPrice: string; availableStock: number }) => [v.color, v.costPrice, v.availableStock])).toEqual([
        ['Preta', '40.00', 2],
        ['Cinza', '55.00', 0],
        ['Branca', '40.00', 0],
      ]);
      expect(ok.body.images[0].color).toBe('Branca');

      // Balances still cannot be sent; kits reject variant changes.
      expect((await t.as('MANAGER').patch(`/products/${p.id}`, { ...base, variantChanges: [{ id: vid, physicalStock: 9 }] })).status).toBe(400);
      expect(await count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement" m WHERE m."variantId" = ${vid}`)).toBe(1);
    });
  });

  it('V01 - mensagens de validação em português', async () => {
    await scenario(async (t) => {
      const english = /\b(must|should|property|expected|not exist|each value)\b/i;
      const msgs = (body: { message: unknown }) => (Array.isArray(body.message) ? body.message : [body.message]).map(String);
      const check = async (body: Record<string, unknown>, expected: RegExp, status = 400) => {
        const res = await t.as('MANAGER').post('/products', body);
        expect(res.status, JSON.stringify(res.body)).toBe(status);
        const all = msgs(res.body);
        for (const m of all) expect(m).not.toMatch(english);
        expect(all.join(' | ')).toMatch(expected);
        return res.body;
      };
      const base = simpleProduct();

      await check({ ...base, name: undefined }, /Informe o nome do produto/);
      await check({ ...base, salePrice: 'abc' }, /Preço de venda|valor/i);
      await check({ ...base, salePrice: '50.00', promotionalPrice: '60.00' }, /promocional/i);
      await check({ ...base, variants: [variant('Preta', 'M', { initialStock: -1 })] }, /^Variação 1: O estoque inicial não pode ser negativo/);
      await check({ ...base, variants: [variant('Preta', 'M', { minimumStock: 'x' })] }, /Variação 1: Estoque mínimo: informe um número inteiro/);
      await check({ ...base, variants: [variant('Preta', 'M'), variant(' preta ', 'm')] }, /repetid|duplicad/i);
      await check({ ...base, variants: [variant('Preta', 'M', { physicalStock: 5 })] }, /Variação 1: o campo "physicalStock" não é permitido/);
      expect((await t.as('MANAGER').get('/products/abc')).body.message).toBe('Identificador inválido na URL.');

      const first = await createProduct(t, simpleProduct({ variants: [variant('Azul', 'P', { sku: uid('SKU').toUpperCase(), barcode: '7890001112223' })] }));
      const sku = first.variants[0].sku;
      const dupSku = await check(simpleProduct({ variants: [variant('Azul', 'P', { sku })] }), /SKU/, 409);
      expect(dupSku.code).toBe('SKU_TAKEN');
      const dupBarcode = await check(simpleProduct({ variants: [variant('Azul', 'P', { barcode: '7890001112223' })] }), /código de barras/i, 409);
      expect(dupBarcode.code).toBe('BARCODE_TAKEN');
    });
  });

  it('S01 - permissões: SELLER só consulta (sem custos, sem inativos); OWNER e MANAGER gerenciam', async () => {
    await scenario(async (t) => {
      const cat = await createCategory(t);
      const p = await createProduct(t, simpleProduct({ categoryIds: [cat.id], variants: [variant('Preta', 'M', { initialStock: 2 }), variant('Preta', 'G', { initialStock: 1 })] }));
      await t.as('MANAGER').patch(`/products/${p.id}/variants/${p.variants[1].id}/status`, { active: false });

      for (const [method, url, body] of [
        ['post', '/products', simpleProduct()],
        ['patch', `/products/${p.id}`, simpleProduct()],
        ['patch', `/products/${p.id}/status`, { active: false }],
        ['patch', `/products/${p.id}/visibility`, { visibleOnSite: true }],
        ['post', `/products/${p.id}/duplicate`, {}],
        ['post', `/products/${p.id}/variants`, { variants: [variant('Azul', 'M')] }],
        ['patch', `/products/${p.id}/variants/${p.variants[0].id}`, { costPrice: '1.00' }],
        ['post', '/categories', { name: uid('Cat') }],
        ['patch', `/categories/${cat.id}`, { name: uid('Cat') }],
        ['patch', `/categories/${cat.id}/status`, { active: false }],
      ] as const) {
        const res = method === 'post' ? await t.as('SELLER').post(url, body) : await t.as('SELLER').patch(url, body);
        expect(res.status, `${method} ${url}`).toBe(403);
      }

      const owner = await t.as('OWNER').patch(`/products/${p.id}/visibility`, { visibleOnSite: true });
      expect(owner.status).toBe(200);
      expect(owner.body.variants[0].costPrice).toBe('40.00');

      const detail = await t.as('SELLER').get(`/products/${p.id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.variants).toHaveLength(1); // inactive variant hidden
      expect(detail.body.variants[0]).toMatchObject({ availableStock: 2, sku: p.variants[0].sku });
      const list = await t.as('SELLER').get(`/products?search=${encodeURIComponent(p.variants[0].sku)}`);
      for (const res of [detail, list]) {
        expect(JSON.stringify(res.body)).not.toMatch(/cost|margin|physicalStock|reservedStock/i);
      }
    });
  });

  it('S03 - vendedor recebe disponível = físico − reservado (10 − 3 = 7) na listagem, pesquisa e detalhe', async () => {
    await scenario(async (t, tx) => {
      const p = await createProduct(t, simpleProduct({ variants: [variant('Verde', 'G', { initialStock: 10 })] }));
      const v = p.variants[0];
      // Reservations come from the future sales module; simulated directly here.
      await tx.execute(tx.raw.sql`UPDATE "ProductVariant" SET "reservedStock" = 3 WHERE id = ${v.id}`.affectedCount().build());

      const forbidden = ['costPrice', 'physicalStock', 'reservedStock', 'hasHistory', 'margin'];
      const detail = await t.as('SELLER').get(`/products/${p.id}`);
      expect(detail.status).toBe(200);
      expect(detail.body.availableStock).toBe(7);
      expect(detail.body.variants[0].availableStock).toBe(7);
      for (const key of forbidden) {
        expect(detail.body).not.toHaveProperty(key);
        expect(detail.body.variants[0]).not.toHaveProperty(key);
      }

      for (const url of [`/products?search=${encodeURIComponent(p.name)}`, `/products?search=${v.sku}`]) {
        const list = await t.as('SELLER').get(url);
        expect(list.status).toBe(200);
        const item = list.body.items.find((i: { id: number }) => i.id === p.id);
        expect(item).toMatchObject({ availableStock: 7, stockStatus: 'in_stock' });
        for (const key of forbidden) expect(item).not.toHaveProperty(key);
      }

      // The manager still sees the raw balances.
      const managed = await t.as('MANAGER').get(`/products/${p.id}`);
      expect(managed.body.variants[0]).toMatchObject({ physicalStock: 10, reservedStock: 3, availableStock: 7 });
    });
  });

  it('S04 - estoque inicial: tipo INITIAL, uma única entrada por variação, quantidade positiva', async () => {
    await scenario(async (t, tx) => {
      const p = await createProduct(t, simpleProduct({ variants: [variant('Rosa', 'P', { initialStock: 5 }), variant('Rosa', 'M')] }));
      const [withStock, zero] = p.variants;
      const movements = (id: number) => count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement" m WHERE m."variantId" = ${id}`);
      expect(await movements(withStock.id)).toBe(1);
      expect(await movements(zero.id)).toBe(0);

      const db = t.app.get(CatalogDb);
      const stock = t.app.get(StockService);
      const entry = { type: 'INITIAL' as const, reason: 'Teste', userId: t.users.MANAGER };
      await expect(db.run((x) => stock.registerEntry(x, { ...entry, variantId: withStock.id, quantity: 2 }))).rejects.toMatchObject({
        response: { code: 'INITIAL_STOCK_ALREADY_REGISTERED' },
      });
      await expect(db.run((x) => stock.registerEntry(x, { ...entry, variantId: zero.id, quantity: 0 }))).rejects.toMatchObject({
        response: { code: 'INVALID_STOCK_QUANTITY' },
      });
      // The failed duplicate was fully undone: balance and history unchanged.
      expect(await movements(withStock.id)).toBe(1);
      const after = await t.as('MANAGER').get(`/products/${p.id}`);
      expect(after.body.variants[0]).toMatchObject({ physicalStock: 5 });
    });
  });

  it('S02 - requisições sem autenticação são recusadas', async () => {
    await scenario(async (t) => {
      for (const res of [
        await t.as(null).get('/products'),
        await t.as(null).get('/products/1'),
        await t.as(null).get('/categories'),
        await t.as(null).post('/products', simpleProduct()),
        await t.as(null).post('/categories', { name: uid('Cat') }),
        await t.as(null).patch('/products/1/status', { active: false }),
      ]) {
        expect(res.status).toBe(401);
      }
    });
  });
});
