import { describe, expect, it } from 'vitest';
import { cents, money, normalizeReference, PaymentRuleError, planPayments, splitInstallments, type PaymentInput } from './pos-payments.js';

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
