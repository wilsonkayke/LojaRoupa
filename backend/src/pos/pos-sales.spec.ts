import { BadRequestException, HttpException, type ArgumentMetadata, type PipeTransform } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { configureApp } from '../app.setup.js';
import type { AppConfig } from '../config/app-config.js';
import { AuthorizeDiscountDto, FinalizeSaleDto, ListSalesQuery } from './pos.dto.js';
import { PosAuthorizationAttempts } from './pos-attempts.js';
import { approvalHash, PosAuthorizationService, type AuthorizationRow } from './pos-authorization.service.js';
import { PosCartService, quoteFingerprint } from './pos-cart.service.js';
import { PosSalesRepository } from './pos-sales.repository.js';
import { PosSalesService } from './pos-sales.service.js';
import { AuthService } from '../auth/auth.service.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';

/** Unit checks of the sale finalization that need no database. */

function appPipe(): PipeTransform {
  let pipe: PipeTransform | undefined;
  const fake = {
    get: () => ({ trustProxy: false, corsOrigins: [], auth: { cookieName: 'session' } }),
    set: () => undefined,
    disable: () => undefined,
    enableCors: () => undefined,
    use: () => undefined,
    useGlobalPipes: (p: PipeTransform) => {
      pipe = p;
    },
  };
  configureApp(fake as unknown as NestExpressApplication);
  return pipe!;
}
const pipe = appPipe();
const meta = (metatype: ArgumentMetadata['metatype']): ArgumentMetadata => ({ type: 'body', metatype, data: '' });
const validate = (dto: ArgumentMetadata['metatype'], value: object) => pipe.transform(value, meta(dto)) as Promise<Record<string, unknown>>;

const SALE = {
  idempotencyKey: 'pdv_sale_spec_000001',
  cashSessionId: 1,
  sellerId: 2,
  items: [{ productId: 1, variantId: 1, quantity: 1 }],
  payments: [{ method: 'CASH', amount: '100.00' }],
  expectedFingerprint: 'a'.repeat(64),
  expectedTotal: '79.90',
};

