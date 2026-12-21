import assert from "node:assert/strict";
import { test } from "node:test";
import { amountError, differencePreview, exceedsBalance, formatBusinessDate, fromCents, parseCashInput, textError, toCents } from "../src/lib/cash-form.ts";

test("valores em reais: formatos brasileiros, sem ponto flutuante", () => {
  assert.equal(parseCashInput("1.234,56"), "1234.56");
  assert.equal(parseCashInput("10,5"), "10.50");
  assert.equal(parseCashInput("R$ 7"), "7.00");
  assert.equal(parseCashInput("0"), "0.00");
  assert.equal(parseCashInput("10.50"), "10.50");
  for (const v of ["", "-5", "1,234", "abc", "10,999", "1e3"]) assert.equal(parseCashInput(v), null, v);
  assert.equal(fromCents(toCents("0.10") + toCents("0.20")), "0.30");
});

test("validação: saldo inicial e contado aceitam zero; movimentos exigem valor positivo e justificativa", () => {
  assert.equal(amountError("0"), undefined);
  assert.match(amountError(""), /pode ser 0/);
  assert.match(amountError("0", { positive: true }), /maior que zero/);
  assert.match(amountError("abc", { positive: true }), /inválido/);
  assert.equal(textError("  ", "a justificativa", false), undefined);
  assert.match(textError("  ", "a justificativa", true), /Informe a justificativa/);
  assert.match(textError("x".repeat(501), "a observação", false), /500/);
});

test("prévia de divergência e sangria acima do saldo (gerência)", () => {
  assert.deepEqual(differencePreview("90.00", "90.00"), { difference: "0.00", kind: "exact" });
  assert.deepEqual(differencePreview("85.00", "90.00"), { difference: "-5.00", kind: "shortage" });
  assert.deepEqual(differencePreview("90.01", "90.00"), { difference: "0.01", kind: "surplus" });
  assert.equal(differencePreview(null, "1.00"), null);
  assert.equal(exceedsBalance("40.01", "40.00"), true);
  assert.equal(exceedsBalance("40.00", "40.00"), false);
});

test("dia comercial exibido sem deslocamento de fuso", () => {
  assert.equal(formatBusinessDate("2026-12-21"), "21/12/2026");
});
