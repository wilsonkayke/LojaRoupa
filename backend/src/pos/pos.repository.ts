import { Injectable } from '@nestjs/common';
import type { Tx } from '../prisma/db-types.js';
import { intCsv, opt } from '../catalog/shared/catalog-db.js';

/**
 * Data access for the PDV. Catalog reads never lock and never write: the cart
 * does not touch stock (physical or reserved). No query here selects cost
 * prices, so no PDV payload can carry them, whatever the role.
 */
export interface PosProductRow {
  id: number;
  type: 'SIMPLE' | 'KIT';
  name: string;
  salePrice: string;
  promotionalPrice: string | null;
  active: boolean;
  imageUrl: string | null;
}

export interface PosVariantRow {
  id: number;
  productId: number;
  sku: string;
  barcode: string | null;
  color: string;
  size: string;
  active: boolean;
  available: number;
}

export interface PosComponentRow {
  id: number;
  kitProductId: number;
  componentProductId: number;
  quantity: number;
  name: string;
  active: boolean;
}

export interface PosProductDetailDoc {
  id: number;
  type: 'SIMPLE' | 'KIT';
  name: string;
  salePrice: string;
  promotionalPrice: string | null;
  active: boolean;
  images: { url: string; altText: string | null; color: string | null; isMain: boolean }[];
  variants: { id: number; sku: string; barcode: string | null; color: string; size: string; available: number }[];
  components: {
    kitComponentId: number;
    productId: number;
    name: string;
    quantity: number;
    active: boolean;
    variants: { id: number; sku: string; color: string; size: string; available: number }[];
  }[];
}

export interface LookupRow {
  variantId: number;
  productId: number;
  type: string;
  name: string;
  sku: string;
  barcode: string | null;
  color: string;
  size: string;
  variantActive: boolean;
  productActive: boolean;
  available: number;
}

export type HeldSaleStatus = 'HELD' | 'RESUMING' | 'RESUMED' | 'DISCARDED';

export interface HeldSaleRow {
  id: number;
  status: HeldSaleStatus;
  claimedById: number | null;
  claimedByName: string | null;
  claimedAt: string | null;
  resumeKey: string | null;
  resolvedById: number | null;
  sellerId: number;
  sellerName: string;
  sellerActive: boolean;
  createdById: number;
  createdByName: string;
  customerName: string | null;
  customerPhone: string | null;
  discountType: 'PERCENT' | 'AMOUNT' | null;
  discountValue: string | null;
  discountReason: string | null;
  items: string;
  itemCount: number;
  pieceCount: number;
  subtotal: string;
  total: string;
  createdAt: string;
}

export interface HeldSaleInsert {
  sellerId: number;
  createdById: number;
  customerName: string | null;
  customerPhone: string | null;
  discountType: 'PERCENT' | 'AMOUNT' | null;
  discountValue: string | null;
  discountReason: string | null;
  items: string;
  itemCount: number;
  pieceCount: number;
  subtotal: string;
  total: string;
}

const HELD_COLUMNS = {
  id: 'pg/int4@1',
  status: 'pg/text@1',
  claimedById: { codecId: 'pg/int4@1', nullable: true },
  claimedByName: { codecId: 'pg/text@1', nullable: true },
  claimedAt: { codecId: 'pg/text@1', nullable: true },
  resumeKey: { codecId: 'pg/text@1', nullable: true },
  resolvedById: { codecId: 'pg/int4@1', nullable: true },
  sellerId: 'pg/int4@1',
  sellerName: 'pg/text@1',
  sellerActive: 'pg/bool@1',
  createdById: 'pg/int4@1',
  createdByName: 'pg/text@1',
  customerName: { codecId: 'pg/text@1', nullable: true },
  customerPhone: { codecId: 'pg/text@1', nullable: true },
  discountType: { codecId: 'pg/text@1', nullable: true },
  discountValue: { codecId: 'pg/text@1', nullable: true },
  discountReason: { codecId: 'pg/text@1', nullable: true },
  items: 'pg/text@1',
  itemCount: 'pg/int4@1',
  pieceCount: 'pg/int4@1',
  subtotal: 'pg/text@1',
  total: 'pg/text@1',
  createdAt: 'pg/text@1',
} as const;

