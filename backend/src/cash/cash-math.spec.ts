import { describe, expect, it } from 'vitest';
import { canWithdraw, centsToMoney, closingResult, closingSummary, expectedCents, parseMoney } from './cash-math.js';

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
});
