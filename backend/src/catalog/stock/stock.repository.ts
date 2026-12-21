import { Injectable } from '@nestjs/common';
import type { Tx } from '../../prisma/db-types.js';
import { opt } from '../shared/catalog-db.js';

type Raw = ReturnType<Tx['raw']['sql']>;
const bool = (q: Raw) => q.returns('pg/bool@1');
const escapeLike = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export interface StockListFilters {
  search?: string;
  productId?: number;
  categoryId?: number;
  color?: string;
  size?: string;
  availability?: 'available' | 'low' | 'out';
  status: 'active' | 'inactive' | 'all';
  page: number;
  pageSize: number;
}

export interface MovementFilters {
  productId?: number;
  variantId?: number;
  search?: string;
  color?: string;
  size?: string;
  type?: string;
  userId?: number;
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}

/** Full row; the controller layer strips cost/balance fields for SELLER. */
export interface StockVariantRow {
  variantId: number;
  productId: number;
  productName: string;
  productActive: boolean;
  variantActive: boolean;
  color: string;
  size: string;
  sku: string;
  barcode: string | null;
  imageUrl: string | null;
  physicalStock: number;
  reservedStock: number;
  availableStock: number;
  minimumStock: number;
  costPrice: string;
  salePrice: string;
  promotionalPrice: string | null;
  status: 'out' | 'low' | 'normal';
  stockVersion: number;
}

/**
 * Read side of the stock module (raw SQL, unqualified names). Only SIMPLE
 * products have stock: kits are never counted on their own.
 */
@Injectable()
export class StockRepository {
  async listVariants(tx: Tx, f: StockListFilters): Promise<{ total: number; items: StockVariantRow[] }> {
    const like = f.search ? escapeLike(f.search) : null;
    const code = f.search ? f.search.toUpperCase() : null;
    const color = f.color ? f.color.toLowerCase() : null;
    const size = f.size ? f.size.toUpperCase() : null;
    const avail = tx.raw.sql`(v."physicalStock" - v."reservedStock")`.returns('pg/int4@1');
    const where = bool(
      tx.raw.sql`p.type = 'SIMPLE'
        AND (${f.status} = 'all' OR (v.active AND p.active) = (${f.status} = 'active'))
        AND (${opt(f.productId, 'pg/int4@1')}::int IS NULL OR p.id = ${opt(f.productId, 'pg/int4@1')}::int)
        AND (${opt(f.categoryId, 'pg/int4@1')}::int IS NULL OR EXISTS (SELECT 1 FROM "ProductCategory" pc WHERE pc."productId" = p.id AND pc."categoryId" = ${opt(f.categoryId, 'pg/int4@1')}::int AND pc."removedAt" IS NULL))
        AND (${opt(color, 'pg/text@1')}::text IS NULL OR lower(v.color) = ${opt(color, 'pg/text@1')}::text)
        AND (${opt(size, 'pg/text@1')}::text IS NULL OR v.size = ${opt(size, 'pg/text@1')}::text)
        AND (${opt(like, 'pg/text@1')}::text IS NULL OR p.name ILIKE ${opt(like, 'pg/text@1')}::text OR v.sku ILIKE ${opt(like, 'pg/text@1')}::text OR v.barcode = ${opt(code, 'pg/text@1')}::text)
        AND (${opt(f.availability, 'pg/text@1')}::text IS NULL
          OR (${opt(f.availability, 'pg/text@1')}::text = 'out' AND ${avail} <= 0)
          OR (${opt(f.availability, 'pg/text@1')}::text = 'low' AND ${avail} > 0 AND ${avail} <= v."minimumStock")
          OR (${opt(f.availability, 'pg/text@1')}::text = 'available' AND ${avail} > 0))`,
    );
    const offset = (f.page - 1) * f.pageSize;
    const rows = await tx.query(
      tx.raw.sql`SELECT count(*) OVER ()::int AS total, json_build_object(
            'variantId', v.id, 'productId', p.id, 'productName', p.name, 'productActive', p.active, 'variantActive', v.active,
            'color', v.color, 'size', v.size, 'sku', v.sku, 'barcode', v.barcode,
            'imageUrl', (SELECT i.url FROM "ProductImage" i WHERE i."productId" = p.id AND i."removedAt" IS NULL
                ORDER BY (i.color = v.color) DESC NULLS LAST, i."isMain" DESC, i.position LIMIT 1),
            'physicalStock', v."physicalStock", 'reservedStock', v."reservedStock", 'availableStock', ${avail},
            'minimumStock', v."minimumStock", 'costPrice', v."costPrice"::text,
            'salePrice', p."salePrice"::text, 'promotionalPrice', p."promotionalPrice"::text,
            'status', CASE WHEN ${avail} <= 0 THEN 'out' WHEN ${avail} <= v."minimumStock" THEN 'low' ELSE 'normal' END,
            'stockVersion', (SELECT coalesce(max(m.id), 0) FROM "StockMovement" m WHERE m."variantId" = v.id)
          )::text AS doc
        FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId"
        WHERE ${where}
        ORDER BY lower(p.name), p.id, lower(v.color), v.id
        LIMIT ${f.pageSize} OFFSET ${offset}`
        .returnsRow({ total: 'pg/int4@1', doc: 'pg/text@1' })
        .build(),
    );
    let total = rows[0]?.total ?? 0;
    if (!rows.length && offset > 0) {
      const c = await tx.query(
        tx.raw.sql`SELECT count(*)::int AS total FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId" WHERE ${where}`.returnsRow({ total: 'pg/int4@1' }).build(),
      );
      total = c[0]?.total ?? 0;
    }
    return { total, items: rows.map((r) => JSON.parse(r.doc) as StockVariantRow) };
  }

