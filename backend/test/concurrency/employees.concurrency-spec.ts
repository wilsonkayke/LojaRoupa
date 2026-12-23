/**
 * Staff management under REAL concurrency (independent connections, real
 * commits). Runs only with STOCK_TEST_DATABASE_URL pointing to the isolated
 * test database (port 5433); never against port 5432 or the main database.
 *
 *   STOCK_TEST_DATABASE_URL=postgresql://…@localhost:5433/loja_roupa_test npm run test:concurrency
 *
 * Accounts created here exist only in that isolated database, are tagged by
 * login and are left DISABLED with an unusable password hash at the end (the
 * application role has no DELETE on "User"), so none of them can sign in.
 */
import 'dotenv/config';
import postgres from '@prisma/orm-postgres/runtime';
import { contractFromJson } from '@prisma/orm-postgres/static';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaAuthUsersRepository } from '../../src/auth/auth-users.repository';
import { AuthService } from '../../src/auth/auth.service';
import { PasswordService } from '../../src/auth/password.service';
import { SessionTokenService } from '../../src/auth/session-token.service';
import { CatalogDb } from '../../src/catalog/shared/catalog-db';
import { loadAppConfig } from '../../src/config/app-config';
import { EmployeesRepository } from '../../src/employees/employees.repository';
import { EmployeesService } from '../../src/employees/employees.service';
import type { Contract } from '../../src/prisma/contract.d';
import contractJson from '../../src/prisma/contract.json' with { type: 'json' };
import type { Tx } from '../../src/prisma/db-types';

const URL_VAR = 'STOCK_TEST_DATABASE_URL';
const url = process.env[URL_VAR];

function assertIsolated(target: string, mainUrl: string | undefined) {
  const u = new URL(target);
  const name = decodeURIComponent(u.pathname.slice(1));
  const main = mainUrl ? new URL(mainUrl) : null;
  if (!['localhost', '127.0.0.1', '[::1]', '::1'].includes(u.hostname)) throw new Error(`${URL_VAR}: only a local database is allowed`);
  if ((u.port || '5432') === '5432') throw new Error(`${URL_VAR}: port 5432 is the main PostgreSQL; use the isolated instance (5433)`);
  if (main && (main.port || '5432') === (u.port || '5432') && decodeURIComponent(main.pathname.slice(1)) === name) throw new Error(`${URL_VAR}: same database as DATABASE_URL`);
  if (!/test/i.test(name) || name === 'loja_roupa') throw new Error(`${URL_VAR}: "${name}" does not look like an isolated test database`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TAG = `etest${Date.now().toString(36)}`;
let seq = 0;
const login = () => `${TAG}-${++seq}`;
const PASSWORD = 'senha-sintetica-concorrencia-1';

type Client = ReturnType<typeof postgres<Contract>>;

class ClientDb extends CatalogDb {
  constructor(private readonly client: Client, private readonly holdMs = 0) {
    super();
  }
  run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.client.transaction(async (tx) => {
      const r = await fn(tx as unknown as Tx);
      if (this.holdMs) await sleep(this.holdMs);
      return r;
    }) as Promise<T>;
  }
}

const settle = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value, code: undefined as string | undefined }),
    (error: { response?: { code?: string } }) => ({ ok: false as const, value: undefined, code: error?.response?.code ?? (error instanceof Error ? error.message : 'UNKNOWN') }),
  );

