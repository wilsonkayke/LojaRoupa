import { describe, expect, it } from 'vitest';
import { groupLines, lineKey } from './pos-cart.service.js';
import { aggregateNeeds, effectiveUnitCents, evaluateDiscount, maskPhone, minimumRoleFor, moneyLimitIssues, normalizePhone } from './pos-pricing.js';

const c = (v: string) => BigInt(Math.round(Number(v) * 100));

describe('PDV — preço efetivo', () => {
  it('usa o promocional válido e ignora promocional inválido', () => {
    expect(effectiveUnitCents('100.00', null)).toBe(10000n);
    expect(effectiveUnitCents('100.00', '79.90')).toBe(7990n);
    expect(effectiveUnitCents('100.00', '100.00')).toBe(10000n);
    expect(effectiveUnitCents('100.00', '0.00')).toBe(10000n);
  });
});

describe('PDV — desconto', () => {
  it('percentual e em reais viram o mesmo valor em centavos', () => {
    const pct = evaluateDiscount(c('200.00'), { type: 'PERCENT', value: '5' }, 'SELLER');
    const amt = evaluateDiscount(c('200.00'), { type: 'AMOUNT', value: '10.00' }, 'SELLER');
    expect(pct.error).toBeNull();
    expect(amt.error).toBeNull();
    expect(pct.amountCents).toBe(1000n);
    expect(amt.amountCents).toBe(1000n);
    expect(pct.percentBp).toBe(500n);
  });

  it('SELLER: até 5% exatos; um centavo acima exige autorização, em % ou em R$', () => {
    expect(evaluateDiscount(c('200.00'), { type: 'AMOUNT', value: '10.00' }, 'SELLER').error).toBeNull();
    expect(evaluateDiscount(c('200.00'), { type: 'AMOUNT', value: '10.01' }, 'SELLER').error?.code).toBe('DISCOUNT_REQUIRES_AUTHORIZATION');
    expect(evaluateDiscount(c('200.00'), { type: 'PERCENT', value: '5.01' }, 'SELLER').error?.code).toBe('DISCOUNT_REQUIRES_AUTHORIZATION');
    expect(evaluateDiscount(c('200.00'), { type: 'PERCENT', value: '50' }, 'SELLER').error?.code).toBe('DISCOUNT_REQUIRES_AUTHORIZATION');
  });

  it('percentual arredonda para baixo: 5% nunca passa de 5%', () => {
    const r = evaluateDiscount(c('0.10'), { type: 'PERCENT', value: '5' }, 'SELLER');
    // 0,005 → 0 centavo: rejeitado por resultar em zero, nunca arredondado para 1 centavo (10%).
    expect(r.amountCents).toBe(0n);
    expect(r.error?.code).toBe('DISCOUNT_INVALID');
    expect(evaluateDiscount(c('19.99'), { type: 'PERCENT', value: '5' }, 'SELLER').amountCents).toBe(99n);
  });

  // Sprint 08.3.1 (regra aprovada): MANAGER passa de 100% para 20%; acima de 20% só OWNER e com justificativa.
  // A cobertura anterior (acima de 5%, nunca acima do subtotal) continua para os dois perfis.
  it('OWNER e MANAGER concedem acima de 5%, nunca acima do subtotal', () => {
    for (const role of ['OWNER', 'MANAGER'] as const) {
      expect(evaluateDiscount(c('200.00'), { type: 'PERCENT', value: '20' }, role).amountCents).toBe(4000n);
      expect(evaluateDiscount(c('200.00'), { type: 'AMOUNT', value: '200.01' }, role).error?.code).toBe('DISCOUNT_EXCEEDS_SUBTOTAL');
      expect(evaluateDiscount(c('200.00'), { type: 'PERCENT', value: '100.01' }, role).error?.code).toBe('DISCOUNT_EXCEEDS_SUBTOTAL');
    }
    expect(evaluateDiscount(c('200.00'), { type: 'PERCENT', value: '30', reason: 'Peça com defeito' }, 'OWNER').amountCents).toBe(6000n);
    expect(evaluateDiscount(c('200.00'), { type: 'AMOUNT', value: '200.00', reason: 'Brinde' }, 'OWNER').error).toBeNull();
  });

  it('MANAGER: até 20% exatos; acima exige OWNER; acima de 20% exige justificativa', () => {
    expect(evaluateDiscount(c('200.00'), { type: 'AMOUNT', value: '40.00' }, 'MANAGER').error).toBeNull();
    const above = evaluateDiscount(c('200.00'), { type: 'AMOUNT', value: '40.01', reason: 'Avaria' }, 'MANAGER');
    expect(above).toMatchObject({ amountCents: 0n, requestedCents: 4001n, requiredRole: 'OWNER', error: { code: 'DISCOUNT_REQUIRES_AUTHORIZATION' } });
    expect(evaluateDiscount(c('200.00'), { type: 'AMOUNT', value: '40.01' }, 'OWNER').error?.code).toBe('DISCOUNT_REASON_REQUIRED');
    expect(evaluateDiscount(c('200.00'), { type: 'PERCENT', value: '100', reason: '   ' }, 'OWNER').error?.code).toBe('DISCOUNT_REASON_REQUIRED');
    expect(evaluateDiscount(c('200.00'), { type: 'PERCENT', value: '100', reason: ' Cortesia  da loja ' }, 'OWNER')).toMatchObject({ amountCents: 20000n, reason: 'Cortesia da loja', error: null });
    expect(evaluateDiscount(c('200.00'), { type: 'PERCENT', value: '100', reason: 'x' }, 'MANAGER').requiredRole).toBe('OWNER');
  });

  it('autorizador mínimo: até 5% ninguém; até 20% gerente; acima, proprietário', () => {
    expect(minimumRoleFor(1000n, 20000n)).toBe('SELLER');
    expect(minimumRoleFor(1001n, 20000n)).toBe('MANAGER');
    expect(minimumRoleFor(4000n, 20000n)).toBe('MANAGER');
    expect(minimumRoleFor(4001n, 20000n)).toBe('OWNER');
    expect(evaluateDiscount(c('200.00'), { type: 'PERCENT', value: '10' }, 'SELLER').requiredRole).toBe('MANAGER');
    expect(evaluateDiscount(c('200.00'), { type: 'PERCENT', value: '10' }, 'MANAGER').error).toBeNull();
  });

  it('rejeita zero, negativo, formato inválido e carrinho vazio', () => {
    expect(evaluateDiscount(c('100.00'), { type: 'AMOUNT', value: '0' }, 'OWNER').error?.code).toBe('DISCOUNT_INVALID');
    expect(evaluateDiscount(c('100.00'), { type: 'AMOUNT', value: '-5' }, 'OWNER').error?.code).toBe('DISCOUNT_INVALID');
    expect(evaluateDiscount(c('100.00'), { type: 'PERCENT', value: '5,5' }, 'OWNER').error?.code).toBe('DISCOUNT_INVALID');
    expect(evaluateDiscount(c('100.00'), { type: 'PERCENT', value: '1.234' }, 'OWNER').error?.code).toBe('DISCOUNT_INVALID');
    expect(evaluateDiscount(0n, { type: 'AMOUNT', value: '1.00' }, 'OWNER').error?.code).toBe('DISCOUNT_WITHOUT_ITEMS');
  });

  it('com erro, nada é descontado', () => {
    const r = evaluateDiscount(c('100.00'), { type: 'AMOUNT', value: '50.00' }, 'SELLER');
    expect(r.amountCents).toBe(0n);
  });
});