  /**
   * Indicators. Physical valuation (pieces and value at cost) counts EVERY
   * variant, active or not: the goods exist. Commercial figures (available,
   * low/out, potential sale and profit) count only active variants of active
   * products, priced at the effective price (valid promotion, else sale price).
   */
  async summary(tx: Tx) {
    const rows = await tx.query(
      tx.raw.sql`SELECT json_build_object(
            'productsWithStock', count(DISTINCT s."productId") FILTER (WHERE s.commercial AND s.available > 0),
            'physicalPieces', coalesce(sum(s.physical), 0),
            'reservedPieces', coalesce(sum(s.reserved), 0),
            'availablePieces', coalesce(sum(s.available) FILTER (WHERE s.commercial), 0),
            'lowStockVariants', count(*) FILTER (WHERE s.commercial AND s.available > 0 AND s.available <= s.minimum),
            'outOfStockVariants', count(*) FILTER (WHERE s.commercial AND s.available <= 0),
            'inactiveVariants', count(*) FILTER (WHERE NOT s.commercial),
            'inactivePhysicalPieces', coalesce(sum(s.physical) FILTER (WHERE NOT s.commercial), 0),
            'physicalValueAtCost', coalesce(sum(s.physical * s.cost), 0)::numeric(14,2)::text,
            'potentialRevenue', coalesce(sum(s.available * s.price) FILTER (WHERE s.commercial), 0)::numeric(14,2)::text,
            'potentialGrossProfit', coalesce(sum(s.available * (s.price - s.cost)) FILTER (WHERE s.commercial), 0)::numeric(14,2)::text
          )::text AS doc
        FROM (SELECT p.id AS "productId", (v.active AND p.active) AS commercial,
                v."physicalStock" AS physical, v."reservedStock" AS reserved, v."physicalStock" - v."reservedStock" AS available,
                v."minimumStock" AS minimum, v."costPrice" AS cost, coalesce(p."promotionalPrice", p."salePrice") AS price
              FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId"
              WHERE p.type = 'SIMPLE') s`
        .returnsRow({ doc: 'pg/text@1' })
        .build(),
    );
    return JSON.parse(rows[0]!.doc) as {
      productsWithStock: number;
      physicalPieces: number;
      reservedPieces: number;
      availablePieces: number;
      lowStockVariants: number;
      outOfStockVariants: number;
      inactiveVariants: number;
      inactivePhysicalPieces: number;
      physicalValueAtCost: string;
      potentialRevenue: string;
      potentialGrossProfit: string;
    };
  }

