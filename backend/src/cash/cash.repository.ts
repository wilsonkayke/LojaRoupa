import { Injectable } from '@nestjs/common';
import { opt } from '../catalog/shared/catalog-db.js';
import type { Tx } from '../prisma/db-types.js';

export interface SessionLock {
  id: number;
  status: 'OPEN' | 'CLOSED';
  openingAmount: string;
  closingKey: string | null;
  closingHash: string | null;
}

export interface CashTotals {
  supplies: string;
  withdrawals: string;
  /** Net cash of PDV sales (SALE movements). */
  sales: string;
}

export interface MovementView {
  id: number;
  sessionId: number;
  type: 'SUPPLY' | 'WITHDRAWAL';
  amount: string;
  reason: string;
  user: { id: number; name: string };
  createdAt: string;
}

/** Full session view (OWNER/MANAGER only — the service filters for SELLER). */
export interface SessionView {
  id: number;
  status: 'OPEN' | 'CLOSED';
  openingAmount: string;
  openingNote: string | null;
  openedBy: { id: number; name: string; active: boolean };
  openedAt: string;
  /** Business day of the opening (YYYY-MM-DD, America/Bahia). */
  businessDate: string;
  /** Open since a previous business day (no automatic close at midnight). */
  fromPreviousDay: boolean;
  closedBy: { id: number; name: string; active: boolean } | null;
  closedAt: string | null;
  suppliesTotal: string;
  withdrawalsTotal: string;
  /** Net cash received in PDV sales (enters the drawer). */
  cashSalesTotal: string;
  /** Electronic receipts: shown apart, never part of the drawer cash. */
  pixTotal: string;
  debitTotal: string;
  creditTotal: string;
  /** Total sold (sales totals) and number of sales of the session. */
  salesTotal: string;
  salesCount: number;
  expectedAmount: string;
  countedAmount: string | null;
  difference: string | null;
  closingNote: string | null;
  blindClose: boolean | null;
  movementCount: number;
}

export interface SessionFilters {
  status: 'OPEN' | 'CLOSED' | null;
  from: string | null;
  to: string | null;
  divergent: boolean | null;
  page: number;
  pageSize: number;
}

@Injectable()
export class CashRepository {
  // ------------------------------------------------------------- locking

