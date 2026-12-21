import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addLine,
  clampQuantity,
  formatPhone,
  isTransient,
  lineKey,
  normalizePhoneInput,
  parseDiscountValue,
  parseQuantity,
  pendingFor,
  removeLine,
  setQuantity,
  shortcutFor,
} from "../src/lib/pos-cart.ts";

test("agrupa variações idênticas e conjuntos com a mesma escolha", () => {
  let items = addLine([], { productId: 1, variantId: 10, quantity: 1 });
  items = addLine(items, { productId: 1, variantId: 10, quantity: 2 });
  items = addLine(items, { productId: 1, variantId: 11, quantity: 1 });
  items = addLine(items, { productId: 2, quantity: 1, components: [{ kitComponentId: 5, variantId: 20 }, { kitComponentId: 6, variantId: 30 }] });
  items = addLine(items, { productId: 2, quantity: 1, components: [{ kitComponentId: 6, variantId: 30 }, { kitComponentId: 5, variantId: 20 }] });
  assert.deepEqual(items.map((i) => [i.productId, i.variantId ?? null, i.quantity]), [
    [1, 10, 3],
    [1, 11, 1],
    [2, null, 2],
  ]);
  const key = lineKey(items[0]);
  assert.equal(setQuantity(items, key, 5)[0].quantity, 5);
  assert.equal(removeLine(items, key).length, 2);
});

test("quantidade: somente inteiros positivos, limitada ao disponível", () => {
  assert.equal(parseQuantity("3"), 3);
  for (const bad of ["0", "-1", "1.5", "1,5", "", "abc", "10000"]) assert.equal(parseQuantity(bad), null, bad);
  assert.equal(clampQuantity(9, 4), 4);
  assert.equal(clampQuantity(0, 4), 1);
  assert.equal(clampQuantity(3, 0), 1);
});

test("desconto digitado vira o formato da API", () => {
  assert.equal(parseDiscountValue("5"), "5");
  assert.equal(parseDiscountValue("7,5%"), "7.5");
  assert.equal(parseDiscountValue("R$ 12,50"), "12.50");
  for (const bad of ["0", "-3", "1,234", "abc", ""]) assert.equal(parseDiscountValue(bad), null, bad);
});

test("atalhos: F2, F4, F6, F8 sem modificadores", () => {
  const k = (key, mods = {}) => shortcutFor({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });
  assert.equal(k("F2"), "search");
  assert.equal(k("F4"), "hold");
  assert.equal(k("F6"), "held");
  assert.equal(k("F8"), "discount");
  assert.equal(k("F5"), null);
  assert.equal(k("a"), null);
  assert.equal(k("F4", { altKey: true }), null); // Alt+F4 é do sistema
  assert.equal(k("F6", { ctrlKey: true }), null);
});

test("telefone do cliente", () => {
  assert.equal(normalizePhoneInput("(11) 98888-7777"), "11988887777");
  assert.equal(normalizePhoneInput(""), "");
  assert.equal(normalizePhoneInput("123"), null);
  assert.equal(formatPhone("11988887777"), "(11) 98888-7777");
  assert.equal(formatPhone("1133334444"), "(11) 3333-4444");
});

test("recuperação pendente: só o mesmo operador continua; dados inválidos são descartados", () => {
  const p = { userId: 7, heldSaleId: 3, resumeKey: "0f8e2b9c-1d2a-4c3b-9a8e-7f6d5c4b3a21", retake: false, phase: "claiming" };
  assert.deepEqual(pendingFor(p, 7), p);
  assert.equal(pendingFor(p, 8), null);
  assert.equal(pendingFor({ ...p, resumeKey: "curta" }, 7), null);
  assert.equal(pendingFor({ ...p, phase: "outra" }, 7), null);
  assert.equal(pendingFor({ ...p, heldSaleId: "3" }, 7), null);
  assert.equal(pendingFor(null, 7), null);
  // Only ids and the key are kept: nothing else leaks from storage.
  assert.deepEqual(Object.keys(pendingFor({ ...p, customerPhone: "75999994321" }, 7)).sort(), ["heldSaleId", "phase", "resumeKey", "retake", "userId"]);
});

test("nova tentativa com a mesma chave só para falhas transitórias", () => {
  for (const k of ["network", "server", "rate_limited"]) assert.equal(isTransient(k), true);
  for (const k of ["conflict", "forbidden", "validation", "not_found", "unauthorized", undefined]) assert.equal(isTransient(k), false);
});