  async movements(tx: Tx, f: MovementFilters) {
    const like = f.search ? escapeLike(f.search) : null;
    const code = f.search ? f.search.toUpperCase() : null;
    const color = f.color ? f.color.toLowerCase() : null;
    const size = f.size ? f.size.toUpperCase() : null;
    const where = bool(
      tx.raw.sql`(${opt(f.productId, 'pg/int4@1')}::int IS NULL OR p.id = ${opt(f.productId, 'pg/int4@1')}::int)
        AND (${opt(f.variantId, 'pg/int4@1')}::int IS NULL OR v.id = ${opt(f.variantId, 'pg/int4@1')}::int)
        AND (${opt(like, 'pg/text@1')}::text IS NULL OR p.name ILIKE ${opt(like, 'pg/text@1')}::text OR v.sku ILIKE ${opt(like, 'pg/text@1')}::text OR v.barcode = ${opt(code, 'pg/text@1')}::text)
        AND (${opt(color, 'pg/text@1')}::text IS NULL OR lower(v.color) = ${opt(color, 'pg/text@1')}::text)
        AND (${opt(size, 'pg/text@1')}::text IS NULL OR v.size = ${opt(size, 'pg/text@1')}::text)
        AND (${opt(f.type, 'pg/text@1')}::text IS NULL OR m.type = ${opt(f.type, 'pg/text@1')}::text)
        AND (${opt(f.userId, 'pg/int4@1')}::int IS NULL OR m."userId" = ${opt(f.userId, 'pg/int4@1')}::int)
        AND (${opt(f.from, 'pg/text@1')}::text IS NULL OR m."createdAt" >= ${opt(f.from, 'pg/text@1')}::timestamptz)
        AND (${opt(f.to, 'pg/text@1')}::text IS NULL OR m."createdAt" <= ${opt(f.to, 'pg/text@1')}::timestamptz)`,
    );
    const offset = (f.page - 1) * f.pageSize;
    const rows = await tx.query(
      tx.raw.sql`SELECT count(*) OVER ()::int AS total, ${this.movementDoc(tx)} AS doc
        FROM "StockMovement" m
        JOIN "ProductVariant" v ON v.id = m."variantId"
        JOIN "Product" p ON p.id = v."productId"
        LEFT JOIN "User" u ON u.id = m."userId"
        WHERE ${where}
        ORDER BY m."createdAt" DESC, m.id DESC
        LIMIT ${f.pageSize} OFFSET ${offset}`
        .returnsRow({ total: 'pg/int4@1', doc: 'pg/text@1' })
        .build(),
    );
    let total = rows[0]?.total ?? 0;
    if (!rows.length && offset > 0) {
      const c = await tx.query(
        tx.raw.sql`SELECT count(*)::int AS total FROM "StockMovement" m JOIN "ProductVariant" v ON v.id = m."variantId" JOIN "Product" p ON p.id = v."productId" WHERE ${where}`
          .returnsRow({ total: 'pg/int4@1' })
          .build(),
      );
      total = c[0]?.total ?? 0;
    }
    return { total, items: rows.map((r) => JSON.parse(r.doc) as Record<string, unknown>) };
  }

  /** Movements of one operation (result of a manual operation, also when replayed). */
  async operationMovements(tx: Tx, operationId: number) {
    const rows = await tx.query(
      tx.raw.sql`SELECT ${this.movementDoc(tx)} AS doc
        FROM "StockMovement" m
        JOIN "ProductVariant" v ON v.id = m."variantId"
        JOIN "Product" p ON p.id = v."productId"
        LEFT JOIN "User" u ON u.id = m."userId"
        WHERE m."operationId" = ${operationId}
        ORDER BY m.id`
        .returnsRow({ doc: 'pg/text@1' })
        .build(),
    );
    return rows.map((r) => JSON.parse(r.doc) as Record<string, unknown>);
  }

