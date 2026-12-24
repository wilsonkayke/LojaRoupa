import { describe, expect, it } from 'vitest';
import { canWithdraw, cashLimitError, centsToMoney, closingResult, closingSummary, expectedCents, parseMoney } from './cash-math.js';

describe('cash-math', () => {
  it('saldo esperado exato em centavos: inicial + suprimentos − sangrias (inicial contado uma vez)', () => {
    expect(expectedCents(0n, {})).toBe(0n);
    expect(expectedCents(10_000n, { SUPPLY: 5_050n, WITHDRAWAL: 2_025n })).toBe(13_025n);
    // 0.1 + 0.2 never drifts.
    expect(centsToMoney(expectedCents(parseMoney('0.10')!, { SUPPLY: parseMoney('0.20')! }))).toBe('0.30');
    expect(centsToMoney(expectedCents(parseMoney('99999999.99')!, { SUPPLY: parseMoney('0.01')! }))).toBe('100000000.00');
  });

  it('valores inválidos são recusados; zero é aceito como valor', () => {
    for (const v of ['-1', '1,50', '1.234', 'abc', '', '1e3', ' 1', '12345678901']) expect(parseMoney(v), v).toBeNull();
    expect(parseMoney('0')).toBe(0n);
    expect(parseMoney('10.5')).toBe(1050n);
  });

  it('fechamento sem divergência, com falta e com sobra', () => {
    expect(closingSummary('100.00', '50.00', '30.00', '120.00')).toEqual({
      suppliesTotal: '50.00',
      withdrawalsTotal: '30.00',
      expectedAmount: '120.00',
      countedAmount: '120.00',
      difference: '0.00',
      result: 'EXACT',
    });
    expect(closingSummary('100.00', '0.00', '0.00', '95.50')).toMatchObject({ difference: '-4.50', result: 'SHORTAGE' });
    expect(closingSummary('0.00', '0.00', '0.00', '0.01')).toMatchObject({ expectedAmount: '0.00', difference: '0.01', result: 'SURPLUS' });
    expect(closingResult(0n)).toBe('EXACT');
  });

  it('sangria nunca acima do saldo esperado e nunca zero', () => {
    expect(canWithdraw(1000n, 1000n)).toBe(true);
    expect(canWithdraw(1000n, 1001n)).toBe(false);
    expect(canWithdraw(1000n, 0n)).toBe(false);
    expect(canWithdraw(0n, 1n)).toBe(false);
  });

  it('formatação com sinal', () => {
    expect(centsToMoney(-1050n)).toBe('-10.50');
    expect(centsToMoney(5n)).toBe('0.05');
  });

  it('vendas em dinheiro entram pelo valor líquido; Pix e cartões ficam fora da gaveta', () => {
    // inicial 100 + suprimento 20 + vendas em dinheiro 79,90 − sangria 50 = 149,90
    expect(expectedCents(10000n, { SUPPLY: 2000n, SALE: 7990n, WITHDRAWAL: 5000n })).toBe(14990n);
    expect(closingSummary('100.00', '20.00', '50.00', '149.90', '79.90')).toMatchObject({ expectedAmount: '149.90', difference: '0.00', result: 'EXACT' });
    expect(closingSummary('100.00', '0.00', '0.00', '100.00')).toMatchObject({ expectedAmount: '100.00', difference: '0.00' });
  });
});

describe('cash-math — limites dos totais da sessão (Numeric(12, 2))', () => {
  const MAX = 999_999_999_999n;
  const zero = { SUPPLY: 0n, WITHDRAWAL: 0n, SALE: 0n };
  it('maior total válido passa; um centavo acima é recusado', () => {
    expect(cashLimitError(0n, zero, { type: 'SALE', cents: MAX })).toBeNull();
    expect(cashLimitError(0n, zero, { type: 'SALE', cents: MAX + 1n })).toMatch(/limite de R\$ 9\.999\.999\.999,99/);
    expect(cashLimitError(0n, zero, { type: 'SUPPLY', cents: MAX + 1n })).not.toBeNull();
  });
  it('soma de lançamentos válidos que ultrapassa o limite (vendas acumuladas, saldo esperado)', () => {
    expect(cashLimitError(0n, { ...zero, SALE: MAX - 10n }, { type: 'SALE', cents: 10n })).toBeNull();
    expect(cashLimitError(0n, { ...zero, SALE: MAX - 10n }, { type: 'SALE', cents: 11n })).not.toBeNull();
    // Each total fits, but opening + supplies + sales (the expected amount) does not.
    expect(cashLimitError(1n, { ...zero, SUPPLY: MAX - 1n }, { type: 'SALE', cents: 1n })).not.toBeNull();
    // A withdrawal lowers the expected amount, but its own running total is a column too.
    expect(cashLimitError(MAX, { ...zero, WITHDRAWAL: MAX - 1n, SUPPLY: MAX - 1n }, { type: 'WITHDRAWAL', cents: 2n })).not.toBeNull();
  });
});
