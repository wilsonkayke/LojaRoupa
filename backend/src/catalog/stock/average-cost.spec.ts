import { describe, expect, it } from 'vitest';
import { centsToMoney, lineValue, moneyToCents, movingAverageCost } from './average-cost';

describe('custo médio ponderado móvel', () => {
  it('exemplo da especificação: 10 × 20,00 + 10 × 25,00 → 22,50', () => {
    expect(movingAverageCost(10, '20.00', 10, '25.00')).toBe('22.50');
  });

  it('saldo anterior zero usa o custo da entrada', () => {
    expect(movingAverageCost(0, '99.99', 5, '12.30')).toBe('12.30');
  });

  it('arredonda ao centavo, metade para cima', () => {
    expect(movingAverageCost(1, '10.00', 1, '10.01')).toBe('10.01'); // 10,005
    expect(movingAverageCost(3, '10.00', 1, '10.01')).toBe('10.00'); // 10,0025
    expect(movingAverageCost(1, '0.00', 2, '0.01')).toBe('0.01'); // 0,00666…
    expect(movingAverageCost(2, '0.01', 1, '0.00')).toBe('0.01'); // 0,00666…
    expect(movingAverageCost(3, '0.00', 1, '0.01')).toBe('0.00'); // 0,0025
  });

  it('sem perda de precisão em valores grandes', () => {
    expect(movingAverageCost(100_000, '9999999999.99', 100_000, '9999999999.98')).toBe('9999999999.99'); // …,985 → para cima
    expect(lineValue(100_000, '9999999999.99')).toBe('999999999999000.00');
  });

  it('valida as entradas', () => {
    expect(() => movingAverageCost(-1, '1.00', 1, '1.00')).toThrow();
    expect(() => movingAverageCost(1, '1.00', 0, '1.00')).toThrow();
    expect(() => moneyToCents('1,00')).toThrow();
    expect(centsToMoney(BigInt(5))).toBe('0.05');
  });
});
