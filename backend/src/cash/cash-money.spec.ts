import { BadRequestException, type ArgumentMetadata, type PipeTransform } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { describe, expect, it } from 'vitest';
import { configureApp } from '../app.setup.js';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CatalogDb } from '../catalog/shared/catalog-db.js';
import type { Tx } from '../prisma/db-types.js';
import { CashMovementDto, CloseCashDto, OpenCashDto } from './cash.dto.js';
import type { CashRepository } from './cash.repository.js';
import { CashService } from './cash.service.js';

/**
 * Money precision of the cash module, BEFORE anything reaches PostgreSQL
 * (numeric(12,2) would silently round 0.105 → 0.11):
 *  1. the HTTP layer — the very ValidationPipe registered by configureApp — refuses
 *     any amount that is not a plain decimal string with up to two decimals;
 *  2. the service refuses it again before opening a transaction (defense in depth)
 *     and stores valid amounts exactly, normalized to two decimals.
 */

/** The global pipe exactly as the application registers it (no copy of its options). */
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
const KEY = 'cash_money_spec_0001';
const body = (metatype: ArgumentMetadata['metatype']): ArgumentMetadata => ({ type: 'body', metatype, data: '' });
const validate = (dto: ArgumentMetadata['metatype'], value: object) => pipe.transform(value, body(dto)) as Promise<Record<string, unknown>>;

/** The examples of the sprint plus other shapes a client could send. */
const INVALID: unknown[] = [
  '0.105', '10.999', '1.001', '-0.01', 'NaN', 'Infinity', '-Infinity', '1e3', '1E3',
  '', ' ', ' 1', '1 ', '1,50', '1.', '.5', '+1', '0x10', '1_000', '12345678901', '99999999999.99',
  0.105, 10.999, 1.001, -0.01, Number.NaN, Number.POSITIVE_INFINITY, 1e3, 10, null, true, ['1.00'], { v: '1.00' },
];
const VALID: [input: string, stored: string][] = [
  ['0', '0.00'], ['0.00', '0.00'], ['0.01', '0.01'], ['10', '10.00'], ['10.5', '10.50'], ['10.50', '10.50'],
  ['0.10', '0.10'], ['199.99', '199.99'], ['0001.20', '1.20'], ['9999999999.99', '9999999999.99'],
];

const FIELDS = [
  { op: 'abertura', dto: OpenCashDto, field: 'openingAmount', extra: {} },
  { op: 'suprimento/sangria', dto: CashMovementDto, field: 'amount', extra: { reason: 'Troco' } },
  { op: 'fechamento', dto: CloseCashDto, field: 'countedAmount', extra: {} },
] as const;

describe('caixa: precisão monetária na API (ValidationPipe da aplicação)', () => {
  for (const f of FIELDS) {
    it(`${f.op}: recusa ${f.field} fora do formato de até duas casas decimais`, async () => {
      for (const v of INVALID) {
        await expect(validate(f.dto, { idempotencyKey: KEY, ...f.extra, [f.field]: v }), `${f.field}=${JSON.stringify(v)}`).rejects.toBeInstanceOf(BadRequestException);
      }
      // Missing field, too.
      await expect(validate(f.dto, { idempotencyKey: KEY, ...f.extra })).rejects.toBeInstanceOf(BadRequestException);
    });

    it(`${f.op}: aceita ${f.field} válido sem alterar o texto enviado`, async () => {
      for (const [v] of VALID) {
        const out = await validate(f.dto, { idempotencyKey: KEY, ...f.extra, [f.field]: v });
        expect(out[f.field], v).toBe(v);
      }
    });
  }
});

// ------------------------------------------------------------------ service layer

class NoDb extends CatalogDb {
  touched = 0;
  constructor(private readonly tx: unknown = {}) {
    super();
  }
  run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    this.touched++;
    return fn(this.tx as Tx);
  }
}