describe('PDV — agrupamento e consumo agregado', () => {
  it('agrupa escolhas idênticas (ordem dos componentes não importa) e soma quantidades', () => {
    const lines = groupLines([
      { productId: 1, variantId: 10, quantity: 1 },
      { productId: 2, components: [{ kitComponentId: 5, variantId: 20 }, { kitComponentId: 6, variantId: 30 }], quantity: 1 },
      { productId: 1, variantId: 10, quantity: 2 },
      { productId: 2, components: [{ kitComponentId: 6, variantId: 30 }, { kitComponentId: 5, variantId: 20 }], quantity: 1 },
      { productId: 1, variantId: 11, quantity: 1 },
    ]);
    expect(lines.map((l) => [l.productId, l.quantity])).toEqual([
      [1, 3],
      [2, 2],
      [1, 1],
    ]);
    expect(lineKey(lines[1]!)).toBe('p2|v-|k5:20,6:30');
  });

  it('soma o mesmo SKU vindo de produto simples e de conjuntos', () => {
    const needs = aggregateNeeds([
      { variantId: 10, quantity: 2 },
      { variantId: 10, quantity: 3 },
      { variantId: 11, quantity: 1 },
    ]);
    expect(needs.get(10)).toBe(5);
    expect(needs.get(11)).toBe(1);
  });
});

describe('PDV — telefone', () => {
  it('normaliza para dígitos e valida o tamanho', () => {
    expect(normalizePhone('(11) 99999-0000')).toBe('11999990000');
    expect(normalizePhone('')).toBeNull();
    expect(normalizePhone(undefined)).toBeNull();
    expect(normalizePhone('123')).toBeUndefined();
    expect(normalizePhone('abc')).toBeUndefined();
  });

  it('mascara o telefone para listagens: DDD e 4 últimos dígitos', () => {
    expect(maskPhone('75999994321')).toBe('(75) *****-4321');
    expect(maskPhone('7533334321')).toBe('(75) ****-4321');
    expect(maskPhone('5575999994321')).toBe('(75) *****-4321');
    expect(maskPhone(null)).toBeNull();
  });
});

describe('PDV — limites monetários (Numeric(12, 2): até R$ 9.999.999.999,99)', () => {
  const MAX = 999_999_999_999n;
  it('maior valor válido passa; um centavo acima é recusado com erro de negócio', () => {
    expect(moneyLimitIssues([MAX])).toEqual([null]);
    expect(moneyLimitIssues([MAX + 1n])[0]).toMatch(/ultrapassa o limite de R\$ 9\.999\.999\.999,99/);
  });
  it('soma de linhas individualmente válidas que ultrapassa o limite: recusada a partir da linha que estoura', () => {
    expect(moneyLimitIssues([MAX - 100n, 100n])).toEqual([null, null]);
    const r = moneyLimitIssues([MAX - 100n, 101n, 1n]);
    expect(r[0]).toBeNull();
    expect(r[1]).toMatch(/total da venda ultrapassa/);
    expect(r[2]).toMatch(/total da venda ultrapassa/);
  });
  it('multiplicação quantidade × preço fora do intervalo (preço máximo × 2)', () => {
    const unit = effectiveUnitCents('9999999999.99', null);
    expect(moneyLimitIssues([unit * 1n])).toEqual([null]);
    expect(moneyLimitIssues([unit * 2n])[0]).toMatch(/valor deste item/);
    // 1.000 peças de R$ 10.000.000,00 (10^12 centavos): um centavo acima do limite.
    expect(moneyLimitIssues([effectiveUnitCents('10000000.00', null) * 1000n])[0]).toMatch(/valor deste item/);
  });
});