  /** Values for the filter selects. Users only for managers (history filter). */
  async options(tx: Tx, includeUsers: boolean) {
    const rows = await tx.query(
      tx.raw.sql`SELECT json_build_object(
            'colors', coalesce((SELECT json_agg(c ORDER BY lower(c)) FROM (SELECT DISTINCT v.color AS c FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId" WHERE p.type = 'SIMPLE') x), '[]'::json),
            'sizes', coalesce((SELECT json_agg(s ORDER BY s) FROM (SELECT DISTINCT v.size AS s FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId" WHERE p.type = 'SIMPLE') y), '[]'::json),
            'users', CASE WHEN ${includeUsers} THEN coalesce((SELECT json_agg(json_build_object('id', u.id, 'name', u.name) ORDER BY lower(u.name))
                FROM "User" u WHERE EXISTS (SELECT 1 FROM "StockMovement" m WHERE m."userId" = u.id)), '[]'::json) ELSE '[]'::json END
          )::text AS doc`
        .returnsRow({ doc: 'pg/text@1' })
        .build(),
    );
    return JSON.parse(rows[0]!.doc) as { colors: string[]; sizes: string[]; users: { id: number; name: string }[] };
  }

  async findOperation(tx: Tx, key: string) {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, kind, "requestHash" FROM "StockOperation" WHERE "idempotencyKey" = ${key}`
        .returnsRow({ id: 'pg/int4@1', kind: 'pg/text@1', requestHash: 'pg/text@1' })
        .build(),
    );
    return rows[0] ?? null;
  }

  /** null when another request already holds the key (waits for it to finish first). */
  async insertOperation(tx: Tx, op: { kind: string; key: string; hash: string; reason: string | null; note: string | null; userId: number }) {
    const rows = await tx.query(
      tx.raw.sql`INSERT INTO "StockOperation"(kind, "idempotencyKey", "requestHash", reason, note, "userId")
          VALUES (${op.kind}, ${op.key}, ${op.hash}, ${opt(op.reason, 'pg/text@1')}::text, ${opt(op.note, 'pg/text@1')}::text, ${op.userId})
          ON CONFLICT ("idempotencyKey") DO NOTHING
          RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    return rows[0]?.id ?? null;
  }

  async operation(tx: Tx, id: number) {
    const rows = await tx.query(
      tx.raw.sql`SELECT json_build_object('id', o.id, 'kind', o.kind, 'reason', o.reason, 'note', o.note, 'createdAt', o."createdAt",
            'user', json_build_object('id', u.id, 'name', u.name))::text AS doc
        FROM "StockOperation" o JOIN "User" u ON u.id = o."userId" WHERE o.id = ${id}`
        .returnsRow({ doc: 'pg/text@1' })
        .build(),
    );
    return JSON.parse(rows[0]!.doc) as { id: number; kind: string; reason: string | null; note: string | null; createdAt: string; user: { id: number; name: string } };
  }

  private movementDoc(tx: Tx) {
    return tx.raw.sql`json_build_object(
        'id', m.id, 'createdAt', m."createdAt", 'type', m.type, 'quantity', m.quantity,
        'physicalStockBefore', m."physicalStockBefore", 'physicalStockAfter', m."physicalStockAfter",
        'reservedStockBefore', m."reservedStockBefore", 'reservedStockAfter', m."reservedStockAfter",
        'unitCost', m."unitCost"::text, 'averageCostBefore', m."averageCostBefore"::text, 'averageCostAfter', m."averageCostAfter"::text,
        'outReason', m."outReason", 'reason', m.reason, 'note', m.note,
        'operationId', m."operationId", 'orderId', m."orderId",
        'user', CASE WHEN u.id IS NULL THEN NULL ELSE json_build_object('id', u.id, 'name', u.name) END,
        'variant', json_build_object('id', v.id, 'sku', v.sku, 'barcode', v.barcode, 'color', v.color, 'size', v.size),
        'product', json_build_object('id', p.id, 'name', p.name)
      )::text`.returns('pg/text@1');
  }
}
