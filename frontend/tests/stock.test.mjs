import assert from "node:assert/strict";
import { test } from "node:test";
import { lineTotal, newOperationKey, previewAverageCost, stockLevel } from "../src/lib/stock-math.ts";

test("prévia do custo médio igual à regra do servidor", () => {
  assert.equal(previewAverageCost(10, "20.00", 10, "25.00"), "22.50");
  assert.equal(previewAverageCost(0, "99.00", 3, "12.30"), "12.30");
  assert.equal(previewAverageCost(1, "10.00", 1, "10.01"), "10.01"); // 10,005 → para cima
  assert.equal(previewAverageCost(3, "10.00", 1, "10.01"), "10.00");
  assert.equal(previewAverageCost(5, "10.00", 0, "1.00"), null);
  assert.equal(previewAverageCost(5, "10.00", 1, "abc"), null);
});

test("valor da entrada e situação do estoque", () => {
  assert.equal(lineTotal(3, "33.33"), "99.99");
  assert.equal(lineTotal(1.5, "1.00"), null);
  assert.equal(stockLevel(0, 2), "out");
  assert.equal(stockLevel(-1, 2), "out");
  assert.equal(stockLevel(2, 2), "low");
  assert.equal(stockLevel(3, 2), "normal");
});

test("chave de operação aceita pelo servidor", () => {
  const k = newOperationKey();
  assert.match(k, /^[A-Za-z0-9_-]{16,100}$/);
  assert.notEqual(k, newOperationKey());
});
