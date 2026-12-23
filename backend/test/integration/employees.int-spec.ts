/**
 * Staff management (/employees) over the full HTTP stack, against the real
 * PostgreSQL, always rolled back. Real-auth mode: sessions are validated
 * against the "User" rows of the test transaction, so revocation by
 * User."updatedAt", deactivation and profile changes behave as in production.
 * Only synthetic users created inside the transaction are touched (the real
 * OWNER of the database is never read for writing nor changed).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { buildCatalogApp, count, type CatalogApp } from './catalog-harness';
import { db, uid, withRollback, type Tx } from './helpers';

const PASSWORD = 'senha-sintetica-funcionario-1';
const NEW_PASSWORD = 'outra-senha-sintetica-2024';

afterAll(async () => {
  await db.close();
});

async function scenario(fn: (t: CatalogApp, tx: Tx) => Promise<void>) {
  await withRollback(async (tx) => {
    const t = await buildCatalogApp(tx, { realAuth: true });
    try {
      await fn(t, tx);
    } finally {
      await t.close();
    }
  });
}

interface Emp {
  id: number;
  name: string;
  login: string;
  role: 'MANAGER' | 'SELLER';
  active: boolean;
  createdAt: string;
  version: string;
}

const newLogin = () => uid('func').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 60);

async function create(t: CatalogApp, role: 'MANAGER' | 'SELLER' = 'SELLER', extra: Record<string, unknown> = {}): Promise<Emp> {
  const res = await t.as('OWNER').post('/employees', { name: 'Funcionário Sintético', login: newLogin(), role, password: PASSWORD, passwordConfirmation: PASSWORD, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as Emp;
}

/** Real login through POST /auth/login; returns the session cookie (or the failed status). */
async function login(t: CatalogApp, loginName: string, password: string): Promise<{ status: number; cookie: string | null }> {
  const res = await t.withCookie(null).post('/auth/login', { login: loginName, password });
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  return { status: res.status, cookie: raw.length ? raw[0]!.split(';')[0]! : null };
}

const me = (t: CatalogApp, cookie: string) => t.withCookie(cookie).get('/auth/me');

function noSecrets(body: unknown) {
  const text = JSON.stringify(body);
  expect(text).not.toMatch(/passwordHash|argon2|\$argon/i);
  expect(text).not.toContain(PASSWORD);
  expect(text).not.toContain(NEW_PASSWORD);
}

