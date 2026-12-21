/**
 * Catalog integration-test harness.
 *
 * Isolation: every test runs inside `withRollback` (a transaction that is
 * always rolled back). If the catalog migration (20261221T0100) is not yet
 * applied to the local database, the catalog tables are recreated as TEMPORARY
 * tables of that same transaction, built from the REAL migration operations
 * (init + incremental ops.json, identical DDL and constraint names). Temporary
 * tables live only in this session and are dropped with the rollback; the
 * permanent schema and data are never touched. Once the migration is applied,
 * the very same tests run against the real tables.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { migrationState, tablesCreatedBy } from './migration-state';
import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { AuthUsersRepository, PrismaAuthUsersRepository } from '../../src/auth/auth-users.repository';
import type { AuthUserRecord, Role } from '../../src/auth/auth.types';
import { SessionTokenService } from '../../src/auth/session-token.service';
import { CatalogDb } from '../../src/catalog/shared/catalog-db';
import { APP_CONFIG, loadAppConfig } from '../../src/config/app-config';
import { createUser, exec, insertId, type Tx } from './helpers';

export const FRONTEND = 'http://localhost:3000';

/** Tables recreated in shadow mode. Foreign keys are kept only between them. */
const SHADOW = ['Category', 'Product', 'ProductCategory', 'ProductImage', 'ProductVariant', 'KitComponent', 'StockMovement', 'StockOperation', 'OrderItemVariant', 'PosHeldSale'];

interface Op {
  id: string;
  target?: { details?: { objectType: string; name: string; table?: string } };
  execute: { sql: string; params?: unknown[] }[];
}

const readOps = (dir: string): Op[] => JSON.parse(readFileSync(new URL(`../../migrations/app/${dir}/ops.json`, import.meta.url), 'utf8')) as Op[];
const opTable = (op: Op) => {
  const d = op.target?.details;
  return d ? (d.objectType === 'table' ? d.name : d.table) : undefined;
};

function rawSql(tx: Tx, sql: string) {
  return tx.raw.sql(Object.assign([sql], { raw: [sql] }) as unknown as TemplateStringsArray);
}

/**
 * Replays the schema operations of `dirs` that target `tables`, as TEMPORARY
 * tables of the test transaction (dropped with the rollback). Foreign keys to
 * tables outside `tables` are left out: temp tables cannot reference permanent ones.
 */
async function replayAsTemp(tx: Tx, dirs: readonly string[], tables: readonly string[]) {
  for (const op of dirs.flatMap(readOps)) {
    const d = op.target?.details;
    const table = opTable(op);
    if (!d || !table || !tables.includes(table)) continue;
    for (const step of op.execute) {
      if (step.params?.length) throw new Error(`harness: unsupported parameterized op ${op.id}`);
      const ref = /REFERENCES "public"\."(\w+)"/.exec(step.sql)?.[1];
      if (ref && !tables.includes(ref)) continue;
      let sql = step.sql;
      if (d.objectType === 'table') sql = sql.replace(/^CREATE TABLE "public"\./, 'CREATE TEMP TABLE ') + ' ON COMMIT DROP';
      sql = sql.replaceAll('"public".', '');
      await exec(tx, rawSql(tx, sql));
    }
  }
}

export type SchemaMode = 'migrated' | 'shadow';

export async function prepareCatalogSchema(tx: Tx): Promise<SchemaMode> {
  // Real schema only when EVERY on-disk migration is applied (schema postchecks,
  // not the mere existence of a table); otherwise replay them all as temp tables.
  const state = await migrationState(tx);
  if (state.allApplied) return 'migrated';

  // Pending migrations that only CREATE new tables (e.g. 20261221T1858_pos_cash_sessions)
  // leave the existing schema untouched: the real catalog/stock/order tables are
  // used and only the new tables exist, as temp tables, inside the test transaction.
  // grant.* and trigger.* ops are not replayed there (temp tables carry neither
  // grants nor the guard triggers): tests of those guards require the migration applied.
  const created = state.pending.flatMap(tablesCreatedBy);
  const pendingOps = state.pending.flatMap(readOps);
  if (created.length && pendingOps.every((op) => op.id.startsWith('grant.') || op.id.startsWith('trigger.') || (opTable(op) !== undefined && created.includes(opTable(op)!)))) {
    // Idempotent: a test may build the app more than once in the same transaction.
    const [present] = await tx.query(
      tx.raw.sql`SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.oid = pg_my_temp_schema() AND c.relkind = 'r' AND c.relname = ANY(string_to_array(${created.join(',')}, ','))`
        .returnsRow({ n: 'pg/int4@1' })
        .build(),
    );
    if (present!.n === 0) await replayAsTemp(tx, state.pending, created);
    return 'migrated';
  }

  // Every on-disk migration, in order (init + catalog increments).
  const dirs = readdirSync(new URL('../../migrations/app/', import.meta.url)).sort();
  await replayAsTemp(tx, dirs, SHADOW);
  return 'shadow';
}

