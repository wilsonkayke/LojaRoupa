import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cents, money, normalizeReference, PaymentRuleError, PIX_END_TO_END_ID, planPayments, splitInstallments, type PaymentInput } from './pos-payments.js';

const plan = (total: string, ...p: PaymentInput[]) => planPayments(cents(total), p);
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return null;
};

describe('PDV — pagamentos', () => {
  it('dinheiro exato e com troco: só o líquido entra na gaveta', () => {
    expect(plan('79.90', { method: 'CASH', amount: '79.90' })).toMatchObject({ cashNetCents: 7990n, changeCents: 0n, paidCents: 7990n });
    const p = plan('79.90', { method: 'CASH', amount: '100.00' });
    expect(p).toMatchObject({ cashNetCents: 7990n, changeCents: 2010n });
    expect(p.lines[0]).toMatchObject({ method: 'CASH', amountCents: 7990n, receivedCents: 10000n, changeCents: 2010n });
    expect(code(() => plan('79.90', { method: 'CASH', amount: '79.89' }))).toBe('INSUFFICIENT_PAYMENT');
  });

  it('Pix exige confirmação explícita e não gera troco', () => {
    expect(plan('50.00', { method: 'PIX', amount: '50.00', confirmed: true }).cashNetCents).toBe(0n);
    expect(code(() => plan('50.00', { method: 'PIX', amount: '50.00' }))).toBe('PAYMENT_NOT_CONFIRMED');
    expect(code(() => plan('50.00', { method: 'PIX', amount: '50.00', confirmed: 'true' as unknown as boolean }))).toBe('PAYMENT_NOT_CONFIRMED');
    expect(code(() => plan('50.00', { method: 'PIX', amount: '60.00', confirmed: true }))).toBe('ELECTRONIC_EXCEEDS_TOTAL');
  });

  it('débito sem parcelamento; crédito de 1 a 12 parcelas inteiras', () => {
    expect(plan('30.00', { method: 'DEBIT', amount: '30.00', confirmed: true }).lines[0]!.installments).toBe(1);
    expect(code(() => plan('30.00', { method: 'DEBIT', amount: '30.00', confirmed: true, installments: 2 }))).toBe('INVALID_INSTALLMENTS');
    for (let n = 1; n <= 12; n++) {
      const l = plan('100.00', { method: 'CREDIT', amount: '100.00', confirmed: true, installments: n }).lines[0]!;
      expect(l.installmentCents).toHaveLength(n);
      expect(l.installmentCents.reduce((s, x) => s + x, 0n)).toBe(10000n);
    }
    for (const n of [0, 13, 2.5, -1]) expect(code(() => plan('100.00', { method: 'CREDIT', amount: '100.00', confirmed: true, installments: n }))).toBe('INVALID_INSTALLMENTS');
  });

  it('parcelas com centavos indivisíveis: determinístico, soma exata, nenhuma zero', () => {
    expect(splitInstallments(10000n, 3)).toEqual([3334n, 3333n, 3333n]);
    expect(splitInstallments(1001n, 4)).toEqual([251n, 250n, 250n, 250n]);
    expect(splitInstallments(12n, 12)).toEqual(Array(12).fill(1n));
    expect(code(() => splitInstallments(11n, 12))).toBe('INSTALLMENT_TOO_SMALL');
  });

  it('pagamentos mistos: cada modalidade uma vez, soma exata, troco só do dinheiro', () => {
    expect(plan('200.00', { method: 'CASH', amount: '50.00' }, { method: 'PIX', amount: '150.00', confirmed: true })).toMatchObject({ cashNetCents: 5000n, electronicCents: 15000n, changeCents: 0n });
    const card = plan('300.00', { method: 'DEBIT', amount: '100.00', confirmed: true }, { method: 'CREDIT', amount: '200.00', confirmed: true, installments: 4 });
    expect(card.lines.find((l) => l.method === 'CREDIT')!.installmentCents).toEqual([5000n, 5000n, 5000n, 5000n]);
    expect(
      plan('250.00', { method: 'PIX', amount: '50.00', confirmed: true }, { method: 'DEBIT', amount: '100.00', confirmed: true }, { method: 'CASH', amount: '100.00' }).paidCents,
    ).toBe(25000n);
    // Total 150: Pix 100 + dinheiro 100 → dinheiro líquido 50, troco 50, gaveta +50.
    const mixed = plan('150.00', { method: 'PIX', amount: '100.00', confirmed: true }, { method: 'CASH', amount: '100.00' });
    expect(mixed).toMatchObject({ cashNetCents: 5000n, changeCents: 5000n, electronicCents: 10000n, paidCents: 15000n });
    expect(code(() => plan('10.00', { method: 'PIX', amount: '5.00', confirmed: true }, { method: 'PIX', amount: '5.00', confirmed: true }))).toBe('PAYMENT_DUPLICATE_METHOD');
    expect(code(() => plan('10.00', { method: 'PIX', amount: '10.00', confirmed: true }, { method: 'CASH', amount: '5.00' }))).toBe('CASH_NOT_NEEDED');
    expect(code(() => plan('10.00', { method: 'PIX', amount: '4.00', confirmed: true }))).toBe('INSUFFICIENT_PAYMENT');
    expect(code(() => plan('10.00', { method: 'DEBIT', amount: '6.00', confirmed: true }, { method: 'CREDIT', amount: '6.00', confirmed: true }))).toBe('ELECTRONIC_EXCEEDS_TOTAL');
  });

  it('valores inválidos: casas extras, negativos, NaN, Infinity, notação científica, zero', () => {
    for (const v of ['10.999', '-1.00', 'NaN', 'Infinity', '1e3', '10,00', '', ' 10', '0x10']) expect(code(() => plan('10.00', { method: 'CASH', amount: v }))).toBe('PAYMENT_INVALID');
    expect(code(() => plan('10.00', { method: 'PIX', amount: '0.00', confirmed: true }))).toBe('PAYMENT_INVALID');
    expect(code(() => plan('10.00', { method: 'BOLETO' as never, amount: '10.00' }))).toBe('PAYMENT_INVALID');
    expect(money(cents('0.10') + cents('0.20'))).toBe('0.30');
  });

  it('total zero (desconto integral): nenhum pagamento; total positivo exige pagamento', () => {
    expect(plan('0.00')).toMatchObject({ lines: [], paidCents: 0n, cashNetCents: 0n });
    expect(code(() => plan('0.00', { method: 'CASH', amount: '0.01' }))).toBe('PAYMENT_NOT_ALLOWED');
    expect(code(() => plan('1.00'))).toBe('PAYMENT_REQUIRED');
  });

  it('referência opcional sem dado de cartão', () => {
    expect(normalizeReference('  NSU 123456 ')).toBe('NSU 123456');
    expect(normalizeReference('   ')).toBeNull();
    expect(code(() => normalizeReference('4111 1111 1111 1111'))).toBe('INVALID_REFERENCE');
    expect(code(() => normalizeReference('x'.repeat(61)))).toBe('INVALID_REFERENCE');
    expect(code(() => plan('5.00', { method: 'CASH', amount: '5.00', reference: 'abc' }))).toBe('INVALID_REFERENCE');
  });
});

