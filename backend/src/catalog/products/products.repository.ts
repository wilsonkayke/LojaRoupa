import { ConflictException, Injectable } from '@nestjs/common';
import type { Tx } from '../../prisma/db-types.js';
import { affected, exec, intCsv, opt } from '../shared/catalog-db.js';
import { rethrowCatalogDbError } from '../shared/db-errors.js';
import { generatedSkuBase } from '../shared/normalize.js';
import type { ProductSort } from './products.dto.js';
import type { ProductDoc, ProductListRow } from './products.types.js';

export interface ProductRow {
  id: number;
  type: 'SIMPLE' | 'KIT';
  name: string;
  salePrice: string;
  promotionalPrice: string | null;
  active: boolean;
  visibleOnSite: boolean;
}

export interface ProductWrite {
  name: string;
  description: string | null;
  style: string | null;
  sleeveType: string | null;
  fabric: string | null;
  salePrice: string;
  promotionalPrice: string | null;
  active: boolean;
  visibleOnSite: boolean;
}

export interface VariantWrite {
  color: string;
  size: string;
  /** Normalized manual SKU, or null to generate one. */
  sku: string | null;
  barcode: string | null;
  costPrice: string;
  minimumStock: number;
  active: boolean;
}

export interface ImageWrite {
  id?: number;
  url: string;
  altText: string | null;
  color: string | null;
  isMain: boolean;
}

export interface ListFilters {
  search: string | null;
  categoryId: number | null;
  status: 'active' | 'inactive' | 'all';
  availability: 'in_stock' | 'low_stock' | 'out_of_stock' | null;
  visibility: 'site' | 'store_only' | null;
  type: 'SIMPLE' | 'KIT' | null;
  sort: ProductSort;
  order: 'asc' | 'desc';
  page: number;
  pageSize: number;
}

const SKU_ATTEMPTS = 25;
/** Temporary offset used to reorder images without hitting the (productId, position) unique index. */
const POSITION_SHIFT = 1_000_000;

type Raw = ReturnType<Tx['raw']['sql']>;
const bool = (q: Raw) => q.returns('pg/bool@1');

