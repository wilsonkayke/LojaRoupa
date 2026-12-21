import { Injectable } from '@nestjs/common';
import { opt } from '../catalog/shared/catalog-db.js';
import type { Tx } from '../prisma/db-types.js';
import type { Role } from '../auth/auth.types.js';
import type { EmployeeRole } from './employees.dto.js';

/**
 * User rows as seen by staff management. passwordHash is never selected
 * (it is only written), so no response can carry it.
 *
 * `version` is User."updatedAt" in epoch milliseconds — the very value the
 * session token carries as its stamp (see AuthService). It serves twice:
 *  - optimistic concurrency: every write is conditional on the version the
 *    form was opened with, so a concurrent change is never overwritten;
 *  - session revocation: every write moves "updatedAt" strictly forward,
 *    so every session issued before the change stops being accepted.
 */
export interface EmployeeRow {
  id: number;
  name: string;
  login: string;
  role: Role;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  version: string;
}

const COLUMNS = {
  id: 'pg/int4@1',
  name: 'pg/text@1',
  login: 'pg/text@1',
  role: 'pg/text@1',
  active: 'pg/bool@1',
  createdAt: 'pg/text@1',
  updatedAt: 'pg/text@1',
  version: 'pg/text@1',
} as const;

const escapeLike = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export interface EmployeeFilters {
  search: string | null;
  role: EmployeeRole | null;
  active: boolean | null;
  page: number;
  pageSize: number;
}

export interface EmployeeStats {
  total: number;
  active: number;
  inactive: number;
  managers: number;
  sellers: number;
}

@Injectable()
export class EmployeesRepository {
  private select(tx: Tx, id: number) {
    return tx.raw.sql`SELECT id, name, login, role, active,
        to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
        to_char("updatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "updatedAt",
        (extract(epoch FROM "updatedAt") * 1000)::bigint::text AS version
      FROM "User" WHERE id = ${id}`;
  }

  async find(tx: Tx, id: number): Promise<EmployeeRow | null> {
    const rows = await tx.query(this.select(tx, id).returnsRow(COLUMNS).build());
    return (rows[0] as EmployeeRow | undefined) ?? null;
  }

  /** Locks the row until the end of the transaction, then reads it. */
  async lock(tx: Tx, id: number): Promise<EmployeeRow | null> {
    const locked = await tx.query(tx.raw.sql`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`.returnsRow({ id: 'pg/int4@1' }).build());
    return locked.length ? this.find(tx, id) : null;
  }