  /**
   * Every cash operation on an existing session starts here: the session row
   * is THE lock (FOR UPDATE), always taken first and alone, so movements and
   * the closing of one session are serialized and the lock order is fixed.
   */
  async lockSession(tx: Tx, id: number): Promise<SessionLock | null> {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, status, "openingAmount"::text AS "openingAmount", "closingKey", "closingHash" FROM "CashSession" WHERE id = ${id} FOR UPDATE`
        .returnsRow({ id: 'pg/int4@1', status: 'pg/text@1', openingAmount: 'pg/text@1', closingKey: { codecId: 'pg/text@1', nullable: true }, closingHash: { codecId: 'pg/text@1', nullable: true } })
        .build(),
    );
    return (rows[0] as SessionLock | undefined) ?? null;
  }

  /**
   * Read with the session locked: movements cannot change under the caller.
   * The empty-sum default is 0::numeric(12, 2), not a bare 0: a bare literal has
   * scale 0 and would be returned as "0" instead of "0.00" (same in sessions()).
   */
  async totals(tx: Tx, sessionId: number): Promise<CashTotals> {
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

  // ------------------------------------------------------------- opening

  async findByOpenKey(tx: Tx, key: string): Promise<{ id: number; openHash: string } | null> {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, "openHash" FROM "CashSession" WHERE "openKey" = ${key}`.returnsRow({ id: 'pg/int4@1', openHash: 'pg/text@1' }).build(),
    );
    return rows[0] ?? null;
  }

  /**
   * null when a unique rule refused it: the same key (concurrent retry) or
   * another session already OPEN (cash_session_single_open). ON CONFLICT
   * waits for the concurrent transaction, so the caller then sees its result.
   */
  async insertSession(tx: Tx, v: { openingAmount: string; note: string | null; userId: number; key: string; hash: string }): Promise<number | null> {
    const rows = await tx.query(
      tx.raw.sql`INSERT INTO "CashSession"("openingAmount", "openingNote", "openedById", "openKey", "openHash")
          VALUES (${v.openingAmount}::numeric, ${opt(v.note, 'pg/text@1')}::text, ${v.userId}, ${v.key}, ${v.hash})
          ON CONFLICT DO NOTHING RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    return rows[0]?.id ?? null;
  }

  async openSessionId(tx: Tx): Promise<number | null> {
    const rows = await tx.query(tx.raw.sql`SELECT id FROM "CashSession" WHERE status = 'OPEN'`.returnsRow({ id: 'pg/int4@1' }).build());
    return rows[0]?.id ?? null;
  }

  // ----------------------------------------------------------- movements

  async findMovementByKey(tx: Tx, key: string): Promise<{ id: number; requestHash: string } | null> {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, "requestHash" FROM "CashMovement" WHERE "idempotencyKey" = ${key}`.returnsRow({ id: 'pg/int4@1', requestHash: 'pg/text@1' }).build(),
    );
    return rows[0] ?? null;
  }

  async insertMovement(tx: Tx, v: { sessionId: number; type: 'SUPPLY' | 'WITHDRAWAL'; amount: string; reason: string; userId: number; key: string; hash: string }): Promise<number> {
    const rows = await tx.query(
      tx.raw.sql`INSERT INTO "CashMovement"("sessionId", type, amount, reason, "userId", "idempotencyKey", "requestHash")
          VALUES (${v.sessionId}, ${v.type}, ${v.amount}::numeric, ${v.reason}, ${v.userId}, ${v.key}, ${v.hash}) RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    return rows[0]!.id;
  }

  /** Supplies and withdrawals (sale receipts are shown as totals, not listed here). */
  async movements(tx: Tx, sessionId: number, movementId: number | null = null): Promise<MovementView[]> {
    const rows = await tx.query(
      tx.raw.sql`SELECT coalesce(json_agg(json_build_object('id', m.id, 'sessionId', m."sessionId", 'type', m.type, 'amount', m.amount::text, 'reason', m.reason,
              'user', json_build_object('id', u.id, 'name', u.name), 'createdAt', to_char(m."createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
            ORDER BY m."createdAt", m.id), '[]')::text AS doc
          FROM "CashMovement" m JOIN "User" u ON u.id = m."userId"
          WHERE m."sessionId" = ${sessionId} AND m.type <> 'SALE' AND (${opt(movementId, 'pg/int4@1')}::int IS NULL OR m.id = ${opt(movementId, 'pg/int4@1')}::int)`
        .returnsRow({ doc: 'pg/text@1' })
        .build(),
    );
    return JSON.parse(rows[0]!.doc) as MovementView[];
  }

  async movementSession(tx: Tx, movementId: number): Promise<number> {
    const rows = await tx.query(tx.raw.sql`SELECT "sessionId" FROM "CashMovement" WHERE id = ${movementId}`.returnsRow({ sessionId: 'pg/int4@1' }).build());
    return rows[0]!.sessionId;
  }

  // ------------------------------------------------------------- closing

  async close(
    tx: Tx,
    id: number,
    v: {
      userId: number;
      key: string;
      hash: string;
      suppliesTotal: string;
      withdrawalsTotal: string;
      cashSalesTotal: string;
      expectedAmount: string;
      countedAmount: string;
      difference: string;
      note: string | null;
      blind: boolean;
    },
  ): Promise<boolean> {
    const rows = await tx.query(
      tx.raw.sql`UPDATE "CashSession" SET status = 'CLOSED', "closedById" = ${v.userId}, "closedAt" = now(), "closingKey" = ${v.key}, "closingHash" = ${v.hash},
            "suppliesTotal" = ${v.suppliesTotal}::numeric, "withdrawalsTotal" = ${v.withdrawalsTotal}::numeric, "cashSalesTotal" = ${v.cashSalesTotal}::numeric,
            "expectedAmount" = ${v.expectedAmount}::numeric,
            "countedAmount" = ${v.countedAmount}::numeric, difference = ${v.difference}::numeric, "closingNote" = ${opt(v.note, 'pg/text@1')}::text,
            "blindClose" = ${v.blind}, "updatedAt" = now()
          WHERE id = ${id} AND status = 'OPEN' RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    return rows.length > 0;
  }

  // --------------------------------------------------------------- reads

  /**
   * One JSON document per session. While OPEN, totals and the expected amount
   * are computed from the movements; once CLOSED, the values recorded at the
   * closing are returned (history is never recalculated). Business day and
   * "open since a previous day" use America/Bahia.
   */
  async sessions(tx: Tx, f: SessionFilters & { id?: number | null }): Promise<{ items: SessionView[]; total: number }> {
    const id = f.id ?? null;
    const rows = await tx.query(
      tx.raw.sql`SELECT json_build_object(
            'id', s.id, 'status', s.status, 'openingAmount', s."openingAmount"::text, 'openingNote', s."openingNote",
            'openedBy', json_build_object('id', ou.id, 'name', ou.name, 'active', ou.active),
            'openedAt', to_char(s."openedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'businessDate', (s."openedAt" AT TIME ZONE 'America/Bahia')::date::text,
            'fromPreviousDay', s.status = 'OPEN' AND (s."openedAt" AT TIME ZONE 'America/Bahia')::date < (now() AT TIME ZONE 'America/Bahia')::date,
            'closedBy', CASE WHEN cu.id IS NULL THEN NULL ELSE json_build_object('id', cu.id, 'name', cu.name, 'active', cu.active) END,
            'closedAt', CASE WHEN s."closedAt" IS NULL THEN NULL ELSE to_char(s."closedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
            'suppliesTotal', coalesce(s."suppliesTotal", t.supplies)::text,
            'withdrawalsTotal', coalesce(s."withdrawalsTotal", t.withdrawals)::text,
            'cashSalesTotal', coalesce(s."cashSalesTotal", t.sales)::text,
            'pixTotal', pay.pix::text, 'debitTotal', pay.debit::text, 'creditTotal', pay.credit::text,
            'salesTotal', pay.sold::text, 'salesCount', pay.n,
            'expectedAmount', coalesce(s."expectedAmount", s."openingAmount" + t.supplies + t.sales - t.withdrawals)::text,
            'countedAmount', s."countedAmount"::text, 'difference', s.difference::text,
            'closingNote', s."closingNote", 'blindClose', s."blindClose", 'movementCount', t.n
          )::text AS doc, count(*) OVER ()::int AS total
        FROM "CashSession" s
        JOIN "User" ou ON ou.id = s."openedById"
        LEFT JOIN "User" cu ON cu.id = s."closedById"
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(m.amount) FILTER (WHERE m.type = 'SUPPLY'), 0::numeric(12, 2)) AS supplies,
                 coalesce(sum(m.amount) FILTER (WHERE m.type = 'WITHDRAWAL'), 0::numeric(12, 2)) AS withdrawals,
                 coalesce(sum(m.amount) FILTER (WHERE m.type = 'SALE'), 0::numeric(12, 2)) AS sales,
                 (count(m.id) FILTER (WHERE m.type <> 'SALE'))::int AS n
          FROM "CashMovement" m WHERE m."sessionId" = s.id
        ) t
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(p.amount) FILTER (WHERE p.method = 'PIX'), 0::numeric(12, 2)) AS pix,
                 coalesce(sum(p.amount) FILTER (WHERE p.method = 'DEBIT'), 0::numeric(12, 2)) AS debit,
                 coalesce(sum(p.amount) FILTER (WHERE p.method = 'CREDIT'), 0::numeric(12, 2)) AS credit,
                 coalesce((SELECT sum(o.total) FROM "Order" o WHERE o."cashSessionId" = s.id), 0::numeric(12, 2)) AS sold,
                 (SELECT count(*) FROM "Order" o WHERE o."cashSessionId" = s.id)::int AS n
          FROM "Order" o JOIN "Payment" p ON p."orderId" = o.id AND p.status = 'CONFIRMED'
          WHERE o."cashSessionId" = s.id
        ) pay
        WHERE (${opt(id, 'pg/int4@1')}::int IS NULL OR s.id = ${opt(id, 'pg/int4@1')}::int)
          AND (${opt(f.status, 'pg/text@1')}::text IS NULL OR s.status = ${opt(f.status, 'pg/text@1')}::text)
          AND (${opt(f.from, 'pg/text@1')}::date IS NULL OR (s."openedAt" AT TIME ZONE 'America/Bahia')::date >= ${opt(f.from, 'pg/text@1')}::date)
          AND (${opt(f.to, 'pg/text@1')}::date IS NULL OR (s."openedAt" AT TIME ZONE 'America/Bahia')::date <= ${opt(f.to, 'pg/text@1')}::date)
          AND (${opt(f.divergent, 'pg/bool@1')}::bool IS NULL OR (s.status = 'CLOSED' AND (s.difference <> 0) = ${opt(f.divergent, 'pg/bool@1')}::bool))
        ORDER BY s."openedAt" DESC, s.id DESC
        LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`
        .returnsRow({ doc: 'pg/text@1', total: 'pg/int4@1' })
        .build(),
    );
    return { items: rows.map((r) => JSON.parse(r.doc) as SessionView), total: rows[0]?.total ?? 0 };
  }

  async session(tx: Tx, id: number): Promise<SessionView | null> {
    const { items } = await this.sessions(tx, { id, status: null, from: null, to: null, divergent: null, page: 1, pageSize: 1 });
    return items[0] ?? null;
  }
}