/** Synthetic identifiers (no real transaction). Valid by the Central Bank layout. */
const E2E_OK = [
  'E12345678202612240130abcDEF12345',
  'E0000000020261224013012345678901', // digits only
  'EA1B2C3D4202612240130ABCdef00000', // agent with letters: [0-9A-Z]{8}
  'E12345678202402292359aZ09aZ09aZ0', // Feb 29 of a leap year
];
const E2E_BAD: [string, string][] = [
  ['31 caracteres', 'E12345678202612240130abcDEF1234'],
  ['33 caracteres', 'E12345678202612240130abcDEF123456'],
  ['mês 13', 'E12345678202613240130abcDEF12345'],
  ['mês 00', 'E12345678202600240130abcDEF12345'],
  ['dia 31 em abril', 'E12345678202604310130abcDEF12345'],
  ['30 de fevereiro', 'E12345678202602300130abcDEF12345'],
  ['29/02 fora de ano bissexto', 'E12345678202602290130abcDEF12345'],
  ['hora 24', 'E12345678202612242400abcDEF12345'],
  ['minuto 60', 'E12345678202612240160abcDEF12345'],
  ['ano 2019', 'E12345678201912240130abcDEF12345'],
  ['e minúsculo', 'e12345678202612240130abcDEF12345'],
  ['outra letra inicial', 'D12345678202612240130abcDEF12345'],
  ['símbolo no sequencial', 'E12345678202612240130abc-EF12345'],
  ['acento no sequencial', 'E12345678202612240130abcçEF12345'],
  ['texto depois', 'E12345678202612240130abcDEF12345 loja'],
];
const CARDS = ['4111111111111111', '4111 1111 1111 1111', '4111-1111-1111-1111', '5555.5555.5555.4444', '378282246310005', 'E4111111111111111', 'cartao 4111111111111111', '4111/1111/1111/1111'];