/** CatalogDb that nests each "transaction" as a SAVEPOINT of the test transaction. */
export class SavepointCatalogDb extends CatalogDb {
  private seq = 0;
  constructor(private readonly tx: Tx) {
    super();
  }
  async run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const name = `catalog_sp_${++this.seq}`;
    await exec(this.tx, rawSql(this.tx, `SAVEPOINT ${name}`));
    try {
      const result = await fn(this.tx);
      await exec(this.tx, rawSql(this.tx, `RELEASE SAVEPOINT ${name}`));
      return result;
    } catch (e) {
      await exec(this.tx, rawSql(this.tx, `ROLLBACK TO SAVEPOINT ${name}`));
      await exec(this.tx, rawSql(this.tx, `RELEASE SAVEPOINT ${name}`));
      throw e;
    }
  }
}

class InMemoryUsers extends AuthUsersRepository {
  readonly rows = new Map<number, AuthUserRecord>();
  async findByLogin(login: string) {
    return [...this.rows.values()].find((u) => u.login === login) ?? null;
  }
  async findById(id: number) {
    return this.rows.get(id) ?? null;
  }
  async revokeSessions() {}
}

export interface CatalogApp {
  app: NestExpressApplication;
  mode: SchemaMode;
  users: Record<Role, number>;
  /** Session cookie of each synthetic user (real-auth mode: re-issued by `login`). */
  cookies: Record<Role, string>;
  /** Requests with an explicit cookie (or none), e.g. a session obtained by a real login. */
  withCookie: (cookie: string | null) => ReturnType<CatalogApp['as']>;
  /** Authenticated request helpers: as(role).get(...) etc. Origin is always the allowed frontend. */
  as: (role: Role | null) => {
    get: (url: string) => request.Test;
    post: (url: string, body?: object) => request.Test;
    patch: (url: string, body?: object) => request.Test;
    delete: (url: string) => request.Test;
  };
  close: () => Promise<void>;
}

/**
 * Full Nest HTTP stack (guards, pipes, CSRF origin check) over the test
 * transaction. Users are real rows of the rolled-back transaction (needed by
 * StockMovement.userId); sessions are signed with the ephemeral test secret.
 */
/**
 * `realAuth`: sessions are checked against the real "User" rows of the test
 * transaction (PrismaAuthUsersRepository), with real roles, so session
 * revocation (User."updatedAt"), deactivation and profile changes are
 * observed exactly as in production. Default: in-memory users.
 */
export async function buildCatalogApp(tx: Tx, opts: { realAuth?: boolean } = {}): Promise<CatalogApp> {
  const mode = await prepareCatalogSchema(tx);
  const config = loadAppConfig({ ...process.env, CORS_ORIGINS: FRONTEND, AUTH_COOKIE_SECURE: 'false', NODE_ENV: 'test' });
  const tokens = new SessionTokenService(config);
  const authUsers = new InMemoryUsers();
  const users = {} as Record<Role, number>;
  const cookies = {} as Record<Role, string>;
  for (const role of ['OWNER', 'MANAGER', 'SELLER'] as const) {
    if (opts.realAuth) {
      const login = `${role.toLowerCase()}-${randomUUID()}`;
      const id = await insertId(
        tx,
        tx.raw.sql`INSERT INTO "User"(login, name, "passwordHash", role) VALUES (${login}, ${`Teste ${role}`}, ${'not-a-real-hash'}, ${role}) RETURNING id`,
      );
      users[role] = id;
      const stamp = (await new PrismaAuthUsersRepository(tx).findById(id))!.sessionStamp;
      cookies[role] = `${config.auth.cookieName}=${await tokens.sign({ userId: id, sessionStamp: stamp })}`;
      continue;
    }
    const id = await createUser(tx);
    users[role] = id;
    authUsers.rows.set(id, { id, login: `${role.toLowerCase()}-${randomUUID()}`, name: `Teste ${role}`, role, active: true, passwordHash: 'x', sessionStamp: 1 });
    cookies[role] = `${config.auth.cookieName}=${await tokens.sign({ userId: id, sessionStamp: 1 })}`;
  }

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(AuthUsersRepository)
    .useValue(opts.realAuth ? new PrismaAuthUsersRepository(tx) : authUsers)
    .overrideProvider(CatalogDb)
    .useValue(new SavepointCatalogDb(tx))
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  const server = app.getHttpServer();

  const withCookie = (cookie: string | null) => {
    const withAuth = (t: request.Test) => {
      t.set('Origin', FRONTEND);
      return cookie ? t.set('Cookie', cookie) : t;
    };
    return {
      get: (url: string) => withAuth(request(server).get(url)),
      post: (url: string, body?: object) => withAuth(request(server).post(url)).send(body ?? {}),
      patch: (url: string, body?: object) => withAuth(request(server).patch(url)).send(body ?? {}),
      delete: (url: string) => withAuth(request(server).delete(url)),
    };
  };
  const as = (role: Role | null) => withCookie(role ? cookies[role] : null);
  return { app, mode, users, cookies, withCookie, as, close: () => app.close() };
}

/** Counts rows by raw SQL inside the test transaction. */
export async function count(tx: Tx, sql: ReturnType<Tx['raw']['sql']>): Promise<number> {
  const rows = await tx.query(sql.returnsRow({ n: 'pg/int4@1' }).build());
  return rows[0]!.n;
}