  async loginTaken(tx: Tx, login: string, exceptId: number | null): Promise<boolean> {
    const rows = await tx.query(
      tx.raw.sql`SELECT id FROM "User" WHERE login = ${login} AND (${opt(exceptId, 'pg/int4@1')}::int IS NULL OR id <> ${opt(exceptId, 'pg/int4@1')}::int) LIMIT 1`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    return rows.length > 0;
  }

  /** Employees only (MANAGER and SELLER): the owner is never listed nor counted here. */
  async list(tx: Tx, f: EmployeeFilters): Promise<{ items: EmployeeRow[]; total: number }> {
    const like = f.search ? escapeLike(f.search) : null;
    const rows = await tx.query(
      tx.raw.sql`SELECT id, name, login, role, active,
          to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
          to_char("updatedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "updatedAt",
          (extract(epoch FROM "updatedAt") * 1000)::bigint::text AS version,
          count(*) OVER ()::int AS total
        FROM "User"
        WHERE role IN ('MANAGER', 'SELLER')
          AND (${opt(f.role, 'pg/text@1')}::text IS NULL OR role = ${opt(f.role, 'pg/text@1')}::text)
          AND (${opt(f.active, 'pg/bool@1')}::bool IS NULL OR active = ${opt(f.active, 'pg/bool@1')}::bool)
          AND (${opt(like, 'pg/text@1')}::text IS NULL OR name ILIKE ${opt(like, 'pg/text@1')}::text OR login ILIKE ${opt(like, 'pg/text@1')}::text)
        ORDER BY active DESC, lower(name), id
        LIMIT ${f.pageSize} OFFSET ${(f.page - 1) * f.pageSize}`
        .returnsRow({ ...COLUMNS, total: 'pg/int4@1' })
        .build(),
    );
    const items = rows.map(({ total: _total, ...r }) => r as EmployeeRow);
    let total = rows[0]?.total ?? 0;
    if (!rows.length && f.page > 1) {
      // Page past the end: still report the real total.
      total = (await this.list(tx, { ...f, page: 1, pageSize: 1 })).total;
    }
    return { items, total };
  }

  async stats(tx: Tx): Promise<EmployeeStats> {
    const rows = await tx.query(
      tx.raw.sql`SELECT count(*)::int AS total,
          count(*) FILTER (WHERE active)::int AS active,
          count(*) FILTER (WHERE NOT active)::int AS inactive,
          count(*) FILTER (WHERE role = 'MANAGER')::int AS managers,
          count(*) FILTER (WHERE role = 'SELLER')::int AS sellers
        FROM "User" WHERE role IN ('MANAGER', 'SELLER')`
        .returnsRow({ total: 'pg/int4@1', active: 'pg/int4@1', inactive: 'pg/int4@1', managers: 'pg/int4@1', sellers: 'pg/int4@1' })
        .build(),
    );
    return rows[0]!;
  }

  async insert(tx: Tx, v: { name: string; login: string; role: EmployeeRole; passwordHash: string }): Promise<number> {
    const rows = await tx.query(
      tx.raw.sql`INSERT INTO "User"(name, login, role, "passwordHash", active) VALUES (${v.name}, ${v.login}, ${v.role}, ${v.passwordHash}, true) RETURNING id`
        .returnsRow({ id: 'pg/int4@1' })
        .build(),
    );
    return rows[0]!.id;
  }

  // Every write below: only employees (never OWNER), only at the expected
  // version, and moves "updatedAt" strictly forward (revokes sessions).

  async update(tx: Tx, id: number, version: string, v: { name: string; login: string; role: EmployeeRole }): Promise<boolean> {
    return this.changed(
      tx,
      tx.raw.sql`UPDATE "User" SET name = ${v.name}, login = ${v.login}, role = ${v.role},
          "updatedAt" = GREATEST(clock_timestamp(), "updatedAt" + interval '1 millisecond')
        WHERE id = ${id} AND role IN ('MANAGER', 'SELLER') AND (extract(epoch FROM "updatedAt") * 1000)::bigint::text = ${version}
        RETURNING id`,
    );
  }

  async setActive(tx: Tx, id: number, version: string, active: boolean): Promise<boolean> {
    return this.changed(
      tx,
      tx.raw.sql`UPDATE "User" SET active = ${active}, "updatedAt" = GREATEST(clock_timestamp(), "updatedAt" + interval '1 millisecond')
        WHERE id = ${id} AND role IN ('MANAGER', 'SELLER') AND (extract(epoch FROM "updatedAt") * 1000)::bigint::text = ${version}
        RETURNING id`,
    );
  }

  async setPassword(tx: Tx, id: number, passwordHash: string): Promise<boolean> {
    return this.changed(
      tx,
      tx.raw.sql`UPDATE "User" SET "passwordHash" = ${passwordHash}, "updatedAt" = GREATEST(clock_timestamp(), "updatedAt" + interval '1 millisecond')
        WHERE id = ${id} AND role IN ('MANAGER', 'SELLER')
        RETURNING id`,
    );
  }

  private async changed(tx: Tx, q: ReturnType<Tx['raw']['sql']>): Promise<boolean> {
    return (await tx.query(q.returnsRow({ id: 'pg/int4@1' }).build())).length > 0;
  }
}