describe('Funcionários (/employees) + PostgreSQL (rollback)', () => {
  it('E01 - somente OWNER: MANAGER e SELLER recebem 403 e anônimo 401 em todas as rotas', async () => {
    await scenario(async (t) => {
      const e = await create(t);
      const routes = (who: ReturnType<CatalogApp['as']>) => [
        who.get('/employees'),
        who.get(`/employees/${e.id}`),
        who.post('/employees', { name: 'X Y', login: newLogin(), role: 'SELLER', password: PASSWORD, passwordConfirmation: PASSWORD }),
        who.patch(`/employees/${e.id}`, { name: 'X Y', login: e.login, role: 'SELLER', version: e.version }),
        who.post(`/employees/${e.id}/deactivate`, { version: e.version }),
        who.post(`/employees/${e.id}/activate`, { version: e.version }),
        who.post(`/employees/${e.id}/password`, { password: NEW_PASSWORD, passwordConfirmation: NEW_PASSWORD }),
      ];
      for (const role of ['MANAGER', 'SELLER'] as const) {
        for (const [i, res] of (await Promise.all(routes(t.as(role)))).entries()) expect(res.status, `${role} rota #${i}`).toBe(403);
      }
      for (const res of await Promise.all(routes(t.as(null)))) expect(res.status).toBe(401);
      // Nothing changed through the refused calls.
      expect((await t.as('OWNER').get(`/employees/${e.id}`)).body).toMatchObject({ version: e.version, active: true, role: 'SELLER' });
      // A wrong Origin is still refused (CSRF protection preserved).
      const foreign = await t.as('OWNER').post('/employees', {}).set('Origin', 'https://evil.example');
      expect(foreign.status).toBe(403);
    });
  });

  it('E02 - cria gerente e vendedor com login normalizado, Argon2id e sem passwordHash na resposta', async () => {
    await scenario(async (t, tx) => {
      const base = newLogin();
      const res = await t.as('OWNER').post('/employees', {
        name: '  Ana   Gerente ',
        login: `  ${base.toUpperCase()}  `,
        role: 'MANAGER',
        password: PASSWORD,
        passwordConfirmation: PASSWORD,
      });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(res.body).toMatchObject({ name: 'Ana Gerente', login: base, role: 'MANAGER', active: true });
      expect(Object.keys(res.body).sort()).toEqual(['active', 'createdAt', 'id', 'login', 'name', 'role', 'updatedAt', 'version']);
      noSecrets(res.body);
      const seller = await create(t, 'SELLER');
      expect(seller).toMatchObject({ role: 'SELLER', active: true });

      const stored = await tx.query(tx.raw.sql`SELECT "passwordHash" AS h FROM "User" WHERE id = ${res.body.id}`.returnsRow({ h: 'pg/text@1' }).build());
      expect(stored[0]!.h.startsWith('$argon2id$')).toBe(true);

      // The account works with the exact password; login is normalized at sign-in too.
      const s = await login(t, base.toUpperCase(), PASSWORD);
      expect(s.status).toBe(200);
      expect((await me(t, s.cookie!)).body).toEqual({ id: res.body.id, name: 'Ana Gerente', login: base, role: 'MANAGER' });

      const list = await t.as('OWNER').get(`/employees?search=${base}`);
      expect(list.body.items.map((e: Emp) => e.id)).toEqual([res.body.id]);
      noSecrets(list.body);
      noSecrets((await t.as('OWNER').get(`/employees/${seller.id}`)).body);
    });
  });

  it('E03 - validações: login duplicado (normalizado), formato, senha, confirmação e perfil OWNER recusado', async () => {
    await scenario(async (t) => {
      const e = await create(t);
      const body = (o: Record<string, unknown>) => ({ name: 'Bruno Vendedor', login: newLogin(), role: 'SELLER', password: PASSWORD, passwordConfirmation: PASSWORD, ...o });
      const post = (o: Record<string, unknown>) => t.as('OWNER').post('/employees', body(o));

      const dup = await post({ login: ` ${e.login.toUpperCase()} ` });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('LOGIN_TAKEN');
      expect((await post({ login: 'ab' })).status).toBe(400);
      expect((await post({ login: 'joão' })).status).toBe(400);
      expect((await post({ login: 'com espaco' })).status).toBe(400);
      expect((await post({ password: 'curta', passwordConfirmation: 'curta' })).body.code).toBe('INVALID_PASSWORD');
      expect((await post({ password: ` ${PASSWORD}`, passwordConfirmation: ` ${PASSWORD}` })).body.code).toBe('INVALID_PASSWORD');
      const mismatch = await post({ passwordConfirmation: `${PASSWORD}x` });
      expect(mismatch.body).toMatchObject({ code: 'PASSWORD_MISMATCH', message: 'A confirmação não confere com a senha.' });
      expect((await post({ name: ' ' })).status).toBe(400);
      expect((await post({ name: 'A' })).body.code).toBe('INVALID_NAME');
      // OWNER cannot be created here; unknown fields (e.g. active, passwordHash) are refused.
      const owner = await post({ role: 'OWNER' });
      expect(owner.status).toBe(400);
      expect(String(owner.body.message)).toContain('Gerente ou Vendedor');
      expect((await post({ passwordHash: '$argon2id$forjado' })).status).toBe(400);
      expect((await post({ active: false })).status).toBe(400);
      // Password never echoed back in error messages.
      noSecrets(mismatch.body);
    });
  });

  it('E04 - proprietário protegido: não é listado, consultado, editado, rebaixado, desativado nem tem a senha redefinida', async () => {
    await scenario(async (t, tx) => {
      const ownerId = t.users.OWNER;
      const before = await tx.query(
        tx.raw.sql`SELECT role, active, "passwordHash" AS h, "updatedAt"::text AS u FROM "User" WHERE id = ${ownerId}`
          .returnsRow({ role: 'pg/text@1', active: 'pg/bool@1', h: 'pg/text@1', u: 'pg/text@1' })
          .build(),
      );
      const ownerRow = (await tx.query(tx.raw.sql`SELECT login FROM "User" WHERE id = ${ownerId}`.returnsRow({ login: 'pg/text@1' }).build()))[0]!;
      const version = '1';
      // Sequential: the requests share the single test transaction.
      const attempts = [
        await t.as('OWNER').get(`/employees/${ownerId}`),
        await t.as('OWNER').patch(`/employees/${ownerId}`, { name: 'Rebaixado', login: ownerRow.login, role: 'SELLER', version, confirmRoleChange: true }),
        await t.as('OWNER').post(`/employees/${ownerId}/deactivate`, { version }),
        await t.as('OWNER').post(`/employees/${ownerId}/activate`, { version }),
        await t.as('OWNER').post(`/employees/${ownerId}/password`, { password: NEW_PASSWORD, passwordConfirmation: NEW_PASSWORD }),
      ];
      for (const [i, a] of attempts.entries()) expect(a.body.code, `tentativa #${i}`).toBe('OWNER_PROTECTED');
      expect(attempts.every((a) => a.status === 403)).toBe(true);
      // Owners are not employees: never listed nor counted.
      const list = await t.as('OWNER').get('/employees?pageSize=100');
      expect(list.body.items.some((e: Emp) => e.id === ownerId)).toBe(false);
      // No DELETE route exists (no physical deletion of anyone).
      expect((await t.as('OWNER').delete(`/employees/${ownerId}`)).status).toBe(404);

      // Promotion of an employee to OWNER is refused by validation.
      const e = await create(t, 'MANAGER');
      const promote = await t.as('OWNER').patch(`/employees/${e.id}`, { name: e.name, login: e.login, role: 'OWNER', version: e.version, confirmRoleChange: true });
      expect(promote.status).toBe(400);
      expect((await t.as('OWNER').get(`/employees/${e.id}`)).body.role).toBe('MANAGER');

      const after = await tx.query(
        tx.raw.sql`SELECT role, active, "passwordHash" AS h, "updatedAt"::text AS u FROM "User" WHERE id = ${ownerId}`
          .returnsRow({ role: 'pg/text@1', active: 'pg/bool@1', h: 'pg/text@1', u: 'pg/text@1' })
          .build(),
      );
      expect(after).toEqual(before);
      // The owner's session is still valid (nothing was revoked).
      expect((await t.as('OWNER').get('/auth/me')).status).toBe(200);
    });
  });

  it('E05 - edição com controle de concorrência; mudança de perfil exige confirmação e encerra as sessões', async () => {
    await scenario(async (t) => {
      const e = await create(t, 'SELLER');
      const session = await login(t, e.login, PASSWORD);
      expect((await me(t, session.cookie!)).body.role).toBe('SELLER');

      // No change: same version, session kept.
      const same = await t.as('OWNER').patch(`/employees/${e.id}`, { name: e.name, login: e.login, role: 'SELLER', version: e.version });
      expect(same.body.version).toBe(e.version);
      expect((await me(t, session.cookie!)).status).toBe(200);

      const unconfirmed = await t.as('OWNER').patch(`/employees/${e.id}`, { name: e.name, login: e.login, role: 'MANAGER', version: e.version });
      expect(unconfirmed.body.code).toBe('ROLE_CHANGE_UNCONFIRMED');

      const newName = 'Carla Promovida';
      const promoted = await t.as('OWNER').patch(`/employees/${e.id}`, { name: newName, login: e.login, role: 'MANAGER', version: e.version, confirmRoleChange: true });
      expect(promoted.status, JSON.stringify(promoted.body)).toBe(200);
      expect(promoted.body).toMatchObject({ name: newName, role: 'MANAGER' });
      expect(promoted.body.version).not.toBe(e.version);
      noSecrets(promoted.body);

      // The SELLER session does not survive with the old privileges (nor as MANAGER).
      expect((await me(t, session.cookie!)).status).toBe(401);
      expect((await t.withCookie(session.cookie).get('/pos/sellers')).status).toBe(401);
      const fresh = await login(t, e.login, PASSWORD);
      expect((await me(t, fresh.cookie!)).body.role).toBe('MANAGER');

      // A form opened before the change cannot overwrite it silently.
      const stale = await t.as('OWNER').patch(`/employees/${e.id}`, { name: 'Sobrescrita', login: e.login, role: 'SELLER', version: e.version, confirmRoleChange: true });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('EMPLOYEE_STALE');
      expect((await t.as('OWNER').get(`/employees/${e.id}`)).body).toMatchObject({ name: newName, role: 'MANAGER' });
      expect((await t.as('OWNER').post(`/employees/${e.id}/deactivate`, { version: e.version })).body.code).toBe('EMPLOYEE_STALE');

      // Login change: unique and normalized.
      const other = await create(t);
      const taken = await t.as('OWNER').patch(`/employees/${e.id}`, { name: newName, login: other.login.toUpperCase(), role: 'MANAGER', version: promoted.body.version });
      expect(taken.body.code).toBe('LOGIN_TAKEN');
      const renamed = newLogin();
      const relog = await t.as('OWNER').patch(`/employees/${e.id}`, { name: newName, login: renamed.toUpperCase(), role: 'MANAGER', version: promoted.body.version });
      expect(relog.body.login).toBe(renamed);
      expect((await login(t, e.login, PASSWORD)).status).toBe(401);
      expect((await login(t, renamed, PASSWORD)).status).toBe(200);
    });
  });

  it('E06 - desativação bloqueia login e sessões, tira da seleção do PDV e preserva o histórico; reativar não restaura sessões', async () => {
    await scenario(async (t, tx) => {
      const e = await create(t, 'MANAGER');
      const session = await login(t, e.login, PASSWORD);
      const cookie = session.cookie!;
      // History made BY the employee (stock movement via product with initial stock) and FOR the employee (held sale as seller).
      const product = await t.withCookie(cookie).post('/products', {
        type: 'SIMPLE',
        name: uid('Produto funcionário'),
        salePrice: '80.00',
        variants: [{ color: 'Preto', size: 'M', costPrice: '30.00', initialStock: 3 }],
      });
      expect(product.status, JSON.stringify(product.body)).toBe(201);
      const variantId = product.body.variants[0].id as number;
      const held = await t.as('SELLER').post('/pos/held-sales', { items: [{ productId: product.body.id, variantId, quantity: 1 }], sellerId: e.id });
      expect(held.status, JSON.stringify(held.body)).toBe(201);
      expect((await t.as('SELLER').get('/pos/sellers')).body.map((s: { id: number }) => s.id)).toContain(e.id);
      const movements = () => count(tx, tx.raw.sql`SELECT count(*)::int AS n FROM "StockMovement" WHERE "userId" = ${e.id}`);
      expect(await movements()).toBe(1);

      const off = await t.as('OWNER').post(`/employees/${e.id}/deactivate`, { version: e.version });
      expect(off.status).toBe(200);
      expect(off.body.active).toBe(false);
      expect((await me(t, cookie)).status).toBe(401);
      expect((await t.withCookie(cookie).post('/products', { type: 'SIMPLE', name: uid('Bloqueado'), salePrice: '1.00', variants: [{ color: 'A', size: 'U', costPrice: '1.00' }] })).status).toBe(401);
      const denied = await login(t, e.login, PASSWORD);
      expect(denied.status).toBe(401);
      expect(denied.cookie).toBeNull();
      // Out of the PDV seller selection; new sales in their name are refused; held sale kept and flagged.
      expect((await t.as('SELLER').get('/pos/sellers')).body.map((s: { id: number }) => s.id)).not.toContain(e.id);
      const refused = await t.as('SELLER').post('/pos/held-sales', { items: [{ productId: product.body.id, variantId, quantity: 1 }], sellerId: e.id });
      expect(refused.body.code).toBe('SELLER_INVALID');
      const preview = await t.as('SELLER').get(`/pos/held-sales/${held.body.id}`);
      expect(preview.status).toBe(200);
      expect(preview.body.seller).toBeNull();
      expect(preview.body.divergences.map((d: { kind: string }) => d.kind)).toContain('SELLER_UNAVAILABLE');
      expect(preview.body.heldSale.seller.id).toBe(e.id);
      // History intact.
      expect(await movements()).toBe(1);
      const stats = (await t.as('OWNER').get('/employees?status=inactive&pageSize=100')).body;
      expect(stats.items.map((x: Emp) => x.id)).toContain(e.id);

      // Idempotent: deactivating again changes nothing.
      expect((await t.as('OWNER').post(`/employees/${e.id}/deactivate`, { version: off.body.version })).body.version).toBe(off.body.version);

      const on = await t.as('OWNER').post(`/employees/${e.id}/activate`, { version: off.body.version });
      expect(on.body.active).toBe(true);
      // The old session stays revoked; a new login works.
      expect((await me(t, cookie)).status).toBe(401);
      const again = await login(t, e.login, PASSWORD);
      expect(again.status).toBe(200);
      expect((await me(t, again.cookie!)).body.id).toBe(e.id);
      expect((await t.as('SELLER').get('/pos/sellers')).body.map((s: { id: number }) => s.id)).toContain(e.id);
    });
  });

  it('E07 - redefinição de senha: encerra as sessões, invalida a senha anterior e não devolve senha alguma', async () => {
    await scenario(async (t) => {
      const e = await create(t, 'SELLER');
      const s1 = await login(t, e.login, PASSWORD);
      const s2 = await login(t, e.login, PASSWORD);
      const mismatch = await t.as('OWNER').post(`/employees/${e.id}/password`, { password: NEW_PASSWORD, passwordConfirmation: PASSWORD });
      expect(mismatch.body.code).toBe('PASSWORD_MISMATCH');
      expect((await t.as('OWNER').post(`/employees/${e.id}/password`, { password: 'curta', passwordConfirmation: 'curta' })).body.code).toBe('INVALID_PASSWORD');
      expect((await me(t, s1.cookie!)).status).toBe(200);

      const reset = await t.as('OWNER').post(`/employees/${e.id}/password`, { password: NEW_PASSWORD, passwordConfirmation: NEW_PASSWORD });
      expect(reset.status).toBe(200);
      noSecrets(reset.body);
      expect((await me(t, s1.cookie!)).status).toBe(401);
      expect((await me(t, s2.cookie!)).status).toBe(401);
      expect((await login(t, e.login, PASSWORD)).status).toBe(401);
      expect((await login(t, e.login, NEW_PASSWORD)).status).toBe(200);
      // Unknown employee: 404 (no hash computed for nothing).
      expect((await t.as('OWNER').post('/employees/999999999/password', { password: NEW_PASSWORD, passwordConfirmation: NEW_PASSWORD })).status).toBe(404);
    });
  });

  it('E08 - indicadores separam o proprietário; filtros por perfil, situação e pesquisa; paginação', async () => {
    await scenario(async (t) => {
      const before = (await t.as('OWNER').get('/employees')).body.stats;
      const tag = newLogin();
      const m = await create(t, 'MANAGER', { login: `${tag}-m` });
      const s1 = await create(t, 'SELLER', { login: `${tag}-s1`, name: 'Zélia Vendedora' });
      await create(t, 'SELLER', { login: `${tag}-s2` });
      await t.as('OWNER').post(`/employees/${s1.id}/deactivate`, { version: s1.version });

      const res = await t.as('OWNER').get('/employees');
      const st = res.body.stats;
      expect(st.total - before.total).toBe(3);
      expect(st.managers - before.managers).toBe(1);
      expect(st.sellers - before.sellers).toBe(2);
      expect(st.inactive - before.inactive).toBe(1);
      expect(st.active - before.active).toBe(2);
      expect(st.total).toBe(st.active + st.inactive);
      expect(st.total).toBe(st.managers + st.sellers);

      const ids = async (q: string) => (await t.as('OWNER').get(`/employees?search=${tag}&${q}`)).body.items.map((e: Emp) => e.id);
      expect(await ids('role=MANAGER')).toEqual([m.id]);
      expect((await ids('role=SELLER')).sort()).toHaveLength(2);
      expect(await ids('status=inactive')).toEqual([s1.id]);
      expect(await ids('role=SELLER&status=active')).toHaveLength(1);
      expect((await t.as('OWNER').get(`/employees?search=${encodeURIComponent('zélia')}`)).body.items.map((e: Emp) => e.id)).toContain(s1.id);
      // LIKE wildcards are literal.
      expect((await t.as('OWNER').get('/employees?search=%25%25%25_')).body.items).toEqual([]);

      const p1 = await t.as('OWNER').get(`/employees?search=${tag}&pageSize=2&page=1`);
      const p2 = await t.as('OWNER').get(`/employees?search=${tag}&pageSize=2&page=2`);
      expect(p1.body).toMatchObject({ total: 3, totalPages: 2, page: 1 });
      expect(p1.body.items).toHaveLength(2);
      expect(p2.body.items).toHaveLength(1);
      expect((await t.as('OWNER').get(`/employees?search=${tag}&pageSize=2&page=9`)).body).toMatchObject({ total: 3, items: [] });
      expect((await t.as('OWNER').get('/employees?role=OWNER')).status).toBe(400);
      expect((await t.as('OWNER').get('/employees?pageSize=1000')).status).toBe(400);
    });
  });

  it('E09 - perfis: vendedor continua sem custos, sem gestão e limitado a 5%; vendedor escolhido no PDV não altera o operador', async () => {
    await scenario(async (t) => {
      const e = await create(t, 'SELLER');
      const s = await login(t, e.login, PASSWORD);
      const seller = t.withCookie(s.cookie);
      const p = await t.as('MANAGER').post('/products', {
        type: 'SIMPLE',
        name: uid('Perfil'),
        salePrice: '100.00',
        variants: [{ color: 'Azul', size: 'P', costPrice: '40.00', initialStock: 2 }],
      });
      const detail = await seller.get(`/products/${p.body.id}`);
      expect(detail.status).toBe(200);
      expect(JSON.stringify(detail.body)).not.toMatch(/costPrice|averageCost|margin|profit/);
      expect((await seller.post('/products', { type: 'SIMPLE', name: 'x', salePrice: '1.00', variants: [] })).status).toBe(403);
      expect((await seller.post('/categories', { name: uid('cat') })).status).toBe(403);
      expect((await seller.get('/employees')).status).toBe(403);

      const items = [{ productId: p.body.id, variantId: p.body.variants[0].id, quantity: 1 }];
      // Choosing the MANAGER as the sale's seller does not lend the manager's limit to the operator.
      const held = await seller.post('/pos/held-sales', { items, sellerId: t.users.MANAGER, discount: { type: 'PERCENT', value: '10' } });
      expect(held.status).toBe(403);
      expect(held.body.code).toBe('DISCOUNT_REQUIRES_AUTHORIZATION');
      const ok = await seller.post('/pos/held-sales', { items, sellerId: t.users.MANAGER, discount: { type: 'PERCENT', value: '5' } });
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({ seller: { id: t.users.MANAGER }, createdBy: { id: e.id } });
    });
  });
});