/** Data access for products. Plain SQL: unqualified table names, every statement in the caller's transaction. */
@Injectable()
export class ProductsRepository {
  /**
   * Serializes edits of one product. NO KEY UPDATE (not FOR UPDATE): the id never changes, and FOR UPDATE
   * would block the FOR KEY SHARE that order items take on the product — a sale holding the variants would
   * wait for the edit while the edit waits for those variants (deadlock).
   */
  async lock(tx: Tx, id: number): Promise<ProductRow | null> {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, type, name, "salePrice"::text AS "salePrice", "promotionalPrice"::text AS "promotionalPrice", active, "visibleOnSite"
          FROM "Product" WHERE id = ${id} FOR NO KEY UPDATE`
        .returnsRow({
          id: 'pg/int4@1',
          type: 'pg/text@1',
          name: 'pg/text@1',
          salePrice: 'pg/text@1',
          promotionalPrice: { codecId: 'pg/text@1', nullable: true },
          active: 'pg/bool@1',
          visibleOnSite: 'pg/bool@1',
        })
        .build(),
    );
    const r = rows[0];
    return r ? { ...r, type: r.type as ProductRow['type'] } : null;
  }

  async insert(tx: Tx, type: 'SIMPLE' | 'KIT', p: ProductWrite): Promise<number> {
    try {
      const rows = await tx.query(
        tx.raw.sql`INSERT INTO "Product"(type, name, description, style, "sleeveType", fabric, "salePrice", "promotionalPrice", active, "visibleOnSite")
            VALUES (${type}, ${p.name}, ${opt(p.description, 'pg/text@1')}, ${opt(p.style, 'pg/text@1')}, ${opt(p.sleeveType, 'pg/text@1')}, ${opt(p.fabric, 'pg/text@1')}, ${p.salePrice}::numeric, ${opt(p.promotionalPrice, 'pg/numeric@1')}::numeric, ${p.active}, ${p.visibleOnSite})
            RETURNING id`
          .returnsRow({ id: 'pg/int4@1' })
          .build(),
      );
      return rows[0]!.id;
    } catch (e) {
      rethrowCatalogDbError(e);
    }
  }

  async update(tx: Tx, id: number, p: ProductWrite): Promise<void> {
    try {
      await exec(
        tx,
        tx.raw.sql`UPDATE "Product" SET name = ${p.name}, description = ${opt(p.description, 'pg/text@1')}, style = ${opt(p.style, 'pg/text@1')}, "sleeveType" = ${opt(p.sleeveType, 'pg/text@1')},
            fabric = ${opt(p.fabric, 'pg/text@1')}, "salePrice" = ${p.salePrice}::numeric, "promotionalPrice" = ${opt(p.promotionalPrice, 'pg/numeric@1')}::numeric,
            active = ${p.active}, "visibleOnSite" = ${p.visibleOnSite}, "updatedAt" = now()
          WHERE id = ${id}`,
      );
    } catch (e) {
      rethrowCatalogDbError(e);
    }
  }

  async setFlags(tx: Tx, id: number, flags: { active?: boolean; visibleOnSite?: boolean }): Promise<boolean> {
    const active = flags.active ?? null;
    const visible = flags.visibleOnSite ?? null;
    const n = await affected(tx.execute(
      tx.raw.sql`UPDATE "Product" SET active = coalesce(${opt(active, 'pg/bool@1')}::bool, active), "visibleOnSite" = coalesce(${opt(visible, 'pg/bool@1')}::bool, "visibleOnSite"), "updatedAt" = now()
        WHERE id = ${id}`
        .affectedCount()
        .build(),
    ));
    return n > 0;
  }

  /** Categories by id: [{id, active}] for the ones that exist. */
  async categories(tx: Tx, ids: number[]): Promise<{ id: number; active: boolean }[]> {
    if (!ids.length) return [];
    return tx.query(
      tx.raw.sql`SELECT id, active FROM "Category" WHERE id = ANY(string_to_array(${intCsv(ids)}, ',')::int[])`
        .returnsRow({ id: 'pg/int4@1', active: 'pg/bool@1' })
        .build(),
    );
  }

  async linkedCategoryIds(tx: Tx, productId: number): Promise<number[]> {
    const rows = await tx.query(
      tx.raw.sql`SELECT "categoryId" AS id FROM "ProductCategory" WHERE "productId" = ${productId} AND "removedAt" IS NULL`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    return rows.map((r) => r.id);
  }

  /** Replaces the active category links (soft removal; re-linking revives the row). */
  async setCategories(tx: Tx, productId: number, ids: number[]): Promise<void> {
    const csv = intCsv(ids);
    await exec(
      tx,
      tx.raw.sql`UPDATE "ProductCategory" SET "removedAt" = now()
        WHERE "productId" = ${productId} AND "removedAt" IS NULL AND NOT ("categoryId" = ANY(string_to_array(${csv}, ',')::int[]))`,
    );
    if (!ids.length) return;
    await exec(
      tx,
      tx.raw.sql`INSERT INTO "ProductCategory"("productId", "categoryId")
        SELECT ${productId}, c FROM unnest(string_to_array(${csv}, ',')::int[]) AS c
        ON CONFLICT ("productId", "categoryId") DO UPDATE SET "removedAt" = NULL`,
    );
  }

  /**
   * Inserts one variant with balances at zero. SKU uniqueness is decided by the
   * database (ON CONFLICT), not by a prior lookup, so concurrent requests cannot
   * both take the same SKU: a generated SKU gets a numeric suffix, a manual one
   * is rejected.
   */
  async insertVariant(tx: Tx, productId: number, v: VariantWrite): Promise<{ id: number; sku: string }> {
    const base = v.sku ?? generatedSkuBase(productId, v.color, v.size);
    for (let attempt = 1; attempt <= SKU_ATTEMPTS; attempt++) {
      const sku = attempt === 1 ? base : `${base}-${attempt}`;
      let rows: { id: number }[];
      try {
        rows = await tx.query(
          tx.raw.sql`INSERT INTO "ProductVariant"("productId", sku, barcode, color, size, "costPrice", "minimumStock", active)
              VALUES (${productId}, ${sku}, ${opt(v.barcode, 'pg/text@1')}::text, ${v.color}, ${v.size}, ${v.costPrice}::numeric, ${v.minimumStock}, ${v.active})
              ON CONFLICT (sku) DO NOTHING
              RETURNING id`
            .returnsRow({ id: 'pg/int4@1' })
            .build(),
        );
      } catch (e) {
        rethrowCatalogDbError(e);
      }
      if (rows[0]) return { id: rows[0].id, sku };
      if (v.sku) break;
    }
    throw new ConflictException({ code: 'SKU_TAKEN', message: `SKU já cadastrado em outra variação: ${base}.` });
  }

  /**
   * Locks the given variants of the product in ONE statement, ascending id (the order of every stock
   * operation), then reads them in a SECOND one. READ COMMITTED: a statement that waited for the row lock
   * keeps, in its subqueries, the snapshot taken before the wait, so `hasHistory` read together with the
   * lock would miss the very movement it waited for. FOR UPDATE (not NO KEY): it also waits for uncommitted
   * order lines (FOR KEY SHARE on the variant), which count as history.
   */
  async lockVariants(tx: Tx, productId: number, variantIds: readonly number[]) {
    if (!variantIds.length) return new Map<number, { id: number; sku: string; costPrice: string; hasHistory: boolean }>();
    const ids = intCsv(variantIds);
    await tx.query(
      tx.raw.sql`SELECT id FROM "ProductVariant" WHERE id = ANY(string_to_array(${ids}, ',')::int[]) AND "productId" = ${productId} ORDER BY id FOR UPDATE`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    const rows = await tx.query(
      tx.raw.sql`SELECT v.id, v.sku, v."costPrice"::text AS "costPrice",
            (EXISTS (SELECT 1 FROM "StockMovement" m WHERE m."variantId" = v.id)
              OR EXISTS (SELECT 1 FROM "OrderItemVariant" o WHERE o."variantId" = v.id)) AS "hasHistory"
          FROM "ProductVariant" v WHERE v.id = ANY(string_to_array(${ids}, ',')::int[]) AND v."productId" = ${productId}`
        .returnsRow({ id: 'pg/int4@1', sku: 'pg/text@1', costPrice: 'pg/text@1', hasHistory: 'pg/bool@1' })
        .build(),
    );
    return new Map(rows.map((r) => [r.id, r]));
  }

  async updateVariant(
    tx: Tx,
    variantId: number,
    v: { sku?: string; barcode?: string | null; costPrice?: string; minimumStock?: number },
  ): Promise<void> {
    const setBarcode = v.barcode !== undefined;
    try {
      await exec(
        tx,
        tx.raw.sql`UPDATE "ProductVariant" SET
            sku = coalesce(${opt(v.sku, 'pg/text@1')}::text, sku),
            barcode = CASE WHEN ${setBarcode} THEN ${opt(v.barcode, 'pg/text@1')}::text ELSE barcode END,
            "costPrice" = coalesce(${opt(v.costPrice, 'pg/numeric@1')}::numeric, "costPrice"),
            "minimumStock" = coalesce(${opt(v.minimumStock, 'pg/int4@1')}::int, "minimumStock"),
            "updatedAt" = now()
          WHERE id = ${variantId}`,
      );
    } catch (e) {
      rethrowCatalogDbError(e);
    }
  }

  async setVariantActive(tx: Tx, productId: number, variantId: number, active: boolean): Promise<boolean> {
    const n = await affected(tx.execute(
      tx.raw.sql`UPDATE "ProductVariant" SET active = ${active}, "updatedAt" = now() WHERE id = ${variantId} AND "productId" = ${productId}`
        .affectedCount()
        .build(),
    ));
    return n > 0;
  }

  async variantColors(tx: Tx, productId: number): Promise<string[]> {
    const rows = await tx.query(
      tx.raw.sql`SELECT DISTINCT color FROM "ProductVariant" WHERE "productId" = ${productId}`.returnsRow({ color: 'pg/text@1' }).build(),
    );
    return rows.map((r) => r.color);
  }

  async activeImageIds(tx: Tx, productId: number): Promise<number[]> {
    const rows = await tx.query(
      tx.raw.sql`SELECT id FROM "ProductImage" WHERE "productId" = ${productId} AND "removedAt" IS NULL`.returnsRow({ id: 'pg/int4@1' }).build(),
    );
    return rows.map((r) => r.id);
  }

  /**
   * Replaces the image list (array order = position). Images left out are
   * soft-removed; kept ones are reordered in two phases so the partial unique
   * index on (productId, position) never sees a transient duplicate.
   */
  async setImages(tx: Tx, productId: number, images: ImageWrite[]): Promise<void> {
    const keep = intCsv(images.flatMap((i) => (i.id ? [i.id] : [])));
    await exec(
      tx,
      tx.raw.sql`UPDATE "ProductImage" SET "removedAt" = now(), "isMain" = false
        WHERE "productId" = ${productId} AND "removedAt" IS NULL AND NOT (id = ANY(string_to_array(${keep}, ',')::int[]))`,
    );
    await exec(
      tx,
      tx.raw.sql`UPDATE "ProductImage" SET position = position + ${POSITION_SHIFT}, "isMain" = false
        WHERE "productId" = ${productId} AND "removedAt" IS NULL`,
    );
    for (const [position, img] of images.entries()) {
      if (img.id) {
        await exec(
          tx,
          tx.raw.sql`UPDATE "ProductImage" SET url = ${img.url}, "altText" = ${opt(img.altText, 'pg/text@1')}::text, color = ${opt(img.color, 'pg/text@1')}::text, position = ${position}, "isMain" = ${img.isMain}
            WHERE id = ${img.id} AND "productId" = ${productId} AND "removedAt" IS NULL`,
        );
      } else {
        await exec(
          tx,
          tx.raw.sql`INSERT INTO "ProductImage"("productId", url, "altText", color, position, "isMain")
            VALUES (${productId}, ${img.url}, ${opt(img.altText, 'pg/text@1')}::text, ${opt(img.color, 'pg/text@1')}::text, ${position}, ${img.isMain})`,
        );
      }
    }
  }

  /** Candidate kit components: [{id, type, active}]. */
  async productsBasic(tx: Tx, ids: number[]): Promise<{ id: number; type: string; active: boolean }[]> {
    if (!ids.length) return [];
    return tx.query(
      tx.raw.sql`SELECT id, type, active FROM "Product" WHERE id = ANY(string_to_array(${intCsv(ids)}, ',')::int[])`
        .returnsRow({ id: 'pg/int4@1', type: 'pg/text@1', active: 'pg/bool@1' })
        .build(),
    );
  }

  async activeComponentIds(tx: Tx, kitId: number): Promise<number[]> {
    const rows = await tx.query(
      tx.raw.sql`SELECT "componentProductId" AS id FROM "KitComponent" WHERE "kitProductId" = ${kitId} AND "removedAt" IS NULL`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    return rows.map((r) => r.id);
  }

  /** Replaces the kit composition (soft removal; re-adding revives the row). No stock is touched. */
  async setKitComponents(tx: Tx, kitId: number, components: { componentProductId: number; quantity: number }[]): Promise<void> {
    const csv = intCsv(components.map((c) => c.componentProductId));
    await exec(
      tx,
      tx.raw.sql`UPDATE "KitComponent" SET "removedAt" = now()
        WHERE "kitProductId" = ${kitId} AND "removedAt" IS NULL AND NOT ("componentProductId" = ANY(string_to_array(${csv}, ',')::int[]))`,
    );
    for (const c of components) {
      await exec(
        tx,
        tx.raw.sql`INSERT INTO "KitComponent"("kitProductId", "componentProductId", quantity) VALUES (${kitId}, ${c.componentProductId}, ${c.quantity})
          ON CONFLICT ("kitProductId", "componentProductId") DO UPDATE SET quantity = EXCLUDED.quantity, "removedAt" = NULL`,
      );
    }
  }

  /** Full product document (money as text), or null. */
  async detail(tx: Tx, id: number): Promise<ProductDoc | null> {
    const rows = await tx.query(
      tx.raw.sql`SELECT json_build_object(
            'id', p.id, 'type', p.type, 'name', p.name, 'description', p.description,
            'style', p.style, 'sleeveType', p."sleeveType", 'fabric', p.fabric,
            'salePrice', p."salePrice"::text, 'promotionalPrice', p."promotionalPrice"::text,
            'active', p.active, 'visibleOnSite', p."visibleOnSite", 'createdAt', p."createdAt", 'updatedAt', p."updatedAt",
            'categories', coalesce((SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'active', c.active) ORDER BY lower(c.name))
                FROM "ProductCategory" pc JOIN "Category" c ON c.id = pc."categoryId"
                WHERE pc."productId" = p.id AND pc."removedAt" IS NULL), '[]'::json),
            'images', coalesce((SELECT json_agg(json_build_object('id', i.id, 'url', i.url, 'altText', i."altText", 'color', i.color,
                  'position', i.position, 'isMain', i."isMain") ORDER BY i.position)
                FROM "ProductImage" i WHERE i."productId" = p.id AND i."removedAt" IS NULL), '[]'::json),
            'variants', coalesce((SELECT json_agg(json_build_object('id', v.id, 'sku', v.sku, 'barcode', v.barcode, 'color', v.color, 'size', v.size,
                  'costPrice', v."costPrice"::text, 'physicalStock', v."physicalStock", 'reservedStock', v."reservedStock",
                  'minimumStock', v."minimumStock", 'active', v.active,
                  'hasHistory', EXISTS (SELECT 1 FROM "StockMovement" m WHERE m."variantId" = v.id)
                    OR EXISTS (SELECT 1 FROM "OrderItemVariant" o WHERE o."variantId" = v.id)) ORDER BY v.id)
                FROM "ProductVariant" v WHERE v."productId" = p.id), '[]'::json),
            'kitComponents', coalesce((SELECT json_agg(json_build_object('componentProductId', k."componentProductId", 'name', cp.name,
                  'quantity', k.quantity, 'active', cp.active, 'salePrice', cp."salePrice"::text,
                  'availableStock', coalesce((SELECT sum(cv."physicalStock" - cv."reservedStock") FROM "ProductVariant" cv
                    WHERE cv."productId" = cp.id AND cv.active), 0)) ORDER BY k.id)
                FROM "KitComponent" k JOIN "Product" cp ON cp.id = k."componentProductId"
                WHERE k."kitProductId" = p.id AND k."removedAt" IS NULL), '[]'::json)
          )::text AS doc
        FROM "Product" p WHERE p.id = ${id}`
        .returnsRow({ doc: 'pg/text@1' })
        .build(),
    );
    return rows[0] ? (JSON.parse(rows[0].doc) as ProductDoc) : null;
  }

  /**
   * Paginated listing with stock figures computed in SQL:
   * available = Σ(physical − reserved) of ACTIVE variants; a kit's availability
   * is the number of complete kits its active components allow.
   */
  async list(tx: Tx, f: ListFilters): Promise<{ total: number; items: ProductListRow[] }> {
    const like = f.search ? `%${f.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const code = f.search ? f.search.trim().toUpperCase() : null;
    const where = bool(
      tx.raw.sql`(${f.status} = 'all' OR p.active = (${f.status} = 'active'))
        AND (${opt(f.type, 'pg/text@1')}::text IS NULL OR p.type = ${opt(f.type, 'pg/text@1')}::text)
        AND (${opt(f.visibility, 'pg/text@1')}::text IS NULL OR (${opt(f.visibility, 'pg/text@1')}::text = 'site' AND p."visibleOnSite") OR (${opt(f.visibility, 'pg/text@1')}::text = 'store_only' AND NOT p."visibleOnSite"))
        AND (${opt(f.categoryId, 'pg/int4@1')}::int IS NULL OR EXISTS (SELECT 1 FROM "ProductCategory" pc WHERE pc."productId" = p.id AND pc."categoryId" = ${opt(f.categoryId, 'pg/int4@1')}::int AND pc."removedAt" IS NULL))
        AND (${opt(like, 'pg/text@1')}::text IS NULL OR p.name ILIKE ${opt(like, 'pg/text@1')}::text OR EXISTS (
              SELECT 1 FROM "ProductVariant" sv WHERE sv."productId" = p.id AND (sv.sku ILIKE ${opt(like, 'pg/text@1')}::text OR sv.barcode = ${opt(code, 'pg/text@1')}::text)))
        AND (${opt(f.availability, 'pg/text@1')}::text IS NULL
          OR (${opt(f.availability, 'pg/text@1')}::text = 'out_of_stock' AND s.available <= 0)
          OR (${opt(f.availability, 'pg/text@1')}::text = 'low_stock' AND s.available > 0 AND s.low)
          OR (${opt(f.availability, 'pg/text@1')}::text = 'in_stock' AND s.available > 0 AND NOT s.low))`,
    );
    const offset = (f.page - 1) * f.pageSize;
    const stats = this.stockStats(tx);
    const rows = await tx.query(
      tx.raw.sql`SELECT count(*) OVER ()::int AS total, json_build_object(
              'id', p.id, 'type', p.type, 'name', p.name,
              'salePrice', p."salePrice"::text, 'promotionalPrice', p."promotionalPrice"::text,
              'active', p.active, 'visibleOnSite', p."visibleOnSite",
              'availableStock', s.available, 'low', s.low, 'variantCount', s.variants,
              'mainImageUrl', (SELECT i.url FROM "ProductImage" i WHERE i."productId" = p.id AND i."removedAt" IS NULL ORDER BY i."isMain" DESC, i.position LIMIT 1),
              'categories', coalesce((SELECT json_agg(json_build_object('id', c.id, 'name', c.name) ORDER BY lower(c.name))
                  FROM "ProductCategory" pc JOIN "Category" c ON c.id = pc."categoryId"
                  WHERE pc."productId" = p.id AND pc."removedAt" IS NULL), '[]'::json),
              'createdAt', p."createdAt", 'updatedAt', p."updatedAt"
            )::text AS doc
          FROM "Product" p JOIN ${stats} s ON s.id = p.id
          WHERE ${where}
          ORDER BY ${this.orderBy(tx, f.sort, f.order)}
          LIMIT ${f.pageSize} OFFSET ${offset}`
        .returnsRow({ total: 'pg/int4@1', doc: 'pg/text@1' })
        .build(),
    );
    let total = rows[0]?.total ?? 0;
    if (!rows.length && offset > 0) {
      // Page past the end: still report the real total.
      const c = await tx.query(
        tx.raw.sql`SELECT count(*)::int AS total FROM "Product" p JOIN ${stats} s ON s.id = p.id WHERE ${where}`
          .returnsRow({ total: 'pg/int4@1' })
          .build(),
      );
      total = c[0]?.total ?? 0;
    }
    return { total, items: rows.map((r) => JSON.parse(r.doc) as ProductListRow) };
  }

  /**
   * Per-product stock figures, as a derived table (id, available, low, variants).
   * Inactive variants and inactive kit components count as unavailable.
   */
  private stockStats(tx: Tx) {
    const vs = tx.raw.sql`(SELECT v."productId",
          sum(CASE WHEN v.active THEN v."physicalStock" - v."reservedStock" ELSE 0 END)::int AS available,
          coalesce(bool_or(v.active AND v."physicalStock" - v."reservedStock" <= v."minimumStock"), false) AS low,
          count(*)::int AS variants
        FROM "ProductVariant" v GROUP BY v."productId")`.returns('pg/int4@1');
    return tx.raw.sql`(SELECT p0.id,
          CASE WHEN p0.type = 'KIT' THEN coalesce(ks.available, 0) ELSE coalesce(vs.available, 0) END AS available,
          CASE WHEN p0.type = 'KIT' THEN coalesce(ks.low, false) ELSE coalesce(vs.low, false) END AS low,
          coalesce(vs.variants, 0) AS variants
        FROM "Product" p0
        LEFT JOIN ${vs} vs ON vs."productId" = p0.id
        LEFT JOIN (SELECT k."kitProductId",
              min(CASE WHEN cp.active THEN coalesce(cvs.available, 0) / k.quantity ELSE 0 END)::int AS available,
              coalesce(bool_or(cvs.low), false) AS low
            FROM "KitComponent" k JOIN "Product" cp ON cp.id = k."componentProductId"
            LEFT JOIN ${vs} cvs ON cvs."productId" = k."componentProductId"
            WHERE k."removedAt" IS NULL GROUP BY k."kitProductId") ks ON ks."kitProductId" = p0.id)`.returns('pg/int4@1');
  }

  /** Whitelisted ORDER BY fragments (identifiers and direction cannot be bound as parameters). */
  private orderBy(tx: Tx, sort: ProductSort, order: 'asc' | 'desc') {
    const asc = order === 'asc';
    const q = (() => {
      switch (sort) {
        case 'name':
          return asc ? tx.raw.sql`lower(p.name) ASC, p.id ASC` : tx.raw.sql`lower(p.name) DESC, p.id DESC`;
        case 'salePrice':
          return asc ? tx.raw.sql`p."salePrice" ASC, p.id ASC` : tx.raw.sql`p."salePrice" DESC, p.id DESC`;
        case 'createdAt':
          return asc ? tx.raw.sql`p."createdAt" ASC, p.id ASC` : tx.raw.sql`p."createdAt" DESC, p.id DESC`;
        case 'updatedAt':
          return asc ? tx.raw.sql`p."updatedAt" ASC, p.id ASC` : tx.raw.sql`p."updatedAt" DESC, p.id DESC`;
        case 'stock':
          return asc ? tx.raw.sql`s.available ASC, p.id ASC` : tx.raw.sql`s.available DESC, p.id DESC`;
      }
    })();
    return q.returns('pg/int4@1');
  }
}
