/**
 * Which on-disk migrations the connected database already has, detected
 * read-only from the migrations' own schema postchecks (ops.json). The
 * application role cannot read Prisma's ledger (prisma_contract.*), and the
 * existence of one table is not enough: a later migration may only add
 * constraints (e.g. 20261221T0411_stock_reservation_integrity).
 *
 * Migrations apply in order, so the newest migration whose schema postchecks
 * all pass is the applied head; everything after it is pending. Data
 * postchecks are ignored (they describe rows, not schema).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Tx } from './helpers';

const DIR = resolve(process.cwd(), 'migrations/app');

interface Check {
  sql: string;
  params?: unknown[];
}
interface Op {
  id: string;
  operationClass: string;
  postcheck?: Check[];
}

export const MIGRATIONS: readonly string[] = readdirSync(DIR)
  .filter((d) => existsSync(resolve(DIR, d, 'ops.json')))
  .sort();
export const LATEST_MIGRATION = MIGRATIONS[MIGRATIONS.length - 1]!;

function ops(migration: string): Op[] {
  const raw = JSON.parse(readFileSync(resolve(DIR, migration, 'ops.json'), 'utf8')) as Op[] | { ops: Op[] };
  return Array.isArray(raw) ? raw : raw.ops;
}

/** Tables a migration creates (op ids `table.<Name>`). */
export function tablesCreatedBy(migration: string): string[] {
  return ops(migration)
    .filter((o) => o.id.startsWith('table.'))
    .map((o) => o.id.slice('table.'.length));
}

type Queryable = Pick<Tx, 'query' | 'raw'>;

async function check(q: Queryable, c: Check): Promise<boolean> {
  // Postchecks are `SELECT … AS "result"` with $1..$n used once each, in order.
  const strings = c.sql.split(/\$\d+/);
  const params = c.params ?? [];
  if (strings.length - 1 !== params.length) throw new Error(`migration-state: unexpected placeholders in ${c.sql}`);
  const sql = q.raw.sql(Object.assign([...strings], { raw: [...strings] }) as unknown as TemplateStringsArray, ...(params as never[]));
  const rows = await q.query(sql.returnsRow({ result: 'pg/bool@1' }).build());
  return rows[0]?.result === true;
}

async function schemaApplied(q: Queryable, migration: string): Promise<boolean> {
  for (const op of ops(migration)) {
    if (op.operationClass === 'data') continue;
    for (const c of op.postcheck ?? []) if (!(await check(q, c))) return false;
  }
  return true;
}

export interface MigrationState {
  /** Newest applied migration (null: none). */
  head: string | null;
  pending: string[];
  isApplied: (migration: string) => boolean;
  allApplied: boolean;
}

export async function migrationState(q: Queryable): Promise<MigrationState> {
  let headIdx = -1;
  for (let i = MIGRATIONS.length - 1; i >= 0; i--) {
    if (await schemaApplied(q, MIGRATIONS[i]!)) {
      headIdx = i;
      break;
    }
  }
  const pending = MIGRATIONS.slice(headIdx + 1);
  return {
    head: headIdx >= 0 ? MIGRATIONS[headIdx]! : null,
    pending,
    isApplied: (m) => {
      const i = MIGRATIONS.indexOf(m);
      if (i < 0) throw new Error(`migration-state: unknown migration ${m}`);
      return i <= headIdx;
    },
    allApplied: pending.length === 0,
  };
}