const STOP = new Error('captured');
const manager: AuthenticatedUser = { id: 1, name: 'Gerente', login: 'gerente', role: 'MANAGER' };
const seller: AuthenticatedUser = { id: 2, name: 'Vendedor', login: 'vendedor', role: 'SELLER' };

/** Repository that records the value the service would write, then stops before any SQL. */
function capturingRepo(session: { openingAmount: string; supplies?: string; withdrawals?: string; sales?: string } = { openingAmount: '0.00' }) {
  const written: Record<string, string> = {};
  const repo = {
    findByOpenKey: async () => null,
    findMovementByKey: async () => null,
    lockSession: async () => ({ id: 7, status: 'OPEN', openingAmount: session.openingAmount, closingKey: null, closingHash: null }),
    totals: async () => ({ supplies: session.supplies ?? '0.00', withdrawals: session.withdrawals ?? '0.00', sales: session.sales ?? '0.00' }),
    insertSession: async (_tx: unknown, v: { openingAmount: string }) => {
      written['openingAmount'] = v.openingAmount;
      throw STOP;
    },
    insertMovement: async (_tx: unknown, v: { amount: string }) => {
      written['amount'] = v.amount;
      throw STOP;
    },
    close: async (_tx: unknown, _sessionId: number, v: { countedAmount: string; expectedAmount: string; difference: string; suppliesTotal: string; withdrawalsTotal: string }) => {
      Object.assign(written, v);
      throw STOP;
    },
  };
  return { repo: repo as unknown as CashRepository, written };
}