@Injectable()
export class PosRepository {
  async products(tx: Tx, ids: readonly number[]): Promise<PosProductRow[]> {
    if (!ids.length) return [];
    const rows = await tx.query(
      tx.raw.sql`SELECT p.id, p.type, p.name, p."salePrice"::text AS "salePrice", p."promotionalPrice"::text AS "promotionalPrice", p.active,
            (SELECT i.url FROM "ProductImage" i WHERE i."productId" = p.id AND i."removedAt" IS NULL ORDER BY i."isMain" DESC, i.position LIMIT 1) AS "imageUrl"
          FROM "Product" p WHERE p.id = ANY(string_to_array(${intCsv(ids)}, ',')::int[])`
        .returnsRow({
          id: 'pg/int4@1',
          type: 'pg/text@1',
          name: 'pg/text@1',
          salePrice: 'pg/text@1',
          promotionalPrice: { codecId: 'pg/text@1', nullable: true },
          active: 'pg/bool@1',
          imageUrl: { codecId: 'pg/text@1', nullable: true },
        })
        .build(),
    );
    return rows.map((r) => ({ ...r, type: r.type as PosProductRow['type'] }));
  }

  /** Current (not removed) components of the given kits. */
  async components(tx: Tx, kitIds: readonly number[]): Promise<PosComponentRow[]> {
    if (!kitIds.length) return [];
    return tx.query(
      tx.raw.sql`SELECT k.id, k."kitProductId", k."componentProductId", k.quantity, cp.name, cp.active
          FROM "KitComponent" k JOIN "Product" cp ON cp.id = k."componentProductId"
          WHERE k."kitProductId" = ANY(string_to_array(${intCsv(kitIds)}, ',')::int[]) AND k."removedAt" IS NULL ORDER BY k.id`
        .returnsRow({ id: 'pg/int4@1', kitProductId: 'pg/int4@1', componentProductId: 'pg/int4@1', quantity: 'pg/int4@1', name: 'pg/text@1', active: 'pg/bool@1' })
        .build(),
    ).toArray();
  }

  /** Variants with their commercial availability (physical − reserved). Read only: no lock. */
  async variants(tx: Tx, ids: readonly number[]): Promise<PosVariantRow[]> {
    if (!ids.length) return [];
    return tx.query(
      tx.raw.sql`SELECT v.id, v."productId", v.sku, v.barcode, v.color, v.size, v.active, (v."physicalStock" - v."reservedStock")::int AS available
          FROM "ProductVariant" v WHERE v.id = ANY(string_to_array(${intCsv(ids)}, ',')::int[])`
        .returnsRow({
          id: 'pg/int4@1',
          productId: 'pg/int4@1',
          sku: 'pg/text@1',
          barcode: { codecId: 'pg/text@1', nullable: true },
          color: 'pg/text@1',
          size: 'pg/text@1',
          active: 'pg/bool@1',
          available: 'pg/int4@1',
        })
        .build(),
    ).toArray();
  }

  /** Product for the color/size picker: active variants only, kit components with their active variants. */
  async detail(tx: Tx, id: number): Promise<PosProductDetailDoc | null> {
    const rows = await tx.query(
      tx.raw.sql`SELECT json_build_object(
            'id', p.id, 'type', p.type, 'name', p.name,
            'salePrice', p."salePrice"::text, 'promotionalPrice', p."promotionalPrice"::text, 'active', p.active,
            'images', coalesce((SELECT json_agg(json_build_object('url', i.url, 'altText', i."altText", 'color', i.color, 'isMain', i."isMain") ORDER BY i.position)
                FROM "ProductImage" i WHERE i."productId" = p.id AND i."removedAt" IS NULL), '[]'::json),
            'variants', coalesce((SELECT json_agg(json_build_object('id', v.id, 'sku', v.sku, 'barcode', v.barcode, 'color', v.color, 'size', v.size,
                  'available', v."physicalStock" - v."reservedStock") ORDER BY v.color, v.id)
                FROM "ProductVariant" v WHERE v."productId" = p.id AND v.active), '[]'::json),
            'components', coalesce((SELECT json_agg(json_build_object('kitComponentId', k.id, 'productId', cp.id, 'name', cp.name,
                  'quantity', k.quantity, 'active', cp.active,
                  'variants', coalesce((SELECT json_agg(json_build_object('id', cv.id, 'sku', cv.sku, 'color', cv.color, 'size', cv.size,
                        'available', cv."physicalStock" - cv."reservedStock") ORDER BY cv.color, cv.id)
                      FROM "ProductVariant" cv WHERE cv."productId" = cp.id AND cv.active), '[]'::json)) ORDER BY k.id)
                FROM "KitComponent" k JOIN "Product" cp ON cp.id = k."componentProductId"
                WHERE k."kitProductId" = p.id AND k."removedAt" IS NULL), '[]'::json)
          )::text AS doc
        FROM "Product" p WHERE p.id = ${id}`
        .returnsRow({ doc: 'pg/text@1' })
        .build(),
    );
    return rows[0] ? (JSON.parse(rows[0].doc) as PosProductDetailDoc) : null;
  }

