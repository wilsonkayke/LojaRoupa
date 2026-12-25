import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fromCents,
  newEntry,
  newSaleKey,
  parseMoneyInput,
  referenceError,
  resetConfirmations,
  secondsLeft,
  splitInstallments,
  suggestedAmount,
  summarize,
  toApiPayments,
  toCents,
  updateEntry,
} from "../src/lib/pos-payments.ts";

const entry = (method, amount, extra = {}) => ({ ...newEntry(method, amount), ...extra });

test("dinheiro: valor exato e troco; recebido insuficiente deixa restante", () => {
  assert.deepEqual(pick(summarize("79.90", [entry("CASH", "79.90")])), { paid: "79.90", remaining: "0.00", change: "0.00", cashNet: "79.90", ready: true });
  assert.deepEqual(pick(summarize("79.90", [entry("CASH", "100.00")])), { paid: "79.90", remaining: "0.00", change: "20.10", cashNet: "79.90", ready: true });
  const short = summarize("79.90", [entry("CASH", "50.00")]);
  assert.equal(short.remaining, "29.90");
  assert.equal(short.ready, false);
});

test("misto: Pix 100 + dinheiro 100 sobre 150 → troco 50, gaveta 50", () => {
  const s = summarize("150.00", [entry("PIX", "100.00", { confirmed: true }), entry("CASH", "100.00")]);
  assert.deepEqual(pick(s), { paid: "150.00", remaining: "0.00", change: "50.00", cashNet: "50.00", ready: true });
});

test("eletrônico: exige confirmação, nunca excede o total, sem troco; dinheiro desnecessário é recusado", () => {
  assert.equal(summarize("50.00", [entry("PIX", "50.00")]).ready, false);
  assert.match(summarize("50.00", [entry("PIX", "50.00")]).errors.join(" "), /Confirme/);
  assert.match(summarize("50.00", [entry("DEBIT", "50.01", { confirmed: true })]).errors.join(" "), /acima do total/);
  assert.match(summarize("50.00", [entry("PIX", "50.00", { confirmed: true }), entry("CASH", "10.00")]).errors.join(" "), /não é necessário/);
  assert.match(summarize("50.00", [entry("PIX", "20.00", { confirmed: true }), entry("PIX", "30.00", { confirmed: true })]).errors.join(" "), /uma única vez/);
});

test("crédito: 1 a 12 parcelas, centavos distribuídos de forma determinística e soma exata", () => {
  assert.deepEqual(splitInstallments("100.00", 3), ["33.34", "33.33", "33.33"]);
  assert.deepEqual(splitInstallments("0.05", 2), ["0.03", "0.02"]);
  assert.deepEqual(splitInstallments("10.00", 13), []);
  for (let n = 1; n <= 12; n++) {
    const parts = splitInstallments("199.99", n);
    assert.equal(parts.length, n);
    assert.equal(fromCents(parts.reduce((s, p) => s + toCents(p), 0n)), "199.99");
    assert.ok(parts.every((p) => toCents(p) > 0n));
  }
  assert.match(summarize("0.05", [entry("CREDIT", "0.05", { confirmed: true, installments: 6 })]).errors.join(" "), /parcelas/);
});

test("valores: formatos brasileiros, sem ponto flutuante; inválidos são recusados", () => {
  assert.equal(parseMoneyInput("1.234,56"), "1234.56");
  assert.equal(parseMoneyInput("10,5"), "10.50");
  assert.equal(parseMoneyInput("R$ 7"), "7.00");
  for (const v of ["", "1e3", "NaN", "Infinity", "10,999", "-1", "abc"]) assert.equal(parseMoneyInput(v), null, v);
  assert.equal(fromCents(toCents("0.10") + toCents("0.20")), "0.30");
  assert.match(summarize("10.00", [entry("CASH", "abc")]).errors.join(" "), /valor válido/);
});

test("confirmação é invalidada quando o valor, as parcelas ou o total mudam", () => {
  const e = entry("CREDIT", "100.00", { confirmed: true, installments: 2 });
  assert.equal(updateEntry(e, { amount: "90.00" }).confirmed, false);
  assert.equal(updateEntry(e, { installments: 3 }).confirmed, false);
  assert.equal(updateEntry(e, { reference: "NSU 1" }).confirmed, true);
  assert.equal(updateEntry(entry("DEBIT", "1.00"), { installments: 5 }).installments, 1);
  assert.deepEqual(resetConfirmations([e]).map((x) => x.confirmed), [false]);
});

