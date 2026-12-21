import assert from "node:assert/strict";
import { test } from "node:test";
import { formatRemaining, lineTotal, newOperationKey, previewAverageCost, remainingMs, stockLevel } from "../src/lib/stock-math.ts";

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

test("tempo restante da reserva usa o relógio do servidor", () => {
  const expiresAt = "2026-12-21T12:30:00.000Z";
  const browserNow = Date.parse("2026-12-21T12:00:00.000Z");
  assert.equal(remainingMs(expiresAt, 0, browserNow), 30 * 60_000);
  // Browser clock 2 minutes behind the server: 28 minutes remain.
  assert.equal(remainingMs(expiresAt, 2 * 60_000, browserNow), 28 * 60_000);
  assert.equal(remainingMs(expiresAt, 0, Date.parse("2026-12-21T13:00:00.000Z")), 0);
  assert.equal(formatRemaining(30 * 60_000), "30:00");
  assert.equal(formatRemaining(65_500), "1:05");
  assert.equal(formatRemaining(3_723_000), "1:02:03");
  assert.equal(formatRemaining(-5), "0:00");
});
