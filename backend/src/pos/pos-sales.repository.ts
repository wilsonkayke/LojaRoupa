import { BadRequestException, Injectable, InternalServerErrorException } from '@nestjs/common';
import { pgFailure } from '../catalog/shared/db-errors.js';
import { intCsv, opt } from '../catalog/shared/catalog-db.js';
import type { Tx } from '../prisma/db-types.js';
import type { PaymentMethod } from './pos-payments.js';

export interface SaleOrderInsert {
  idempotencyKey: string;
  requestHash: string;
  cashSessionId: number;
  sellerId: number;
  cashierId: number;
  customerName: string | null;
  customerPhone: string | null;
  subtotal: string;
  discountTotal: string;
  total: string;
  discountType: 'PERCENT' | 'AMOUNT' | null;
  discountValue: string | null;
  discountReason: string | null;
}

export interface SaleItemInsert {
  orderId: number;
  type: 'SIMPLE' | 'KIT';
  quantity: number;
  unitPrice: string;
  totalPrice: string;
  listPrice: string;
  promotionalPrice: string | null;
  productName: string;
  productId: number;
}

export interface SaleItemVariantInsert {
  orderItemId: number;
  quantity: number;
  sku: string;
  productName: string;
  color: string;
  size: string;
  unitCost: string;
  allocatedTotal: string;
  variantId: number;
  kitComponentId: number | null;
}

export interface SalePaymentInsert {
  orderId: number;
  idempotencyKey: string;
  method: PaymentMethod;
  amount: string;
  receivedAmount: string | null;
  changeAmount: string;
  installments: number;
  externalId: string | null;
  receivedById: number;
}

/** Sale as listed (no items). Never any cost. */
export interface SaleSummary {
  id: number;
  completedAt: string;
  businessDate: string;
  cashSessionId: number;
  seller: { id: number; name: string };
  operator: { id: number; name: string };
  customerName: string | null;
  customerPhone: string | null;
  itemCount: number;
  pieceCount: number;
  subtotal: string;
  discountTotal: string;
  total: string;
  methods: PaymentMethod[];
  status: string;
}

export interface SaleDoc extends SaleSummary {
  discount: {
    type: 'PERCENT' | 'AMOUNT';
    value: string;
    amount: string;
    reason: string | null;
    authorization: { id: number; authorizer: { id: number; name: string; role: string }; createdAt: string } | null;
  } | null;
  items: {
    id: number;
    type: 'SIMPLE' | 'KIT';
    productId: number;
    productName: string;
    quantity: number;
    unitPrice: string;
    listPrice: string | null;
    promotionalPrice: string | null;
    lineTotal: string;
    variants: { variantId: number; kitComponentId: number | null; productName: string; sku: string; color: string; size: string; quantity: number; allocatedTotal: string }[];
  }[];
  payments: {
    id: number;
    method: PaymentMethod;
    amount: string;
    receivedAmount: string | null;
    changeAmount: string;
    installments: number;
    reference: string | null;
    paidAt: string;
  }[];
}

export interface SaleFilters {
  from: string | null;
  to: string | null;
  sellerId: number | null;
  operatorId: number | null;
  method: PaymentMethod | 'NONE' | null;
  /** SELLER: only sales they operated or that are attributed to them. */
  scopeUserId: number | null;
  page: number;
  pageSize: number;
}

/**
 * Persistence of PDV sales. Writes run in the finalization transaction
 * (PosSalesService); reads build each sale as one JSON document. No query
 * here returns cost prices (OrderItemVariant.unitCost is written for future
 * reports and never read back by the PDV).
 */