describe('PDV — validação da finalização na API', () => {
  it('aceita uma venda bem formada (o servidor recalcula tudo depois)', async () => {
    await expect(validate(FinalizeSaleDto, SALE)).resolves.toBeDefined();
    await expect(
      validate(FinalizeSaleDto, { ...SALE, payments: [{ method: 'CREDIT', amount: '79.90', installments: 12, confirmed: true, reference: 'NSU 1234' }] }),
    ).resolves.toBeDefined();
  });

  it('recusa valores monetários inválidos (casas extras, NaN, Infinity, notação científica, números)', async () => {
    for (const amount of ['0.105', '10.999', 'NaN', 'Infinity', '1e3', '-1.00', '1,00', '', 10, null]) {
      await expect(validate(FinalizeSaleDto, { ...SALE, payments: [{ method: 'CASH', amount }] }), String(amount)).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(validate(FinalizeSaleDto, { ...SALE, expectedTotal: '79.901' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('recusa forma desconhecida, parcelas fora de 1..12, confirmação não booleana e campos extras', async () => {
    const pay = (p: object) => validate(FinalizeSaleDto, { ...SALE, payments: [{ method: 'CREDIT', amount: '79.90', confirmed: true, ...p }] });
    await expect(pay({ method: 'BOLETO' })).rejects.toBeInstanceOf(BadRequestException);
    for (const installments of [0, 13, 2.5, '3']) await expect(pay({ installments }), String(installments)).rejects.toBeInstanceOf(BadRequestException);
    await expect(pay({ confirmed: 'true' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(pay({ cardNumber: '4111111111111111' })).rejects.toBeInstanceOf(BadRequestException);
    // Operator/cashier/totals never come from the client.
    for (const extra of [{ cashierId: 1 }, { operatorId: 1 }, { total: '1.00' }, { authorized: true }]) {
      await expect(validate(FinalizeSaleDto, { ...SALE, ...extra }), JSON.stringify(extra)).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('autorização: exige login e senha; nunca aceita um booleano "autorizado"', async () => {
    const base = { items: SALE.items, sellerId: 2, discount: { type: 'PERCENT', value: '10' }, login: 'gerente', password: 'segredo' };
    await expect(validate(AuthorizeDiscountDto, base)).resolves.toBeDefined();
    await expect(validate(AuthorizeDiscountDto, { ...base, password: undefined })).rejects.toBeInstanceOf(BadRequestException);
    await expect(validate(FinalizeSaleDto, { ...SALE, authorization: { id: 1, token: 'curto' } })).rejects.toBeInstanceOf(BadRequestException);
    await expect(validate(FinalizeSaleDto, { ...SALE, authorization: true })).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('PDV — vínculo da autorização', () => {
  const q = {
    lines: [{ key: 'p1|v1|k', quantity: 2, unitPrice: '50.00', lineTotal: '100.00' }],
    subtotal: '100.00',
    discount: { type: 'PERCENT' as const, value: '10', reason: null, amount: '10.00', requestedAmount: '10.00', percent: '10.00', requiredRole: null, error: null },
    discountTotal: '10.00',
    total: '90.00',
  };
  const fp = quoteFingerprint(q as never);

  it('a impressão digital muda com preço, quantidade, desconto ou justificativa', () => {
    expect(quoteFingerprint(q as never)).toBe(fp);
    expect(quoteFingerprint({ ...q, lines: [{ ...q.lines[0]!, unitPrice: '50.01' }] } as never)).not.toBe(fp);
    expect(quoteFingerprint({ ...q, lines: [{ ...q.lines[0]!, quantity: 3 }] } as never)).not.toBe(fp);
    expect(quoteFingerprint({ ...q, discount: { ...q.discount, value: '11' } } as never)).not.toBe(fp);
    expect(quoteFingerprint({ ...q, discount: { ...q.discount, reason: 'outra' } } as never)).not.toBe(fp);
  });

  it('o hash de aprovação vincula operador, vendedor e caixa', () => {
    const b = { operatorId: 1, sellerId: 2, cashSessionId: 3 };
    expect(approvalHash(fp, b)).toBe(approvalHash(fp, { ...b }));
    expect(approvalHash(fp, { ...b, operatorId: 9 })).not.toBe(approvalHash(fp, b));
    expect(approvalHash(fp, { ...b, sellerId: 9 })).not.toBe(approvalHash(fp, b));
    expect(approvalHash(fp, { ...b, cashSessionId: 9 })).not.toBe(approvalHash(fp, b));
  });
});

describe('PDV — tentativas de autorização', () => {
  const config = { loginRateLimit: { ttlMs: 60_000 } } as AppConfig;

  it('só falhas contam; bloqueia por login do autorizador e por operador, com 429 genérico', () => {
    const a = new PosAuthorizationAttempts(config);
    for (let i = 0; i < PosAuthorizationAttempts.PER_LOGIN; i++) {
      a.assertAllowed(1, 'gerente');
      a.fail(1, 'gerente');
    }
    let status = 0;
    try {
      a.assertAllowed(2, 'gerente'); // another operator: same authorizer login is blocked
    } catch (e) {
      status = (e as HttpException).getStatus();
      expect((e as HttpException).getResponse()).toMatchObject({ code: 'AUTHORIZATION_RATE_LIMITED' });
    }
    expect(status).toBe(429);
    expect(() => a.assertAllowed(1, 'dona')).not.toThrow(); // 5 < 10 per operator

    const b = new PosAuthorizationAttempts(config);
    for (let i = 0; i < PosAuthorizationAttempts.PER_OPERATOR; i++) b.fail(7, `login${i}`);
    expect(() => b.assertAllowed(7, 'qualquer')).toThrow(HttpException);
    expect(() => b.assertAllowed(8, 'qualquer')).not.toThrow();
  });

  /** The real service with a slow password check: how many passwords are really verified. */
  function slowService(valid: AuthenticatedUser | null = null) {
    const seen = { verified: 0, running: 0, peak: 0 };
    const auth = {
      verifyCredentials: async () => {
        seen.verified++;
        seen.peak = Math.max(seen.peak, ++seen.running);
        await new Promise((r) => setTimeout(r, 15));
        seen.running--;
        return valid && { ...valid, credentialsStamp: 1 };
      },
    };
    const attempts = new PosAuthorizationAttempts(config);
    // With valid credentials the flow stops at the first database use: not a credentials failure.
    const db = { run: <T>(fn: (tx: unknown) => Promise<T>) => (valid ? Promise.reject(new Error('banco indisponível')) : fn({})) };
    const svc = new PosAuthorizationService(db as never, auth as never, attempts, {} as never, {} as never);
    const send = (login: string, operatorId = 1) =>
      svc.authorize({ items: SALE.items, discount: { type: 'PERCENT', value: '10' }, sellerId: 2, login, password: 'x' } as never, { id: operatorId, name: 'Op', login: 'op', role: 'SELLER' }).then(
        () => 'OK',
        (e: unknown) => (e instanceof HttpException ? (e.getResponse() as { code: string }).code : 'ERRO'),
      );
    return { send, seen, attempts };
  }
  const tally = (codes: string[]) => codes.reduce<Record<string, number>>((n, c) => ({ ...n, [c]: (n[c] ?? 0) + 1 }), {});

  it('solicitações simultâneas não verificam mais senhas que o limite por login (inclusive com caixa e espaços diferentes)', async () => {
    const s = slowService();
    const codes = await Promise.all(Array.from({ length: 60 }, (_, i) => s.send(i % 2 ? 'gerente' : ' GERENTE ', 1 + (i % 12))));
    expect(tally(codes)).toEqual({ AUTHORIZATION_DENIED: 5, AUTHORIZATION_RATE_LIMITED: 55 });
    expect(s.seen).toMatchObject({ verified: 5, peak: 5 });
    expect(await s.send('gerente', 50)).toBe('AUTHORIZATION_RATE_LIMITED'); // the failures stay counted
  });

  it('solicitações simultâneas não passam do limite por operador ao variar o login', async () => {
    const s = slowService();
    const codes = await Promise.all(Array.from({ length: 40 }, (_, i) => s.send(`login${i}`)));
    expect(tally(codes)).toEqual({ AUTHORIZATION_DENIED: 10, AUTHORIZATION_RATE_LIMITED: 30 });
    expect(s.seen.verified).toBe(10);
    expect(await s.send('login0', 2)).toBe('AUTHORIZATION_DENIED'); // another operator is not affected
  });

  it('só falhas ficam contadas: credencial correta ou erro interno devolvem a vaga', async () => {
    const s = slowService({ id: 9, name: 'Gerente', login: 'gerente', role: 'MANAGER' });
    for (let i = 0; i < 20; i++) expect(await s.send('gerente')).toBe('ERRO');
    expect(s.seen.verified).toBe(20);
  });

  it('a vaga é devolvida uma única vez, e a falha expira com a janela', async () => {
    const a = new PosAuthorizationAttempts({ loginRateLimit: { ttlMs: 30 } } as AppConfig);
    const open = Array.from({ length: 5 }, () => a.begin(1, 'gerente'));
    expect(() => a.begin(2, 'gerente')).toThrow(HttpException);
    open[0]!.end();
    open[0]!.end();
    open[0]!.fail(); // already ended: ignored
    const again = a.begin(2, 'gerente');
    expect(() => a.begin(3, 'gerente')).toThrow(HttpException);
    for (const t of [...open.slice(1), again]) t.fail();
    expect(() => a.begin(3, 'gerente')).toThrow(HttpException);
    await new Promise((r) => setTimeout(r, 45));
    expect(() => a.begin(3, 'gerente')).not.toThrow();
  });
});

describe('PDV — referência recusada pelo banco', () => {
  const insert = (failure: object) => {
    const raw = { sql: () => ({ returnsRow: () => ({ build: () => ({}) }) }) };
    const tx = { raw, query: () => Promise.reject(Object.assign(new Error('failing row (E12345678202612240130abcDEF12345)'), failure)) };
    return new PosSalesRepository().insertPayment(tx as never, { externalId: 'E12345678202612240130abcDEF12345' } as never).then(() => null, (e: unknown) => e);
  };

  it('vira 400 definitivo, sem carregar o erro original nem o identificador (nada disso chega ao log)', async () => {
    const e = await insert({ sqlState: '23514', constraint: 'payment_external_id_valid_f04f1317' });
    expect(e).toBeInstanceOf(BadRequestException);
    expect((e as BadRequestException).getResponse()).toMatchObject({ code: 'INVALID_REFERENCE' });
    expect((e as Error).cause).toBeUndefined();
    expect(JSON.stringify((e as BadRequestException).getResponse()) + String((e as Error).stack)).not.toContain('E12345678');
  });

  it('outras falhas do banco continuam sendo erro interno', async () => {
    expect(await insert({ sqlState: '23514', constraint: 'payment_amount_positive_00000000' })).not.toBeInstanceOf(BadRequestException);
  });
});

describe('PDV — filtros do histórico de vendas', () => {
  const list = (q: object) => pipe.transform(q, { type: 'query', metatype: ListSalesQuery, data: '' }) as Promise<ListSalesQuery>;

  it('aceita datas reais e ids até o limite de int4', async () => {
    await expect(list({ from: '2024-02-29', to: '2026-12-31', sellerId: '2147483647', operatorId: '1' })).resolves.toMatchObject({ sellerId: 2147483647, operatorId: 1 });
    await expect(list({})).resolves.toBeDefined();
  });

  it('recusa com 400 datas inexistentes e ids fora do limite (nunca chegam ao banco)', async () => {
    for (const day of ['2026-02-31', '2025-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '0000-01-01', '2026-1-1', '24/12/2026', '2026-12-24T00:00:00Z', '', ['2026-12-24']]) {
      await expect(list({ from: day }), `from ${String(day)}`).rejects.toBeInstanceOf(BadRequestException);
      await expect(list({ to: day }), `to ${String(day)}`).rejects.toBeInstanceOf(BadRequestException);
    }
    for (const id of ['2147483648', '99999999999', '1e30', 'Infinity', '0', '-1', '1.5', 'abc', '']) {
      await expect(list({ sellerId: id }), `sellerId ${id}`).rejects.toBeInstanceOf(BadRequestException);
      await expect(list({ operatorId: id }), `operatorId ${id}`).rejects.toBeInstanceOf(BadRequestException);
    }
  });
});

describe('PDV — recuperação da tentativa após F5 (GET /pos/sale-attempts/:key)', () => {
  type Doc = { id: number; operator: { id: number; name: string }; payments: { changeAmount: string; method: string; amount: string; installments: number; receivedAmount: string | null }[]; customerPhone: string | null; total: string };
  const operator: AuthenticatedUser = { id: 7, name: 'Operador', login: 'op', role: 'SELLER' };
  const KEY = `pdv_${'a'.repeat(32)}`;
  function service(state: { running?: boolean; order?: { id: number; channel: string; requestHash: string } | null; doc?: Doc | null }) {
    const calls: string[] = [];
    const repo = {
      tryLockAttempt: async () => (calls.push('try'), !state.running),
      findByKey: async () => (calls.push('find'), state.order ?? null),
      sale: async () => (calls.push('sale'), state.doc ?? null),
    };
    // Any write would need these: the lookup must never reach them.
    const forbidden = new Proxy({}, { get: (_t, p) => { throw new Error(`lookup must not use ${String(p)}`); } });
    const db = { run: <T>(fn: (tx: unknown) => Promise<T>) => fn({}) };
    const svc = new PosSalesService(db as never, repo as never, forbidden as never, forbidden as never, forbidden as never, forbidden as never);
    return { svc, calls };
  }
  const doc = (operatorId: number): Doc => ({
    id: 41,
    operator: { id: operatorId, name: 'Operador' },
    payments: [{ method: 'CASH', amount: '80.00', receivedAmount: '100.00', changeAmount: '20.00', installments: 1 }],
    customerPhone: '71999998888',
    total: '80.00',
  });

  it('em andamento: nunca é confundida com venda inexistente (lock da tentativa ocupado)', async () => {
    const { svc, calls } = service({ running: true, order: { id: 41, channel: 'PDV', requestHash: 'x' }, doc: doc(7) });
    expect(await svc.attempt(KEY, operator)).toMatchObject({ status: 'IN_PROGRESS' });
    expect(calls).toEqual(['try']); // decided before reading anything
  });

  it('concluída: devolve a venda e o troco ao próprio operador (mesmo com o caixa já fechado)', async () => {
    const { svc } = service({ order: { id: 41, channel: 'PDV', requestHash: 'x' }, doc: doc(7) });
    const r = await svc.attempt(KEY, operator);
    expect(r).toMatchObject({ status: 'COMPLETED', change: '20.00', sale: { id: 41, number: 41, customerPhone: null } });
  });

  it('inexistente: só quando nenhuma finalização com a chave está em andamento', async () => {
    const { svc, calls } = service({ order: null });
    expect(await svc.attempt(KEY, operator)).toMatchObject({ status: 'NOT_FOUND' });
    expect(calls).toEqual(['try', 'find']);
  });

  it('outro operador, outro canal ou chave malformada: recusa sem revelar a venda', async () => {
    await expect(service({ order: { id: 41, channel: 'PDV', requestHash: 'x' }, doc: doc(8) }).svc.attempt(KEY, operator)).rejects.toMatchObject({ response: { code: 'SALE_ATTEMPT_FORBIDDEN' } });
    await expect(service({ order: { id: 41, channel: 'SITE', requestHash: 'x' } }).svc.attempt(KEY, operator)).rejects.toMatchObject({ response: { code: 'SALE_ATTEMPT_FORBIDDEN' } });
    const bad = service({});
    await expect(bad.svc.attempt('../../x', operator)).rejects.toBeInstanceOf(BadRequestException);
    expect(bad.calls).toEqual([]);
  });
});

describe('PDV — credenciais do autorizador', () => {
  const record = { id: 3, name: 'Gerente', login: 'gerente', role: 'MANAGER' as const, active: true, passwordHash: 'h', sessionStamp: 1000 };
  function auth(current: typeof record | null) {
    const users = { findByLogin: async () => record, findById: async () => current };
    const passwords = { verify: async () => true, dummyHash: async () => 'd' };
    return new AuthService(users as never, passwords as never, {} as never);
  }

  it('a verificação nunca devolve o hash e expõe só o carimbo para conferência posterior', async () => {
    const v = await auth(record).verifyCredentials('Gerente', 'x');
    expect(v).toEqual({ id: 3, name: 'Gerente', login: 'gerente', role: 'MANAGER', credentialsStamp: 1000 });
    expect(v).not.toHaveProperty('passwordHash');
  });

  it('troca de senha/perfil, logout ou desativação depois da verificação invalidam o carimbo', async () => {
    expect(await auth(record).credentialsUnchanged(3, 1000)).toBe(true);
    expect(await auth({ ...record, sessionStamp: 1001 }).credentialsUnchanged(3, 1000)).toBe(false);
    expect(await auth({ ...record, active: false }).credentialsUnchanged(3, 1000)).toBe(false);
    expect(await auth(null).credentialsUnchanged(3, 1000)).toBe(false);
  });
});

describe('PDV — consulta que chega antes do advisory lock da finalização original', () => {
  it('requisição recebida e ainda à espera de conexão: IN_PROGRESS sem tocar no banco; depois da resposta, o banco decide', async () => {
    const operator: AuthenticatedUser = { id: 7, name: 'Operador', login: 'op', role: 'SELLER' };
    const key = `pdv_${'b'.repeat(32)}`;
    let release!: (e: Error) => void;
    const queued = new Promise<never>((_r, reject) => (release = reject));
    const dbCalls: string[] = [];
    const db = {
      run: (fn: (tx: unknown) => Promise<unknown>) => {
        dbCalls.push('run');
        // First call: the finalization, stuck waiting for the pool. Later calls: the lookup.
        return dbCalls.length === 1 ? queued : fn({});
      },
    };
    const repo = { tryLockAttempt: async () => true, findByKey: async () => null };
    const svc = new PosSalesService(db as never, repo as never, {} as never, {} as never, {} as never, {} as never);
    const sale = svc.finalize(
      {
        idempotencyKey: key,
        cashSessionId: 1,
        sellerId: 7,
        items: [{ productId: 1, variantId: 1, quantity: 1 }],
        payments: [{ method: 'CASH', amount: '10.00' }],
        expectedFingerprint: 'a'.repeat(64),
        expectedTotal: '10.00',
      } as never,
      operator,
    );
    expect(await svc.attempt(key, operator)).toMatchObject({ status: 'IN_PROGRESS' });
    expect(dbCalls).toEqual(['run']); // answered from the in-flight registry
    release(new Error('pool closed'));
    await expect(sale).rejects.toThrow('pool closed');
    expect(await svc.attempt(key, operator)).toMatchObject({ status: 'NOT_FOUND' });
  });
});

describe('PDV — finalização com autorizador alterado (regra AUTHORIZATION_INVALID, sem banco)', () => {
  const seller: AuthenticatedUser = { id: 7, name: 'Vendedor', login: 'vend', role: 'SELLER' };
  const input = { items: [{ productId: 1, variantId: 1, quantity: 1 }], discount: { type: 'PERCENT' as const, value: '10' } };
  const binding = { operatorId: 7, sellerId: 7, cashSessionId: 1 };
  const token = 't'.repeat(43);
  const cart = new PosCartService({
    products: async () => [{ id: 1, type: 'SIMPLE', name: 'Blusa', salePrice: '100.00', promotionalPrice: null, active: true, imageUrl: null }],
    components: async () => [],
    variants: async () => [{ id: 1, productId: 1, sku: 'B1', color: 'Preto', size: 'M', active: true, available: 5 }],
  } as never);

  /** `rows`: what each read of the authorization sees (before and after the authorizer row is locked). */
  async function finalize(rows: Partial<AuthorizationRow>[], reviewedAs: 'MANAGER' | 'SELLER' = 'MANAGER') {
    const approved = (await cart.evaluate({} as never, input, seller, 'MANAGER')).quote;
    const reviewed = (await cart.evaluate({} as never, input, seller, reviewedAs)).quote;
    const base: AuthorizationRow = {
      id: 5,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      operatorId: 7,
      authorizerId: 3,
      authorizerName: 'Gerente',
      authorizerRole: 'MANAGER',
      authorizerActive: true,
      authorizerCurrentRole: 'MANAGER',
      sellerId: 7,
      cashSessionId: 1,
      approvalHash: approvalHash(approved.fingerprint, binding),
      expiresAt: '2026-01-01T00:02:00.000Z',
      expired: false,
      usedAt: null,
      authorizerChanged: false,
    };
    const authorizations = new PosAuthorizationService({} as never, {} as never, {} as never, cart, {} as never);
    let reads = 0;
    Object.assign(authorizations, { read: async () => ({ ...base, ...rows[Math.min(reads++, rows.length - 1)] }) });
    const users = [{ id: 7, name: 'Vendedor', role: 'SELLER', active: true }, { id: 3, name: 'Gerente', role: 'MANAGER', active: true }];
    const repo = {
      lockAttempt: async () => undefined,
      findByKey: async () => null,
      lockSession: async () => ({ id: 1, status: 'OPEN', openingAmount: '100.00' }),
      lockUsers: async (_tx: unknown, ids: number[]) => new Map(users.filter((x) => ids.includes(x.id)).map((x) => [x.id, x])),
      sessionTotals: async () => ({ supplies: '0.00', withdrawals: '0.00', sales: '0.00' }),
      insertOrder: async () => {
        throw new Error('chegou à gravação');
      },
    };
    const db = { run: <T>(fn: (tx: unknown) => Promise<T>) => fn({}) };
    const svc = new PosSalesService(db as never, repo as never, cart, authorizations, { sweepAndLock: async () => new Map() } as never, {} as never);
    const dto = {
      ...input,
      idempotencyKey: `pdv_${'c'.repeat(32)}`,
      cashSessionId: 1,
      sellerId: 7,
      authorization: { id: 5, token },
      payments: [{ method: 'CASH', amount: '90.00' }],
      expectedFingerprint: reviewed.fingerprint,
      expectedTotal: reviewed.total,
    };
    return svc.finalize(dto as never, seller).then(
      () => 'OK',
      (e: { response?: { code?: string }; message: string }) => e.response?.code ?? e.message,
    );
  }

  it('senha, perfil, desativação e logout: recusa antes de gravar; sem alteração, segue até a gravação', async () => {
    expect(await finalize([{}])).toBe('chegou à gravação');
    expect(await finalize([{ authorizerChanged: true }]), 'senha / logout').toBe('AUTHORIZATION_INVALID');
    expect(await finalize([{ authorizerCurrentRole: 'SELLER', authorizerChanged: true }]), 'perfil').toBe('AUTHORIZATION_INVALID');
    expect(await finalize([{ authorizerActive: false, authorizerChanged: true }]), 'desativação').toBe('AUTHORIZATION_INVALID');
  });

  it('alteração confirmada entre a primeira conferência e os bloqueios também é vista', async () => {
    expect(await finalize([{}, { authorizerChanged: true }])).toBe('AUTHORIZATION_INVALID');
  });

  it('carrinho conferido sem a autorização tem o total cheio: o pagamento de 90,00 é insuficiente antes de qualquer consulta', async () => {
    expect(await finalize([{ authorizerChanged: true }], 'SELLER')).toBe('INSUFFICIENT_PAYMENT');
  });
});