(url ? describe : describe.skip)(`Funcionários: concorrência real (${URL_VAR})`, () => {
  let a: Client;
  let b: Client;
  const passwords = new PasswordService();
  const repo = new EmployeesRepository();
  const svc = (client: Client, holdMs = 0) => new EmployeesService(new ClientDb(client, holdMs), repo, passwords);
  const auth = (client: Client) => new AuthService(new PrismaAuthUsersRepository(client as never), passwords, new SessionTokenService(loadAppConfig()));
  const created = (dto: { role?: 'MANAGER' | 'SELLER'; login?: string } = {}) =>
    svc(a).create({ name: 'Funcionário Concorrência', login: dto.login ?? login(), role: dto.role ?? 'SELLER', password: PASSWORD, passwordConfirmation: PASSWORD });

  beforeAll(() => {
    assertIsolated(url!, process.env['DATABASE_URL']);
    a = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
    b = postgres<Contract>({ contract: contractFromJson<Contract>(contractJson), url: url! });
  });

  afterAll(async () => {
    // Leave every synthetic account unusable (no DELETE grant; never a live test account).
    await a
      ?.transaction((tx) =>
        tx.execute(tx.raw.sql`UPDATE "User" SET active = false, "passwordHash" = ${'disabled-synthetic-account'} WHERE login LIKE ${`${TAG}-%`}`.affectedCount().build()),
      )
      .catch(() => undefined);
    await a?.close();
    await b?.close();
  });

  it('F01 - mesmo login criado em duas conexões ao mesmo tempo: um cadastro, o outro LOGIN_TAKEN', async () => {
    const l = login();
    const dto = { name: 'Duplo Envio', login: l, role: 'SELLER' as const, password: PASSWORD, passwordConfirmation: PASSWORD };
    const [x, y] = await Promise.all([settle(svc(a, 300).create(dto)), sleep(100).then(() => settle(svc(b).create(dto)))]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    expect([x.code, y.code]).toContain('LOGIN_TAKEN');
    const n = await a.transaction(async (tx) => (await tx.query(tx.raw.sql`SELECT count(*)::int AS n FROM "User" WHERE login = ${l}`.returnsRow({ n: 'pg/int4@1' }).build()))[0]!.n);
    expect(n).toBe(1);
  });

  it('F02 - duas edições com a mesma versão: só a primeira grava; a outra é recusada sem sobrescrever', async () => {
    const e = await created();
    const edit = (client: Client, name: string, hold = 0) => settle(svc(client, hold).update(e.id, { name, login: e.login, role: 'SELLER', version: e.version }));
    const [x, y] = await Promise.all([edit(a, 'Edição A', 300), sleep(100).then(() => edit(b, 'Edição B'))]);
    expect(x.ok).toBe(true);
    expect(y).toMatchObject({ ok: false, code: 'EMPLOYEE_STALE' });
    expect((await svc(a).get(e.id)).name).toBe('Edição A');
  });

  it('F03 - desativação concorrente com mudança de perfil: exatamente uma vence; a sessão antiga nunca sobrevive', async () => {
    const e = await created({ role: 'SELLER' });
    const session = await auth(a).login(e.login, PASSWORD);
    const [x, y] = await Promise.all([
      settle(svc(a, 300).setActive(e.id, false, e.version)),
      sleep(100).then(() => settle(svc(b).update(e.id, { name: e.name, login: e.login, role: 'MANAGER', version: e.version, confirmRoleChange: true }))),
    ]);
    expect([x.ok, y.ok].filter(Boolean)).toHaveLength(1);
    expect(y.code ?? x.code).toBe('EMPLOYEE_STALE');
    expect(await auth(b).authenticate(session.token)).toBeNull();
    const now = await svc(a).get(e.id);
    expect(now).toMatchObject(x.ok ? { active: false, role: 'SELLER' } : { active: true, role: 'MANAGER' });
  });

  it('F04 - redefinição de senha concorrente com login: a sessão emitida antes da redefinição deixa de valer', async () => {
    const e = await created();
    const [reset, session] = await Promise.all([svc(a).resetPassword(e.id, `${PASSWORD}-novo`, `${PASSWORD}-novo`), auth(b).login(e.login, PASSWORD).catch(() => null)]);
    expect(reset.id).toBe(e.id);
    // Either the login read the row after the reset (old password refused) or
    // before it (its session carries the old stamp and is revoked by the reset).
    if (session) expect(await auth(a).authenticate(session.token)).toBeNull();
    await expect(auth(a).login(e.login, PASSWORD)).rejects.toThrow();
    expect((await auth(a).login(e.login, `${PASSWORD}-novo`)).user.id).toBe(e.id);
  });
});
