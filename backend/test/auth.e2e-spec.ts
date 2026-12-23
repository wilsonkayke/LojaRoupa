/**
 * Auth e2e: full Nest HTTP stack (guards, pipes, cookies, CORS, CSRF, throttling)
 * with an in-memory user repository — no database writes.
 */
import { Controller, Get, Post } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { AuthUsersRepository } from '../src/auth/auth-users.repository.js';
import type { AuthUserRecord, Role } from '../src/auth/auth.types.js';
import { Roles } from '../src/auth/decorators/roles.decorator.js';
import { PasswordService } from '../src/auth/password.service.js';
import { SessionTokenService } from '../src/auth/session-token.service.js';
import { APP_CONFIG, loadAppConfig, type AppConfig } from '../src/config/app-config.js';

const FRONTEND = 'http://localhost:3000';
const PASSWORD = 'senha-sintetica-de-teste-123';
const COOKIE = 'lr_session';

@Controller('probe')
class RolesProbeController {
  @Roles('OWNER')
  @Get('owner')
  owner() {
    return { ok: 'owner' };
  }

  @Roles('OWNER', 'MANAGER')
  @Get('management')
  management() {
    return { ok: 'management' };
  }

  @Get('any')
  any() {
    return { ok: 'any' };
  }

  @Post('write')
  write() {
    return { ok: 'write' };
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
  async revokeSessions(id: number) {
    const u = this.rows.get(id);
    if (u) u.sessionStamp += 1;
  }
}

let hash: string;
beforeAll(async () => {
  hash = await new PasswordService().hash(PASSWORD);
});

async function buildApp(env: Record<string, string> = {}) {
  const users = new InMemoryUsers();
  const add = (id: number, login: string, role: Role, active = true) =>
    users.rows.set(id, { id, login, name: `Usuário ${login}`, role, active, passwordHash: hash, sessionStamp: 1_700_000_000_000 });
  add(1, 'owner', 'OWNER');
  add(2, 'manager', 'MANAGER');
  add(3, 'seller', 'SELLER');
  add(4, 'inativo', 'SELLER', false);

  const config: AppConfig = loadAppConfig({
    ...process.env,
    CORS_ORIGINS: FRONTEND,
    AUTH_SESSION_TTL: '8h',
    AUTH_COOKIE_SECURE: 'false',
    LOGIN_RATE_LIMIT_PER_IP: '1000',
    LOGIN_RATE_LIMIT_PER_ACCOUNT: '1000',
    LOGIN_RATE_LIMIT_PER_ACCOUNT_GLOBAL: '1000',
    ...env,
  });
  const moduleRef = await Test.createTestingModule({ imports: [AppModule], controllers: [RolesProbeController] })
    .overrideProvider(APP_CONFIG)
    .useValue(config)
    .overrideProvider(AuthUsersRepository)
    .useValue(users)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>();
  configureApp(app);
  await app.init();
  return { app, users, config, http: () => request(app.getHttpServer()) };
}

type Built = Awaited<ReturnType<typeof buildApp>>;

function sessionCookie(res: request.Response): string {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  const c = raw.find((v) => v.startsWith(`${COOKIE}=`));
  if (!c) throw new Error('no session cookie');
  return c.split(';')[0]!;
}

async function login(t: Built, loginName: string, password = PASSWORD) {
  return t.http().post('/auth/login').set('Origin', FRONTEND).send({ login: loginName, password });
}

describe('Auth (e2e)', () => {
  let t: Built;
  beforeEach(async () => {
    t = await buildApp();
  });
  afterEach(async () => {
    await t.app.close();
  });

  it('login válido: retorna id, name, login, role e cookie HttpOnly/SameSite=Strict de 8h', async () => {
    const res = await login(t, '  OWNER ');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 1, name: 'Usuário owner', login: 'owner', role: 'OWNER' });
    expect(JSON.stringify(res.body)).not.toMatch(/password|token/i);
    const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join(';');
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/SameSite=Strict/i);
    expect(raw).toMatch(/Path=\//);
    expect(raw).toMatch(/Max-Age=28800/);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('GET /auth/me com sessão retorna o usuário sem passwordHash', async () => {
    const cookie = sessionCookie(await login(t, 'manager'));
    const me = await t.http().get('/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(200);
    expect(me.body).toEqual({ id: 2, name: 'Usuário manager', login: 'manager', role: 'MANAGER' });
  });

  it('credenciais inválidas: mesma mensagem genérica para senha errada e login inexistente', async () => {
    const wrong = await login(t, 'owner', 'senha-errada-qualquer');
    const unknown = await login(t, 'naoexiste', PASSWORD);
    for (const res of [wrong, unknown]) {
      expect(res.status).toBe(401);
      expect(res.body.message).toBe('Credenciais inválidas');
      expect(res.headers['set-cookie']).toBeUndefined();
    }
    expect(wrong.body).toEqual(unknown.body);
  });

  it('usuário desativado: não faz login (mensagem genérica) e perde sessão já emitida', async () => {
    const res = await login(t, 'inativo');
    expect(res.status).toBe(401);
    expect(res.body.message).toBe('Credenciais inválidas');

    const cookie = sessionCookie(await login(t, 'seller'));
    t.users.rows.get(3)!.active = false;
    const me = await t.http().get('/auth/me').set('Cookie', cookie);
    expect(me.status).toBe(401);
  });

  it('acesso sem autenticação, com token adulterado ou expirado é recusado', async () => {
    expect((await t.http().get('/auth/me')).status).toBe(401);
    expect((await t.http().get('/probe/any')).status).toBe(401);
    expect((await t.http().get('/auth/me').set('Cookie', `${COOKIE}=abc.def.ghi`)).status).toBe(401);

    const cookie = sessionCookie(await login(t, 'owner'));
    const [header, payload, sig] = cookie.slice(COOKIE.length + 1).split('.');
    const forged = JSON.parse(Buffer.from(payload!, 'base64url').toString());
    forged.sub = '2';
    const tampered = `${COOKIE}=${header}.${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${sig}`;
    expect((await t.http().get('/auth/me').set('Cookie', tampered)).status).toBe(401);

    const expiredTokens = new SessionTokenService({ ...t.config, auth: { ...t.config.auth, sessionTtlSeconds: 1 } });
    const expired = await expiredTokens.sign({ userId: 1, sessionStamp: t.users.rows.get(1)!.sessionStamp });
    await new Promise((r) => setTimeout(r, 2100));
    expect((await t.http().get('/auth/me').set('Cookie', `${COOKIE}=${expired}`)).status).toBe(401);

    // GET / stays public (health).
    expect((await t.http().get('/')).status).toBe(200);
  });

  it('logout invalida a sessão: o cookie antigo não é aceito novamente', async () => {
    const cookie = sessionCookie(await login(t, 'owner'));
    const out = await t.http().post('/auth/logout').set('Origin', FRONTEND).set('Cookie', cookie);
    expect(out.status).toBe(204);
    expect(([] as string[]).concat(out.headers['set-cookie'] ?? []).join(';')).toMatch(new RegExp(`${COOKIE}=;.*Expires=Thu, 01 Jan 1970`));

    expect((await t.http().get('/auth/me').set('Cookie', cookie)).status).toBe(401);
    expect((await t.http().post('/auth/logout').set('Origin', FRONTEND).set('Cookie', cookie)).status).toBe(401);

    // A new login works and yields a different, valid session.
    const again = sessionCookie(await login(t, 'owner'));
    expect(again).not.toBe(cookie);
    expect((await t.http().get('/auth/me').set('Cookie', again)).status).toBe(200);
  });

  it('autorização por perfil: OWNER, MANAGER e SELLER', async () => {
    const owner = sessionCookie(await login(t, 'owner'));
    const manager = sessionCookie(await login(t, 'manager'));
    const seller = sessionCookie(await login(t, 'seller'));
    const get = (path: string, cookie: string) => t.http().get(path).set('Cookie', cookie);

    expect((await get('/probe/owner', owner)).status).toBe(200);
    expect((await get('/probe/owner', manager)).status).toBe(403);
    expect((await get('/probe/owner', seller)).status).toBe(403);
    expect((await get('/probe/management', manager)).status).toBe(200);
    expect((await get('/probe/management', seller)).status).toBe(403);
    expect((await get('/probe/any', seller)).status).toBe(200);
  });

  it('validação do DTO: campos ausentes, tipos errados e campos extras', async () => {
    const post = (body: unknown) => t.http().post('/auth/login').set('Origin', FRONTEND).send(body as object);
    expect((await post({ login: 'owner' })).status).toBe(400);
    expect((await post({ login: 123, password: PASSWORD })).status).toBe(400);
    expect((await post({ login: 'owner', password: '' })).status).toBe(400);
    expect((await post({ login: 'owner', password: PASSWORD, role: 'OWNER' })).status).toBe(400);
    expect((await post({ login: 'owner', password: 'x'.repeat(257) })).status).toBe(400);
  });

  it('não existe cadastro administrativo público', async () => {
    for (const path of ['/auth/register', '/auth/signup', '/users']) {
      const res = await t.http().post(path).set('Origin', FRONTEND).send({ login: 'x', password: PASSWORD });
      expect([401, 404]).toContain(res.status);
    }
  });

  it('CSRF: origem não permitida é bloqueada; POST com cookie e sem Origin também', async () => {
    const evil = await t.http().post('/auth/login').set('Origin', 'https://evil.example').send({ login: 'owner', password: PASSWORD });
    expect(evil.status).toBe(403);
    expect(evil.headers['set-cookie']).toBeUndefined();

    const cookie = sessionCookie(await login(t, 'owner'));
    expect((await t.http().post('/probe/write').set('Cookie', cookie)).status).toBe(403);
    expect((await t.http().post('/probe/write').set('Cookie', cookie).set('Origin', 'https://evil.example')).status).toBe(403);
    expect((await t.http().post('/probe/write').set('Cookie', cookie).set('Referer', `${FRONTEND}/admin`)).status).toBe(201);
    expect((await t.http().post('/probe/write').set('Cookie', cookie).set('Origin', FRONTEND)).status).toBe(201);
  });

  it('CORS: origem explícita com credentials; outras origens não recebem cabeçalhos', async () => {
    const ok = await t.http().options('/auth/login').set('Origin', FRONTEND).set('Access-Control-Request-Method', 'POST');
    expect(ok.headers['access-control-allow-origin']).toBe(FRONTEND);
    expect(ok.headers['access-control-allow-credentials']).toBe('true');

    const bad = await t.http().options('/auth/login').set('Origin', 'https://evil.example').set('Access-Control-Request-Method', 'POST');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('Auth rate limiting (e2e)', () => {
  it('bloqueia tentativas excessivas por conta (429) sem afetar outra conta', async () => {
    const t = await buildApp({ LOGIN_RATE_LIMIT_PER_ACCOUNT: '3', LOGIN_RATE_LIMIT_PER_IP: '100' });
    try {
      for (let i = 0; i < 3; i++) expect((await login(t, 'owner', 'errada-' + i)).status).toBe(401);
      expect((await login(t, 'owner', PASSWORD)).status).toBe(429);
      expect((await login(t, 'manager')).status).toBe(200);
    } finally {
      await t.app.close();
    }
  });

  it('bloqueia tentativas excessivas por IP (429)', async () => {
    const t = await buildApp({ LOGIN_RATE_LIMIT_PER_ACCOUNT: '100', LOGIN_RATE_LIMIT_PER_IP: '2' });
    try {
      expect((await login(t, 'owner', 'x-errada')).status).toBe(401);
      expect((await login(t, 'manager', 'x-errada')).status).toBe(401);
      expect((await login(t, 'seller')).status).toBe(429);
    } finally {
      await t.app.close();
    }
  });
});

/** Login from a given client IP (requires TRUST_PROXY so req.ip honors X-Forwarded-For). */
async function loginFrom(t: Built, ip: string, loginName: string, password = PASSWORD) {
  return t.http().post('/auth/login').set('Origin', FRONTEND).set('X-Forwarded-For', ip).send({ login: loginName, password });
}

describe('Auth rate limiting por conta, independente do IP (e2e)', () => {
  const distributed = {
    TRUST_PROXY: 'true',
    LOGIN_RATE_LIMIT_PER_IP: '100',
    LOGIN_RATE_LIMIT_PER_ACCOUNT: '100',
    LOGIN_RATE_LIMIT_PER_ACCOUNT_GLOBAL: '3',
  };

  it('mesma conta a partir de IPs diferentes: 429 após o limite global, sem afetar outra conta', async () => {
    // Per IP+account limit of 1: three 401s prove each attempt counted as a distinct IP.
    const t = await buildApp({ ...distributed, LOGIN_RATE_LIMIT_PER_ACCOUNT: '1' });
    try {
      for (let i = 0; i < 3; i++) expect((await loginFrom(t, `203.0.113.${i + 1}`, 'owner', 'errada')).status).toBe(401);
      // A fresh IP and a login variant (case/spaces) hit the same normalized-account bucket.
      const blocked = await loginFrom(t, '198.51.100.7', '  OWNER ', PASSWORD);
      expect(blocked.status).toBe(429);
      expect(blocked.headers['set-cookie']).toBeUndefined();
      expect((await loginFrom(t, '198.51.100.7', 'manager')).status).toBe(200);
    } finally {
      await t.app.close();
    }
  });

  it('não permite enumeração: conta inexistente recebe o mesmo tratamento', async () => {
    const t = await buildApp(distributed);
    try {
      const run = async (name: string) => {
        const statuses: number[] = [];
        let last: request.Response | undefined;
        for (let i = 0; i < 4; i++) {
          last = await loginFrom(t, `192.0.2.${i + 1}`, name, 'errada');
          statuses.push(last.status);
        }
        return { statuses, body: last!.body as unknown };
      };
      const existing = await run('owner');
      const unknown = await run('naoexiste');
      expect(existing.statuses).toEqual([401, 401, 401, 429]);
      expect(unknown).toEqual(existing);
    } finally {
      await t.app.close();
    }
  });

  it('bloqueio não é permanente: a conta volta a funcionar após a janela', async () => {
    const t = await buildApp({ ...distributed, LOGIN_RATE_TTL_SECONDS: '1' });
    try {
      for (let i = 0; i < 3; i++) await loginFrom(t, `203.0.113.${i + 10}`, 'seller', 'errada');
      expect((await loginFrom(t, '203.0.113.50', 'seller')).status).toBe(429);
      await new Promise((r) => setTimeout(r, 2100));
      expect((await loginFrom(t, '203.0.113.50', 'seller')).status).toBe(200);
    } finally {
      await t.app.close();
    }
  });

  it('logins inválidos (não string ou longos demais) compartilham um único balde', async () => {
    const t = await buildApp(distributed);
    try {
      const post = (ip: string, body: object) => t.http().post('/auth/login').set('Origin', FRONTEND).set('X-Forwarded-For', ip).send(body);
      for (let i = 0; i < 3; i++) expect((await post(`192.0.2.${i + 20}`, { login: 'x'.repeat(65 + i), password: PASSWORD })).status).toBe(400);
      expect((await post('192.0.2.99', { login: 123, password: PASSWORD })).status).toBe(429);
      expect((await loginFrom(t, '192.0.2.99', 'owner')).status).toBe(200);
    } finally {
      await t.app.close();
    }
  });
});

describe('Configuração do cookie de sessão', () => {
  const base = { AUTH_JWT_SECRET: 'x'.repeat(48) };

  it('produção: impede a inicialização sem AUTH_COOKIE_SECURE=true', () => {
    expect(() => loadAppConfig({ ...base, NODE_ENV: 'production' })).toThrow(/AUTH_COOKIE_SECURE/);
    expect(() => loadAppConfig({ ...base, NODE_ENV: 'production', AUTH_COOKIE_SECURE: 'false' })).toThrow(/AUTH_COOKIE_SECURE/);
  });

  it('produção com AUTH_COOKIE_SECURE=true: cookie Secure com prefixo __Host-', () => {
    const config = loadAppConfig({ ...base, NODE_ENV: 'production', AUTH_COOKIE_SECURE: 'true' });
    expect(config.auth.cookieSecure).toBe(true);
    expect(config.auth.cookieName).toBe('__Host-lr_session');
  });

  it('desenvolvimento local em HTTP continua funcionando', () => {
    for (const NODE_ENV of [undefined, 'development', 'test']) {
      const config = loadAppConfig({ ...base, NODE_ENV, AUTH_COOKIE_SECURE: 'false' });
      expect(config.auth.cookieSecure).toBe(false);
      expect(config.auth.cookieName).toBe('lr_session');
    }
  });
});