@Injectable()
export class PosSalesRepository {
  async findByKey(tx: Tx, key: string): Promise<{ id: number; requestHash: string | null; channel: string } | null> {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, "requestHash", channel FROM "Order" WHERE "idempotencyKey" = ${key}`
        .returnsRow({ id: 'pg/int4@1', requestHash: { codecId: 'pg/text@1', nullable: true }, channel: 'pg/text@1' })
        .build(),
    );
    return rows[0] ?? null;
  }

  /**
   * Advisory lock of one finalization attempt (its idempotency key), held until
   * the transaction ends. Taken FIRST by every finalization: it marks the
   * attempt as "in progress" for the recovery lookup (tryLockAttempt) and
   * serializes resends of the same key. Only same-key work ever waits on it.
   */
  async lockAttempt(tx: Tx, key: string): Promise<void> {
    await tx.query(tx.raw.sql`SELECT 1::int AS ok FROM pg_advisory_xact_lock(hashtextextended(${`lojaroupa:pdv-sale:${key}`}, 0))`.returnsRow({ ok: 'pg/int4@1' }).build());
  }

  /** false while a finalization with this key is still running (never waits). */
  async tryLockAttempt(tx: Tx, key: string): Promise<boolean> {
    const [r] = await tx.query(
      tx.raw.sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${`lojaroupa:pdv-sale:${key}`}, 0)) AS ok`.returnsRow({ ok: 'pg/bool@1' }).build(),
    );
    return r!.ok;
  }

  /** The cash session row is the first lock of a finalization (same as every cash operation). */
  async lockSession(tx: Tx, id: number): Promise<{ id: number; status: 'OPEN' | 'CLOSED'; openingAmount: string } | null> {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, status, "openingAmount"::text AS "openingAmount" FROM "CashSession" WHERE id = ${id} FOR UPDATE`
        .returnsRow({ id: 'pg/int4@1', status: 'pg/text@1', openingAmount: 'pg/text@1' })
        .build(),
    );
    return (rows[0] as { id: number; status: 'OPEN' | 'CLOSED'; openingAmount: string } | undefined) ?? null;
  }

  /** Drawer totals of the (locked) session: the money-range check of a new cash receipt. */
  async sessionTotals(tx: Tx, sessionId: number): Promise<{ supplies: string; withdrawals: string; sales: string }> {
    const rows = await tx.query(
      tx.raw.sql`SELECT coalesce(sum(amount) FILTER (WHERE type = 'SUPPLY'), 0::numeric(12, 2))::text AS supplies,
          coalesce(sum(amount) FILTER (WHERE type = 'WITHDRAWAL'), 0::numeric(12, 2))::text AS withdrawals,
          coalesce(sum(amount) FILTER (WHERE type = 'SALE'), 0::numeric(12, 2))::text AS sales
        FROM "CashMovement" WHERE "sessionId" = ${sessionId}`
        .returnsRow({ supplies: 'pg/text@1', withdrawals: 'pg/text@1', sales: 'pg/text@1' })
        .build(),
    );
    return rows[0]!;
  }

  /** FOR SHARE: a concurrent deactivation (UPDATE "User") waits for the sale, or the sale sees it. */
  async lockUsers(tx: Tx, ids: readonly number[]): Promise<Map<number, { id: number; name: string; role: string; active: boolean }>> {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, name, role, active FROM "User" WHERE id = ANY(string_to_array(${intCsv([...new Set(ids)])}, ',')::int[]) ORDER BY id FOR SHARE`
        .returnsRow({ id: 'pg/int4@1', name: 'pg/text@1', role: 'pg/text@1', active: 'pg/bool@1' })
        .build(),
    );
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** Sale price of each kit component's product (weights of the kit price split). */
  async componentPrices(tx: Tx, kitComponentIds: readonly number[]): Promise<Map<number, string>> {
    if (!kitComponentIds.length) return new Map();
    const rows = await tx.query(
      tx.raw.sql`SELECT k.id, p."salePrice"::text AS price FROM "KitComponent" k JOIN "Product" p ON p.id = k."componentProductId"
          WHERE k.id = ANY(string_to_array(${intCsv(kitComponentIds)}, ',')::int[])`
        .returnsRow({ id: 'pg/int4@1', price: 'pg/text@1' })
        .build(),
    );
    return new Map(rows.map((r) => [r.id, r.price]));
  }

  /**
   * The sale is created IN CONSTRUCTION (status PENDING): only then the
   * database accepts its items, variants, payments and drawer receipt
   * (order_pdv_sale_guard and the child guards). `complete` seals it in the
   * same transaction; the deferred pdv_sale_integrity trigger refuses the
   * COMMIT of a sale that is not sealed or whose totals do not add up, so no
   * PDV sale is ever visible PENDING and none can receive rows afterwards.
   * null when the key is already taken (by any channel).
   */
  async insertOrder(tx: Tx, o: SaleOrderInsert): Promise<number | null> {
    const rows = await tx.query(
      tx.raw.sql`INSERT INTO "Order"("idempotencyKey", "requestHash", channel, status, "paymentStatus", "deliveryStatus", "deliveredAt",
            "customerName", "customerPhone", "sellerId", "cashierId", "acceptedById", "acceptedAt", "cashSessionId",
            subtotal, "discountTotal", total, "discountType", "discountValue", "discountReason", "completedAt")
          VALUES (${o.idempotencyKey}, ${o.requestHash}, 'PDV', 'PENDING', 'PAID', 'DELIVERED', now(),
            ${opt(o.customerName, 'pg/text@1')}::text, ${opt(o.customerPhone, 'pg/text@1')}::text, ${o.sellerId}, ${o.cashierId}, ${o.cashierId}, now(), ${o.cashSessionId},
            ${o.subtotal}::numeric, ${o.discountTotal}::numeric, ${o.total}::numeric, ${opt(o.discountType, 'pg/text@1')}::text,
            ${opt(o.discountValue, 'pg/text@1')}::numeric, ${opt(o.discountReason, 'pg/text@1')}::text, now())
          ON CONFLICT ("idempotencyKey") DO NOTHING RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    return rows[0]?.id ?? null;
  }

  /** Seals the sale (PENDING → COMPLETED): from here on it accepts no new rows. */
  async complete(tx: Tx, orderId: number): Promise<void> {
    const rows = await tx.query(
      tx.raw.sql`UPDATE "Order" SET status = 'COMPLETED' WHERE id = ${orderId} AND status = 'PENDING' AND "cashSessionId" IS NOT NULL RETURNING id`.returnsRow({ id: 'pg/int4@1' }).build(),
    );
    if (!rows.length) throw new Error(`PDV sale ${orderId} could not be completed`);
  }

  /**
   * Evaluates the deferred financial integrity check of the sales written so
   * far in this transaction NOW (and defers it again): a violation surfaces
   * inside the finalization instead of at COMMIT. The COMMIT still checks.
   */
  async checkIntegrity(tx: Tx): Promise<void> {
    try {
      await tx.execute(tx.raw.sql`SET CONSTRAINTS "public"."pdv_sale_integrity" IMMEDIATE`.affectedCount().build());
    } catch (e) {
      // A finalization that does not add up is a defect, never a user error: nothing is committed.
      if (pgFailure(e)?.constraint === 'pdv_sale_integrity') {
        throw new InternalServerErrorException({ code: 'SALE_INTEGRITY_FAILED', message: 'A venda NÃO foi registrada: a conferência financeira do banco recusou os valores. Nada foi gravado; avise o suporte.' });
      }
      throw e;
    }
    await tx.execute(tx.raw.sql`SET CONSTRAINTS "public"."pdv_sale_integrity" DEFERRED`.affectedCount().build());
  }

  async insertItem(tx: Tx, i: SaleItemInsert): Promise<number> {
    const rows = await tx.query(
      tx.raw.sql`INSERT INTO "OrderItem"(type, quantity, "unitPrice", "totalPrice", "listPrice", "promotionalPrice", "productName", "orderId", "productId")
          VALUES (${i.type}, ${i.quantity}, ${i.unitPrice}::numeric, ${i.totalPrice}::numeric, ${i.listPrice}::numeric,
            ${opt(i.promotionalPrice, 'pg/text@1')}::numeric, ${i.productName}, ${i.orderId}, ${i.productId}) RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    return rows[0]!.id;
  }

  async insertItemVariant(tx: Tx, v: SaleItemVariantInsert): Promise<void> {
    await tx.query(
      tx.raw.sql`INSERT INTO "OrderItemVariant"(quantity, sku, "productName", color, size, "unitCost", "allocatedTotal", "orderItemId", "variantId", "kitComponentId")
          VALUES (${v.quantity}, ${v.sku}, ${v.productName}, ${v.color}, ${v.size}, ${v.unitCost}::numeric, ${v.allocatedTotal}::numeric,
            ${v.orderItemId}, ${v.variantId}, ${opt(v.kitComponentId, 'pg/int4@1')}::int) RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
  }

  async insertPayment(tx: Tx, p: SalePaymentInsert): Promise<number> {
    const query = tx.query(
      tx.raw.sql`INSERT INTO "Payment"("idempotencyKey", method, status, amount, "receivedAmount", "changeAmount", installments, "externalId", "paidAt", "orderId", "receivedById")
          VALUES (${p.idempotencyKey}, ${p.method}, 'CONFIRMED', ${p.amount}::numeric, ${opt(p.receivedAmount, 'pg/text@1')}::numeric, ${p.changeAmount}::numeric,
            ${p.installments}, ${opt(p.externalId, 'pg/text@1')}::text, now(), ${p.orderId}, ${p.receivedById}) RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    try {
      return (await query)[0]!.id;
    } catch (e) {
      // The database is stricter than this version (e.g. migration pix_end_to_end_id still pending).
      // The original error carries the whole row, reference included: it must not reach the log.
      if (pgFailure(e)?.constraint === 'payment_external_id_valid') {
        throw new BadRequestException({ code: 'INVALID_REFERENCE', message: 'A referência do pagamento não foi aceita e a venda NÃO foi registrada. Apague a referência e conclua a venda, sem cobrar de novo.' });
      }
      throw e;
    }
  }

  /** Net cash of a sale into the drawer (validated again by cash_movement_guard). */
  async insertCashReceipt(tx: Tx, m: { sessionId: number; amount: string; reason: string; userId: number; key: string; hash: string; orderId: number; paymentId: number }) {
    await tx.query(
      tx.raw.sql`INSERT INTO "CashMovement"("sessionId", type, amount, reason, "userId", "idempotencyKey", "requestHash", "orderId", "paymentId")
          VALUES (${m.sessionId}, 'SALE', ${m.amount}::numeric, ${m.reason}, ${m.userId}, ${m.key}, ${m.hash}, ${m.orderId}, ${m.paymentId}) RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
  }

  // --------------------------------------------------------------- reads

  async list(tx: Tx, f: SaleFilters): Promise<{ items: SaleSummary[]; total: number; sum: string }> {
    const rows = await tx.query(
      tx.raw.sql`SELECT json_build_object(
            'id', o.id, 'status', o.status,
            'completedAt', to_char(o."completedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'businessDate', (o."completedAt" AT TIME ZONE 'America/Bahia')::date::text,
            'cashSessionId', o."cashSessionId",
            'seller', json_build_object('id', su.id, 'name', su.name),
            'operator', json_build_object('id', cu.id, 'name', cu.name),
            'customerName', o."customerName", 'customerPhone', o."customerPhone",
            'itemCount', (SELECT count(*) FROM "OrderItem" i WHERE i."orderId" = o.id),
            'pieceCount', (SELECT coalesce(sum(iv.quantity), 0) FROM "OrderItem" i JOIN "OrderItemVariant" iv ON iv."orderItemId" = i.id WHERE i."orderId" = o.id),
            'subtotal', o.subtotal::text, 'discountTotal', o."discountTotal"::text, 'total', o.total::text,
            'methods', coalesce((SELECT json_agg(p.method ORDER BY array_position(ARRAY['CASH','PIX','DEBIT','CREDIT'], p.method::text)) FROM "Payment" p WHERE p."orderId" = o.id), '[]'::json)
          )::text AS doc, count(*) OVER ()::int AS total, (sum(o.total) OVER ())::text AS sum
        FROM "Order" o
        JOIN "User" su ON su.id = o."sellerId"
        JOIN "User" cu ON cu.id = o."cashierId"
        WHERE o."cashSessionId" IS NOT NULL
          AND (${opt(f.scopeUserId, 'pg/int4@1')}::int IS NULL OR o."sellerId" = ${opt(f.scopeUserId, 'pg/int4@1')}::int OR o."cashierId" = ${opt(f.scopeUserId, 'pg/int4@1')}::int)
          AND (${opt(f.from, 'pg/text@1')}::date IS NULL OR (o."completedAt" AT TIME ZONE 'America/Bahia')::date >= ${opt(f.from, 'pg/text@1')}::date)
          AND (${opt(f.to, 'pg/text@1')}::date IS NULL OR (o."completedAt" AT TIME ZONE 'America/Bahia')::date <= ${opt(f.to, 'pg/text@1')}::date)
          AND (${opt(f.sellerId, 'pg/int4@1')}::int IS NULL OR o."sellerId" = ${opt(f.sellerId, 'pg/int4@1')}::int)
          AND (${opt(f.operatorId, 'pg/int4@1')}::int IS NULL OR o."cashierId" = ${opt(f.operatorId, 'pg/int4@1')}::int)
          AND (${opt(f.method, 'pg/text@1')}::text IS NULL
            OR (${opt(f.method, 'pg/text@1')}::text = 'NONE' AND NOT EXISTS (SELECT 1 FROM "Payment" p WHERE p."orderId" = o.id))
            OR EXISTS (SELECT 1 FROM "Payment" p WHERE p."orderId" = o.id AND p.method = ${opt(f.method, 'pg/text@1')}::text))
        ORDER BY o."completedAt" DESC, o.id DESC
        LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`
        .returnsRow({ doc: 'pg/text@1', total: 'pg/int4@1', sum: 'pg/text@1' })
        .build(),
    );
    return { items: rows.map((r) => JSON.parse(r.doc) as SaleSummary), total: rows[0]?.total ?? 0, sum: rows[0]?.sum ?? '0.00' };
  }

  async sale(tx: Tx, id: number): Promise<SaleDoc | null> {
    const rows = await tx.query(
      tx.raw.sql`SELECT json_build_object(
            'id', o.id, 'status', o.status,
            'completedAt', to_char(o."completedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'businessDate', (o."completedAt" AT TIME ZONE 'America/Bahia')::date::text,
            'cashSessionId', o."cashSessionId",
            'seller', json_build_object('id', su.id, 'name', su.name),
            'operator', json_build_object('id', cu.id, 'name', cu.name),
            'customerName', o."customerName", 'customerPhone', o."customerPhone",
            'itemCount', (SELECT count(*) FROM "OrderItem" i WHERE i."orderId" = o.id),
            'pieceCount', (SELECT coalesce(sum(iv.quantity), 0) FROM "OrderItem" i JOIN "OrderItemVariant" iv ON iv."orderItemId" = i.id WHERE i."orderId" = o.id),
            'subtotal', o.subtotal::text, 'discountTotal', o."discountTotal"::text, 'total', o.total::text,
            'methods', coalesce((SELECT json_agg(p.method ORDER BY array_position(ARRAY['CASH','PIX','DEBIT','CREDIT'], p.method::text)) FROM "Payment" p WHERE p."orderId" = o.id), '[]'::json),
            'discount', CASE WHEN o."discountType" IS NULL THEN NULL ELSE json_build_object(
              'type', o."discountType", 'value', o."discountValue"::text, 'amount', o."discountTotal"::text, 'reason', o."discountReason",
              'authorization', (SELECT json_build_object('id', a.id, 'authorizer', json_build_object('id', au.id, 'name', au.name, 'role', a."authorizerRole"),
                  'createdAt', to_char(a."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                FROM "PosDiscountAuthorization" a JOIN "User" au ON au.id = a."authorizerId" WHERE a."orderId" = o.id)) END,
            'items', coalesce((SELECT json_agg(json_build_object(
                'id', i.id, 'type', i.type, 'productId', i."productId", 'productName', i."productName", 'quantity', i.quantity,
                'unitPrice', i."unitPrice"::text, 'listPrice', i."listPrice"::text, 'promotionalPrice', i."promotionalPrice"::text, 'lineTotal', i."totalPrice"::text,
                'variants', (SELECT json_agg(json_build_object('variantId', iv."variantId", 'kitComponentId', iv."kitComponentId", 'productName', iv."productName",
                    'sku', iv.sku, 'color', iv.color, 'size', iv.size, 'quantity', iv.quantity, 'allocatedTotal', iv."allocatedTotal"::text) ORDER BY iv.id)
                  FROM "OrderItemVariant" iv WHERE iv."orderItemId" = i.id)) ORDER BY i.id)
              FROM "OrderItem" i WHERE i."orderId" = o.id), '[]'::json),
            'payments', coalesce((SELECT json_agg(json_build_object('id', p.id, 'method', p.method, 'amount', p.amount::text, 'receivedAmount', p."receivedAmount"::text,
                'changeAmount', p."changeAmount"::text, 'installments', p.installments, 'reference', p."externalId",
                'paidAt', to_char(p."paidAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
                ORDER BY array_position(ARRAY['CASH','PIX','DEBIT','CREDIT'], p.method::text))
              FROM "Payment" p WHERE p."orderId" = o.id), '[]'::json)
          )::text AS doc
        FROM "Order" o
        JOIN "User" su ON su.id = o."sellerId"
        JOIN "User" cu ON cu.id = o."cashierId"
        WHERE o.id = ${id} AND o."cashSessionId" IS NOT NULL`
        .returnsRow({ doc: 'pg/text@1' })
        .build(),
    );
    return rows[0] ? (JSON.parse(rows[0].doc) as SaleDoc) : null;
  }
}