describe('caixa: precisão monetária no serviço (antes do PostgreSQL)', () => {
  const invalidStrings = INVALID.filter((v): v is string => typeof v === 'string');

  it('valores inválidos são recusados antes de abrir qualquer transação', async () => {
    for (const v of invalidStrings) {
      const db = new NoDb();
      const { repo } = capturingRepo();
      const svc = new CashService(db, repo);
      expect(() => svc.open({ idempotencyKey: KEY, openingAmount: v }, manager), `open ${v}`).toThrow();
      expect(() => svc.supply(7, { idempotencyKey: KEY, amount: v, reason: 'Troco' }, manager), `supply ${v}`).toThrow();
      expect(() => svc.withdraw(7, { idempotencyKey: KEY, amount: v, reason: 'Sangria' }, manager), `withdraw ${v}`).toThrow();
      expect(() => svc.close(7, { idempotencyKey: KEY, countedAmount: v, note: 'Conferência' }, manager), `close ${v}`).toThrow();
      expect(db.touched, v).toBe(0);
    }
  });

  it('suprimento e sangria: zero é recusado (AMOUNT_NOT_POSITIVE) antes do banco; abertura e contagem aceitam zero', async () => {
    for (const zero of ['0', '0.0', '0.00']) {
      const db = new NoDb();
      const svc = new CashService(db, capturingRepo().repo);
      for (const call of [() => svc.supply(7, { idempotencyKey: KEY, amount: zero, reason: 'Troco' }, manager), () => svc.withdraw(7, { idempotencyKey: KEY, amount: zero, reason: 'Sangria' }, manager)]) {
        try {
          void call(); // throws synchronously, before any transaction
          expect.unreachable(`zero aceito: ${zero}`);
        } catch (e) {
          expect((e as BadRequestException).getResponse()).toMatchObject({ code: 'AMOUNT_NOT_POSITIVE' });
        }
      }
      expect(db.touched).toBe(0);
    }
    const open = capturingRepo();
    await expect(new CashService(new NoDb(), open.repo).open({ idempotencyKey: KEY, openingAmount: '0' }, manager)).rejects.toBe(STOP);
    expect(open.written['openingAmount']).toBe('0.00');
    const close = capturingRepo({ openingAmount: '0.00' });
    await expect(new CashService(new NoDb(), close.repo).close(7, { idempotencyKey: KEY, countedAmount: '0' }, manager)).rejects.toBe(STOP);
    expect(close.written).toMatchObject({ countedAmount: '0.00', expectedAmount: '0.00', difference: '0.00' });
  });

  it('valores válidos chegam ao repositório exatos, com duas casas, em todas as operações', async () => {
    for (const [input, stored] of VALID) {
      const o = capturingRepo();
      await expect(new CashService(new NoDb(), o.repo).open({ idempotencyKey: KEY, openingAmount: input }, manager)).rejects.toBe(STOP);
      expect(o.written['openingAmount'], `open ${input}`).toBe(stored);
      if (stored === '0.00') continue; // movements must be positive (covered above)
      const s = capturingRepo();
      await expect(new CashService(new NoDb(), s.repo).supply(7, { idempotencyKey: KEY, amount: input, reason: 'Troco' }, manager)).rejects.toBe(STOP);
      expect(s.written['amount'], `supply ${input}`).toBe(stored);
      const w = capturingRepo({ openingAmount: '9999999999.99' });
      await expect(new CashService(new NoDb(), w.repo).withdraw(7, { idempotencyKey: KEY, amount: input, reason: 'Sangria' }, manager)).rejects.toBe(STOP);
      expect(w.written['amount'], `withdraw ${input}`).toBe(stored);
    }
  });

  it('fechamento: contas exatas em centavos (sem arredondamento binário) e cego exige nota antes do banco', async () => {
    const c = capturingRepo({ openingAmount: '100.10', supplies: '0.20', withdrawals: '0.30' });
    await expect(new CashService(new NoDb(), c.repo).close(7, { idempotencyKey: KEY, countedAmount: '99.99', note: 'Conferência' }, manager)).rejects.toBe(STOP);
    expect(c.written).toMatchObject({ suppliesTotal: '0.20', withdrawalsTotal: '0.30', expectedAmount: '100.00', countedAmount: '99.99', difference: '-0.01' });
    const db = new NoDb();
    expect(() => new CashService(db, capturingRepo().repo).close(7, { idempotencyKey: KEY, countedAmount: '10.00' }, seller)).toThrow(BadRequestException);
    expect(db.touched).toBe(0);
  });

  it('sangria acima do saldo esperado é recusada (INSUFFICIENT_CASH) sem gravar', async () => {
    const w = capturingRepo({ openingAmount: '10.00', supplies: '0.00', withdrawals: '9.99' });
    await expect(new CashService(new NoDb(), w.repo).withdraw(7, { idempotencyKey: KEY, amount: '0.02', reason: 'Sangria' }, manager)).rejects.toMatchObject({ response: { code: 'INSUFFICIENT_CASH' } });
    expect(w.written['amount']).toBeUndefined();
    await expect(new CashService(new NoDb(), w.repo).withdraw(7, { idempotencyKey: KEY, amount: '0.01', reason: 'Sangria' }, manager)).rejects.toBe(STOP);
    expect(w.written['amount']).toBe('0.01');
  });

  it('vendas em dinheiro (líquidas) entram no saldo esperado da sangria e do fechamento', async () => {
    const w = capturingRepo({ openingAmount: '10.00', sales: '79.90' });
    await expect(new CashService(new NoDb(), w.repo).withdraw(7, { idempotencyKey: KEY, amount: '89.91', reason: 'Sangria' }, manager)).rejects.toMatchObject({ response: { code: 'INSUFFICIENT_CASH' } });
    await expect(new CashService(new NoDb(), w.repo).withdraw(7, { idempotencyKey: KEY, amount: '89.90', reason: 'Sangria' }, manager)).rejects.toBe(STOP);
    const c = capturingRepo({ openingAmount: '10.00', supplies: '5.00', withdrawals: '2.00', sales: '79.90' });
    await expect(new CashService(new NoDb(), c.repo).close(7, { idempotencyKey: KEY, countedAmount: '92.90' }, manager)).rejects.toBe(STOP);
    expect(c.written).toMatchObject({ cashSalesTotal: '79.90', expectedAmount: '92.90', difference: '0.00' });
  });
});