  /** Exact SKU or barcode match (codes are stored upper case). */
  async lookup(tx: Tx, code: string): Promise<LookupRow[]> {
    return tx.query(
      tx.raw.sql`SELECT v.id AS "variantId", p.id AS "productId", p.type, p.name, v.sku, v.barcode, v.color, v.size,
            v.active AS "variantActive", p.active AS "productActive", (v."physicalStock" - v."reservedStock")::int AS available
          FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId"
          WHERE v.sku = ${code} OR v.barcode = ${code} ORDER BY v.id LIMIT 5`
        .returnsRow({
          variantId: 'pg/int4@1',
          productId: 'pg/int4@1',
          type: 'pg/text@1',
          name: 'pg/text@1',
          sku: 'pg/text@1',
          barcode: { codecId: 'pg/text@1', nullable: true },
          color: 'pg/text@1',
          size: 'pg/text@1',
          variantActive: 'pg/bool@1',
          productActive: 'pg/bool@1',
          available: 'pg/int4@1',
        })
        .build(),
    ).toArray();
  }

  /** Active operators that can be responsible for a sale: id and name only. */
  async sellers(tx: Tx): Promise<{ id: number; name: string }[]> {
    return tx.query(
      tx.raw.sql`SELECT id, name FROM "User" WHERE active AND role IN ('OWNER', 'MANAGER', 'SELLER') ORDER BY lower(name), id`
        .returnsRow({ id: 'pg/int4@1', name: 'pg/text@1' })
        .build(),
    ).toArray();
  }

  async seller(tx: Tx, id: number): Promise<{ id: number; name: string } | null> {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, name FROM "User" WHERE id = ${id} AND active AND role IN ('OWNER', 'MANAGER', 'SELLER')`
        .returnsRow({ id: 'pg/int4@1', name: 'pg/text@1' })
        .build(),
    );
    return rows[0] ?? null;
  }

  // ------------------------------------------------------------ held sales

  async countHeld(tx: Tx): Promise<number> {
    const rows = await tx.query(tx.raw.sql`SELECT count(*)::int AS n FROM "PosHeldSale" WHERE status IN ('HELD', 'RESUMING')`.returnsRow({ n: 'pg/int4@1' }).build());
    return rows[0]!.n;
  }

  async insertHeld(tx: Tx, h: HeldSaleInsert): Promise<number> {
    const rows = await tx.query(
      tx.raw.sql`INSERT INTO "PosHeldSale"("sellerId", "createdById", "customerName", "customerPhone", "discountType", "discountValue", "discountReason", items, "itemCount", "pieceCount", subtotal, total)
          VALUES (${h.sellerId}, ${h.createdById}, ${opt(h.customerName, 'pg/text@1')}::text, ${opt(h.customerPhone, 'pg/text@1')}::text,
            ${opt(h.discountType, 'pg/text@1')}::text, ${opt(h.discountValue, 'pg/numeric@1')}::numeric, ${opt(h.discountReason, 'pg/text@1')}::text, ${h.items}, ${h.itemCount}, ${h.pieceCount},
            ${h.subtotal}::numeric, ${h.total}::numeric)
          RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    return rows[0]!.id;
  }

  private select(tx: Tx, f: { openOnly: boolean; id: number | null }) {
    const q = tx.raw.sql`SELECT h.id, h.status, h."claimedById", cl.name AS "claimedByName",
            CASE WHEN h."claimedAt" IS NULL THEN NULL ELSE to_char(h."claimedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END AS "claimedAt",
            h."resumeKey", h."resolvedById",
            h."sellerId", s.name AS "sellerName", s.active AS "sellerActive", h."createdById", c.name AS "createdByName",
            h."customerName", h."customerPhone", h."discountType", h."discountValue"::text AS "discountValue", h."discountReason", h.items, h."itemCount", h."pieceCount",
            h.subtotal::text AS subtotal, h.total::text AS total, to_char(h."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt"
          FROM "PosHeldSale" h JOIN "User" s ON s.id = h."sellerId" JOIN "User" c ON c.id = h."createdById" LEFT JOIN "User" cl ON cl.id = h."claimedById"
          WHERE (NOT ${f.openOnly} OR h.status IN ('HELD', 'RESUMING')) AND (${opt(f.id, 'pg/int4@1')}::int IS NULL OR h.id = ${opt(f.id, 'pg/int4@1')}::int)
          ORDER BY h."createdAt" DESC, h.id DESC LIMIT 100`;
    return tx.query(q.returnsRow(HELD_COLUMNS).build()).toArray() as Promise<HeldSaleRow[]>;
  }