describe('PDV — identificador do Pix (EndToEndId)', () => {
  const reason = (v: string, m: 'PIX' | 'DEBIT' | 'CREDIT') => {
    try {
      normalizeReference(v, m);
    } catch (e) {
      expect((e as PaymentRuleError).code).toBe('INVALID_REFERENCE');
      return (e as Error).message;
    }
    return null;
  };

  it('aceita o identificador completo só em Pix, sem alterar maiúsculas; espaços de cópia são removidos', () => {
    for (const v of E2E_OK) {
      expect(normalizeReference(v, 'PIX')).toBe(v);
      expect(normalizeReference(`  ${v.slice(0, 9)} ${v.slice(9, 21)}\n${v.slice(21)} `, 'PIX')).toBe(v);
      for (const m of ['DEBIT', 'CREDIT'] as const) expect(reason(v, m), `${m} ${v}`).toMatch(/somente no pagamento em Pix/);
    }
  });

  it('recusa comprimento, data, hora e caracteres inválidos, sem repetir o valor na mensagem', () => {
    for (const [why, v] of E2E_BAD) {
      expect(PIX_END_TO_END_ID.test(v), why).toBe(false);
      const message = reason(v, 'PIX');
      expect(message, why).not.toBeNull();
      expect(message, why).not.toContain(v);
    }
  });

  it('número de cartão continua recusado em todas as formas, inclusive no Pix e disfarçado com E', () => {
    for (const v of CARDS) for (const m of ['PIX', 'DEBIT', 'CREDIT'] as const) expect(reason(v, m), `${m} ${v}`).toMatch(/cartão/);
  });

  it('referências curtas e TxId sem sequência longa de dígitos continuam aceitos como antes', () => {
    for (const v of ['E2E123', 'NSU 123456', 'loja #12', 'AUT/998877', 'E12345678', '123456789012', 'Eabcdef1234567890abcdef123456789']) expect(normalizeReference(v, 'PIX')).toBe(v);
    expect(normalizeReference('  ', 'PIX')).toBeNull();
    expect(normalizeReference(undefined, 'PIX')).toBeNull();
  });

  it('a referência não substitui a confirmação do recebimento; misto grava cada uma na sua forma', () => {
    const pix = { method: 'PIX' as const, amount: '6.00', reference: E2E_OK[0]! };
    expect(code(() => plan('6.00', pix))).toBe('PAYMENT_NOT_CONFIRMED');
    const mixed = plan('10.00', { ...pix, confirmed: true }, { method: 'DEBIT', amount: '1.00', confirmed: true, reference: 'NSU 1' }, { method: 'CASH', amount: '5.00' });
    expect(mixed.lines.map((l) => [l.method, l.reference])).toEqual([['CASH', null], ['PIX', E2E_OK[0]], ['DEBIT', 'NSU 1']]);
    expect(mixed.changeCents).toBe(200n);
  });

  it('API, banco e PDV usam exatamente a mesma expressão', () => {
    for (const f of ['src/prisma/contract.prisma', '../frontend/src/lib/pos-payments.ts']) {
      expect(readFileSync(resolve(process.cwd(), f), 'utf8'), f).toContain(PIX_END_TO_END_ID.source);
    }
  });
});

describe('PDV — pagamentos nos limites de Numeric(12, 2)', () => {
  const MAX = 999_999_999_999n;
  it('total máximo pago em dinheiro (recebido máximo, troco zero) e misto no limite', () => {
    expect(planPayments(MAX, [{ method: 'CASH', amount: '9999999999.99' }])).toMatchObject({ cashNetCents: MAX, changeCents: 0n, paidCents: MAX });
    const mixed = planPayments(MAX, [{ method: 'PIX', amount: '9999999999.98', confirmed: true }, { method: 'CASH', amount: '9999999999.99' }]);
    expect(mixed).toMatchObject({ cashNetCents: 1n, changeCents: MAX - 1n, paidCents: MAX });
  });
  it('um centavo acima do formato é recusado; eletrônicos somados acima do total são recusados', () => {
    expect(() => planPayments(MAX, [{ method: 'CASH', amount: '10000000000.00' }])).toThrow(PaymentRuleError);
    expect(() =>
      planPayments(MAX, [
        { method: 'PIX', amount: '9999999999.99', confirmed: true },
        { method: 'DEBIT', amount: '0.01', confirmed: true },
      ]),
    ).toThrow(/acima do total/);
  });
});
