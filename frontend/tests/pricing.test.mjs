import assert from "node:assert/strict";
import { test } from "node:test";
import { effectivePriceCents, formatPct, fromCents, margin, marginRange, stockTotals, toCents } from "../src/lib/pricing.ts";

const c = (v) => toCents(v);

test("conversão exata entre texto e centavos", () => {
  assert.equal(toCents("129.90"), BigInt(12990));
  assert.equal(toCents("0.1"), BigInt(10));
  assert.equal(toCents(null), null);
  assert.equal(toCents("12,90"), null);
  assert.equal(fromCents(BigInt(-1250)), "-12.50");
  assert.equal(fromCents(BigInt(5)), "0.05");
});

test("preço efetivo usa o promocional somente quando válido", () => {
  assert.equal(effectivePriceCents("100.00", "79.90"), BigInt(7990));
  assert.equal(effectivePriceCents("100.00", null), BigInt(10000));
  assert.equal(effectivePriceCents("100.00", "100.00"), BigInt(10000)); // igual ao preço: inválido
  assert.equal(effectivePriceCents("100.00", "120.00"), BigInt(10000));
  assert.equal(effectivePriceCents("100.00", "0.00"), BigInt(10000));
  assert.equal(effectivePriceCents(null, "50.00"), null);
});

test("lucro e margem bruta: (preço − custo) / preço × 100", () => {
  assert.deepEqual(margin(c("100.00"), c("60.00")), { profitCents: BigInt(4000), marginPct: 40, status: "profit" });
  // 0,10 / 0,30 = 33,333… → 33,33 (arredondamento em pontos-base, sem ponto flutuante na divisão)
  assert.equal(margin(c("0.30"), c("0.20")).marginPct, 33.33);
  assert.equal(margin(c("3.00"), c("1.00")).marginPct, 66.67);
  assert.equal(margin(c("0.30"), c("0.40")).marginPct, -33.33);
  assert.equal(margin(c("50.00"), c("50.00")).status, "break_even");
  assert.deepEqual(margin(c("50.00"), c("70.00")), { profitCents: BigInt(-2000), marginPct: -40, status: "loss" });
});

test("preço zero não divide por zero", () => {
  const m = margin(BigInt(0), c("10.00"));
  assert.equal(m.marginPct, null);
  assert.equal(m.status, "loss");
  assert.equal(formatPct(m.marginPct), "—");
});

test("intervalo de margens com custos diferentes", () => {
  const r = marginRange(c("100.00"), [c("40.00"), c("60.00"), null, c("100.00"), c("120.00")]);
  assert.equal(r.uniform, false);
  assert.equal(r.max.marginPct, 60);
  assert.equal(r.min.marginPct, -20);
  assert.equal(r.lossCount, 1);
  assert.equal(r.breakEvenCount, 1);
  assert.equal(marginRange(c("100.00"), [null]), null);
  assert.equal(marginRange(c("100.00"), [c("50.00"), c("50.00")]).uniform, true);
});

test("totais do estoque usam quantidade e custo de cada variação", () => {
  const t = stockTotals(
    [
      { quantity: 3, costCents: c("40.00") },
      { quantity: 2, costCents: c("55.50") },
      { quantity: 0, costCents: null }, // sem peças: não bloqueia o lucro
    ],
    c("99.90"),
  );
  assert.equal(t.pieces, 5);
  assert.equal(fromCents(t.costCents), "231.00");
  assert.equal(fromCents(t.revenueCents), "499.50");
  assert.equal(fromCents(t.profitCents), "268.50");
  assert.equal(t.linesWithoutCost, 0);

  const pending = stockTotals([{ quantity: 1, costCents: null }], c("10.00"));
  assert.equal(pending.profitCents, null);
  assert.equal(pending.linesWithoutCost, 1);
  assert.equal(stockTotals([{ quantity: 1, costCents: c("1.00") }], null).revenueCents, null);
});

test("somas grandes sem perda de precisão", () => {
  const t = stockTotals(Array.from({ length: 300 }, () => ({ quantity: 100000, costCents: c("9999999999.99") })), c("9999999999.99"));
  // 300 × 100.000 × R$ 9.999.999.999,99 = R$ 299.999.999.999.700.000,00: beyond Number precision.
  assert.equal(fromCents(t.costCents), "299999999999700000.00");
  assert.equal(t.profitCents, BigInt(0));
});
