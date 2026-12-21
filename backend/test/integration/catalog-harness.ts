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
import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { configureApp } from '../../src/app.setup';
import { AuthUsersRepository } from '../../src/auth/auth-users.repository';
import type { AuthUserRecord, Role } from '../../src/auth/auth.types';
import { SessionTokenService } from '../../src/auth/session-token.service';
import { CatalogDb } from '../../src/catalog/shared/catalog-db';
import { APP_CONFIG, loadAppConfig } from '../../src/config/app-config';
import { createUser, exec, type Tx } from './helpers';

export const FRONTEND = 'http://localhost:3000';

/** Tables recreated in shadow mode. Foreign keys are kept only between them. */
const SHADOW = ['Category', 'Product', 'ProductCategory', 'ProductImage', 'ProductVariant', 'KitComponent', 'StockMovement', 'OrderItemVariant'];

interface Op {
  id: string;
  target?: { details?: { objectType: string; name: string; table?: string } };
  execute: { sql: string; params?: unknown[] }[];
}

const readOps = (dir: string): Op[] => JSON.parse(readFileSync(new URL(`../../migrations/app/${dir}/ops.json`, import.meta.url), 'utf8')) as Op[];

function rawSql(tx: Tx, sql: string) {
  return tx.raw.sql(Object.assign([sql], { raw: [sql] }) as unknown as TemplateStringsArray);
}

export type SchemaMode = 'migrated' | 'shadow';

export async function prepareCatalogSchema(tx: Tx): Promise<SchemaMode> {
  const rows = await tx.query(
    // Marker of the LATEST catalog migration (20261221T0201): its unique index.
    tx.raw.sql`SELECT EXISTS (SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public' AND indexname LIKE 'stock_movement_single_initial%') AS migrated`
      .returnsRow({ migrated: 'pg/bool@1' })
      .build(),
  );
  if (rows[0]!.migrated) return 'migrated';

  // Every on-disk migration, in order (init + catalog increments).
  const dirs = readdirSync(new URL('../../migrations/app/', import.meta.url)).sort();
  const ops = dirs.flatMap(readOps);
  for (const op of ops) {
    const d = op.target?.details;
    if (!d) continue;
    const table = d.objectType === 'table' ? d.name : d.table;
    if (!table || !SHADOW.includes(table)) continue;
    for (const step of op.execute) {
      if (step.params?.length) throw new Error(`harness: unsupported parameterized op ${op.id}`);
      const ref = /REFERENCES "public"\."(\w+)"/.exec(step.sql)?.[1];
      if (ref && !SHADOW.includes(ref)) continue; // temp tables cannot reference permanent ones
      let sql = step.sql;
      if (d.objectType === 'table') sql = sql.replace(/^CREATE TABLE "public"\./, 'CREATE TEMP TABLE ') + ' ON COMMIT DROP';
      sql = sql.replaceAll('"public".', '');
      await exec(tx, rawSql(tx, sql));
    }
  }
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
  /** Authenticated request helpers: as(role).get(...) etc. Origin is always the allowed frontend. */
  as: (role: Role | null) => {
    get: (url: string) => request.Test;
    post: (url: string, body?: object) => request.Test;
    patch: (url: string, body?: object) => request.Test;
  };
  close: () => Promise<void>;
}

/**
 * Full Nest HTTP stack (guards, pipes, CSRF origin check) over the test
 * transaction. Users are real rows of the rolled-back transaction (needed by
 * StockMovement.userId); sessions are signed with the ephemeral test secret.
 */
export async function buildCatalogApp(tx: Tx): Promise<CatalogApp> {
  const mode = await prepareCatalogSchema(tx);
  const config = loadAppConfig({ ...process.env, CORS_ORIGINS: FRONTEND, AUTH_COOKIE_SECURE: 'false', NODE_ENV: 'test' });
  const tokens = new SessionTokenService(config);
  const authUsers = new InMemoryUsers();
  const users = {} as Record<Role, number>;
  const cookies = {} as Record<Role, string>;
  for (const role of ['OWNER', 'MANAGER', 'SELLER'] as const) {
    const id = await createUser(tx);
    users[role] = id;
    authUsers.rows.set(id, { id, login: `${role.toLowerCase()}-${randomUUID()}`, name: `Teste ${role}`, role, active: true, passwordHash: 'x', sessionStamp: 1 });
    cookies[role] = `${config.auth.cookieName}=${await tokens.sign({ userId: id, sessionStamp: 1 })}`;
  }

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(AuthUsersRepository)
    .useValue(authUsers)
    .overrideProvider(CatalogDb)
    .useValue(new SavepointCatalogDb(tx))
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  const server = app.getHttpServer();

  const as = (role: Role | null) => {
    const withAuth = (t: request.Test) => {
      t.set('Origin', FRONTEND);
      return role ? t.set('Cookie', cookies[role]) : t;
    };
    return {
      get: (url: string) => withAuth(request(server).get(url)),
      post: (url: string, body?: object) => withAuth(request(server).post(url)).send(body ?? {}),
      patch: (url: string, body?: object) => withAuth(request(server).patch(url)).send(body ?? {}),
    };
  };
  return { app, mode, users, as, close: () => app.close() };
}

/** Counts rows by raw SQL inside the test transaction. */
export async function count(tx: Tx, sql: ReturnType<Tx['raw']['sql']>): Promise<number> {
  const rows = await tx.query(sql.returnsRow({ n: 'pg/int4@1' }).build());
  return rows[0]!.n;
}