test("total zero (100% autorizado) não recebe pagamento; sugestão de valor é o restante", () => {
  assert.equal(summarize("0.00", []).ready, true);
  assert.equal(summarize("0.00", [entry("CASH", "1.00")]).ready, false);
  assert.equal(suggestedAmount("150.00", [entry("PIX", "100.00", { confirmed: true })]), "50.00");
  assert.equal(suggestedAmount("150.00", [entry("PIX", "150.00", { confirmed: true })]), "");
});

test("payload: só método, valor, parcelas, confirmação e referência; nunca dados de cartão", () => {
  assert.deepEqual(toApiPayments([entry("CASH", "10.00"), entry("CREDIT", "5.00", { confirmed: true, installments: 2, reference: " NSU 9 " })]), [
    { method: "CASH", amount: "10.00" },
    { method: "CREDIT", amount: "5.00", installments: 2, confirmed: true, reference: "NSU 9" },
  ]);
  assert.match(summarize("10.00", [entry("CREDIT", "10.00", { confirmed: true, reference: "4111 1111 1111 1111" })]).errors.join(" "), /cartão/);
  assert.match(newSaleKey(), /^pdv_[0-9a-f]{32}$/);
  assert.notEqual(newSaleKey(), newSaleKey());
  assert.equal(secondsLeft(new Date(Date.now() + 90_500).toISOString()), 90);
  assert.equal(secondsLeft(new Date(Date.now() - 1000).toISOString()), 0);
});

function pick(s) {
  return { paid: s.paid, remaining: s.remaining, change: s.change, cashNet: s.cashNet, ready: s.ready };
}

test("identificador do Pix: aceito completo só em Pix; mensagens em português; cartão sempre recusado", () => {
  const ok = "E12345678202612240130abcDEF12345";
  for (const v of [ok, "EA1B2C3D4202612240130ABCdef00000", "E0000000020261224013012345678901", ` ${ok.slice(0, 9)} ${ok.slice(9)} `]) {
    assert.equal(referenceError("PIX", v), null, v);
    assert.match(referenceError("CREDIT", v), /somente no pagamento em Pix/);
    assert.match(referenceError("DEBIT", v), /somente no pagamento em Pix/);
  }
  for (const v of ["", "  ", "E2E123", "loja #12", "Eabcdef1234567890abcdef123456789"]) assert.equal(referenceError("PIX", v), null, v);
  assert.match(referenceError("PIX", ok.slice(0, 31)), /32 caracteres.*há 31/);
  for (const v of ["E12345678202613240130abcDEF12345", "E12345678202602290130abcDEF12345", "E12345678202612242400abcDEF12345", "E12345678202612240130abc!EF12345", ok.toLowerCase()]) assert.match(referenceError("PIX", v), /Identificador do Pix/, v);
  for (const m of ["PIX", "DEBIT", "CREDIT"]) for (const v of ["4111111111111111", "4111 1111 1111 1111", "4111/1111/1111/1111", "E4111111111111111"]) assert.match(referenceError(m, v), /cartão/, `${m} ${v}`);
});

test("identificador do Pix: enviado sem os espaços da cópia, em pagamento misto; não dispensa a confirmação", () => {
  const pix = entry("PIX", "6.00", { reference: " E12345678 202612240130 abcDEF12345 " });
  assert.equal(summarize("10.00", [pix, entry("CASH", "4.00")]).ready, false);
  const mixed = [{ ...pix, confirmed: true }, entry("CASH", "4.00")];
  assert.equal(summarize("10.00", mixed).ready, true);
  assert.deepEqual(toApiPayments(mixed), [
    { method: "PIX", amount: "6.00", confirmed: true, reference: "E12345678202612240130abcDEF12345" },
    { method: "CASH", amount: "4.00" },
  ]);
  assert.equal(summarize("10.00", [{ ...mixed[0], reference: "E12345678202613240130abcDEF12345" }, mixed[1]]).ready, false);
});