  /** Open held sales: waiting (HELD) and recoveries in progress (RESUMING). */
  listOpen(tx: Tx): Promise<HeldSaleRow[]> {
    return this.select(tx, { openOnly: true, id: null });
  }

  async findHeld(tx: Tx, id: number): Promise<HeldSaleRow | null> {
    return (await this.select(tx, { openOnly: false, id }))[0] ?? null;
  }

  /**
   * Locks the row (FOR UPDATE) until the end of the caller's transaction, then
   * reads it: the held sale row is the unit of serialization for every
   * transition (resume, confirm, release, discard), so concurrent requests
   * on the same sale run one after the other and each sees the previous result.
   */
  async lockHeld(tx: Tx, id: number): Promise<HeldSaleRow | null> {
    const locked = await tx.query(tx.raw.sql`SELECT id FROM "PosHeldSale" WHERE id = ${id} FOR UPDATE`.returnsRow({ id: 'pg/int4@1' }).build());
    return locked.length ? this.findHeld(tx, id) : null;
  }

  private async changed(tx: Tx, q: ReturnType<Tx['raw']['sql']>): Promise<boolean> {
    return (await tx.query(q.returnsRow({ id: 'pg/int4@1' }).build())).length > 0;
  }

  /** HELD → RESUMING, bound to the operator and the client's key. */
  claim(tx: Tx, id: number, userId: number, key: string): Promise<boolean> {
    return this.changed(
      tx,
      tx.raw.sql`UPDATE "PosHeldSale" SET status = 'RESUMING', "claimedById" = ${userId}, "claimedAt" = now(), "resumeKey" = ${key}, "updatedAt" = now()
        WHERE id = ${id} AND status = 'HELD' RETURNING id`,
    );
  }

  /** Same operator takes an interrupted recovery back with a NEW key (the old key stops working). */
  rotateKey(tx: Tx, id: number, userId: number, key: string): Promise<boolean> {
    return this.changed(
      tx,
      tx.raw.sql`UPDATE "PosHeldSale" SET "resumeKey" = ${key}, "claimedAt" = now(), "updatedAt" = now()
        WHERE id = ${id} AND status = 'RESUMING' AND "claimedById" = ${userId} RETURNING id`,
    );
  }

  /** RESUMING → RESUMED: only the claiming operator, only with the current key. */
  confirm(tx: Tx, id: number, userId: number, key: string): Promise<boolean> {
    return this.changed(
      tx,
      tx.raw.sql`UPDATE "PosHeldSale" SET status = 'RESUMED', "resolvedById" = ${userId}, "resolvedAt" = now(), "updatedAt" = now()
        WHERE id = ${id} AND status = 'RESUMING' AND "claimedById" = ${userId} AND "resumeKey" = ${key} RETURNING id`,
    );
  }

  /** RESUMING → HELD (explicit): the claim and its key are cleared; who released it is recorded. */
  release(tx: Tx, id: number, userId: number): Promise<boolean> {
    return this.changed(
      tx,
      tx.raw.sql`UPDATE "PosHeldSale" SET status = 'HELD', "claimedById" = NULL, "claimedAt" = NULL, "resumeKey" = NULL,
          "lastReleasedById" = ${userId}, "lastReleasedAt" = now(), "updatedAt" = now()
        WHERE id = ${id} AND status = 'RESUMING' RETURNING id`,
    );
  }

  /** HELD → DISCARDED. A recovery in progress cannot be discarded. */
  discard(tx: Tx, id: number, userId: number): Promise<boolean> {
    return this.changed(
      tx,
      tx.raw.sql`UPDATE "PosHeldSale" SET status = 'DISCARDED', "resolvedById" = ${userId}, "resolvedAt" = now(), "updatedAt" = now()
        WHERE id = ${id} AND status = 'HELD' RETURNING id`,
    );
  }
}
