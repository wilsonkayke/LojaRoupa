import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ATTEMPT_PREFIX,
  closeGate,
  attemptStorageKey,
  isDefinitiveRefusal,
  notFoundMessage,
  otherOperatorsWithAttempts,
  parseStoredAttempt,
  recoveryStep,
  storedAttemptFor,
} from "../src/lib/pos-sale-attempt.ts";

const KEY = `pdv_${"a1".repeat(16)}`;
const body = (payments, extra = {}) => ({
  idempotencyKey: KEY,
  cashSessionId: 12,
  sellerId: 3,
  items: [{ productId: 1, variantId: 2, quantity: 1 }],
  discount: { type: "PERCENT", value: "30", reason: "Avaria" },
  authorization: { id: 9, token: "T".repeat(43) },
  customerName: "Maria Cliente",
  customerPhone: "71999998888",
  payments,
  expectedFingerprint: "f".repeat(64),
  expectedTotal: "150.00",
  ...extra,
});
const at = new Date("2026-12-21T20:00:00.000Z");

test("o registro salvo antes do envio só contém identificadores não sensíveis", () => {
  const stored = storedAttemptFor(
    body([
      { method: "PIX", amount: "100.00", confirmed: true, reference: "E2E123" },
      { method: "CREDIT", amount: "30.00", installments: 3, confirmed: false },
      { method: "CASH", amount: "50.00" },
    ]),
    7,
    at,
  );
  assert.deepEqual(stored, { v: 1, key: KEY, operatorId: 7, cashSessionId: 12, total: "150.00", electronic: [{ method: "PIX", amount: "100.00" }], startedAt: at.toISOString() });
  const json = JSON.stringify(stored);
  for (const secret of ["Maria", "71999998888", "T".repeat(43), "E2E123", "Avaria", "productId", "token", "authorization", "password"]) {
    assert.equal(json.includes(secret), false, `vazou ${secret}`);
  }
  assert.equal(attemptStorageKey(7), `${ATTEMPT_PREFIX}7`);
});

test("sessão expirada ou falha no caminho nunca descarta a tentativa; só a recusa do serviço de vendas é definitiva", () => {
  for (const resend of [false, true]) {
    // Stopped before the sales service: an earlier send may have been recorded.
    for (const e of [{ kind: "network" }, { kind: "server" }, { kind: "server", code: "SALE_INTEGRITY_FAILED" }, { kind: "unauthorized" }, { kind: "unauthorized", code: "X" }, { kind: "rate_limited" }, { kind: "forbidden" }, { kind: "conflict" }, { kind: "not_found" }]) {
      assert.equal(isDefinitiveRefusal(e, resend), false, JSON.stringify({ e, resend }));
    }
    // Answered by the sales service, which looked for the key first: nothing was recorded.
    for (const e of [{ kind: "conflict", code: "CASH_SESSION_CLOSED" }, { kind: "conflict", code: "SALE_REVIEW_REQUIRED" }, { kind: "forbidden", code: "AUTHORIZATION_INVALID" }, { kind: "validation", code: "INSUFFICIENT_PAYMENT" }]) {
      assert.equal(isDefinitiveRefusal(e, resend), true, JSON.stringify({ e, resend }));
    }
  }
  assert.equal(isDefinitiveRefusal({ kind: "validation" }, false), true);
  assert.equal(isDefinitiveRefusal({ kind: "validation" }, true), false);
});

test("leitura estrita: registro de outro operador, adulterado ou malformado é descartado", () => {
  const ok = JSON.stringify(storedAttemptFor(body([{ method: "CASH", amount: "150.00" }]), 7, at));
  assert.equal(parseStoredAttempt(ok, 7)?.key, KEY);
  assert.equal(parseStoredAttempt(ok, 8), null); // logout + another operator in the same tab
  assert.equal(parseStoredAttempt(null, 7), null);
  assert.equal(parseStoredAttempt("{", 7), null);
  const tamper = (patch) => JSON.stringify({ ...JSON.parse(ok), ...patch });
  assert.equal(parseStoredAttempt(tamper({ key: "../../admin" }), 7), null);
  assert.equal(parseStoredAttempt(tamper({ key: "curta" }), 7), null);
  assert.equal(parseStoredAttempt(tamper({ cashSessionId: -1 }), 7), null);
  assert.equal(parseStoredAttempt(tamper({ total: "1e9" }), 7), null);
  assert.equal(parseStoredAttempt(tamper({ v: 2 }), 7), null);
  assert.equal(parseStoredAttempt(tamper({ electronic: [{ method: "BOLETO", amount: "1.00" }] }), 7), null);
  // Unknown fields are dropped, never carried.
  assert.equal("token" in parseStoredAttempt(tamper({ token: "x" }), 7), false);
});

test("outros operadores com tentativa pendente nesta aba são apenas identificados", () => {
  assert.deepEqual(otherOperatorsWithAttempts([`${ATTEMPT_PREFIX}7`, `${ATTEMPT_PREFIX}9`, "pdv:cart", `${ATTEMPT_PREFIX}x`], 7), [9]);
});

test("em andamento nunca é tratado como venda inexistente; concluída vira confirmação sem nova cobrança", () => {
  const stored = storedAttemptFor(body([{ method: "PIX", amount: "150.00", confirmed: true }]), 7, at);
  assert.deepEqual(recoveryStep({ status: "IN_PROGRESS", message: "aguarde" }, stored, 12), { kind: "wait", message: "aguarde" });
  const sale = { id: 41, number: 41, total: "150.00", cashSessionId: 12 };
  assert.deepEqual(recoveryStep({ status: "COMPLETED", sale, change: "0.00" }, stored, null), { kind: "completed", result: { sale, change: "0.00", replayed: true } });
});

test("não registrada: exige conferência dos recebimentos eletrônicos e indica caixa antigo", () => {
  const pix = storedAttemptFor(body([{ method: "PIX", amount: "100.00", confirmed: true }, { method: "CASH", amount: "50.00" }]), 7, at);
  const step = recoveryStep({ status: "NOT_FOUND", message: "x" }, pix, 13);
  assert.equal(step.kind, "not_found");
  assert.equal(step.needsCheck, true);
  assert.equal(step.otherSession, true);
  assert.match(step.message, /não encontrou registro/);
  assert.match(step.message, /até esta consulta/);
  assert.doesNotMatch(step.message, /certamente|com certeza|garantid/i);
  assert.match(step.message, /caixa #12/);
  assert.match(step.message, /o Pix de R\$ 100,00/);
  assert.match(step.message, /não cobre de novo/);
  const cash = storedAttemptFor(body([{ method: "CASH", amount: "150.00" }]), 7, at);
  const plain = recoveryStep({ status: "NOT_FOUND", message: "x" }, cash, 12);
  assert.equal(plain.needsCheck, false);
  assert.equal(plain.otherSession, false);
  assert.doesNotMatch(notFoundMessage(cash, 12), /caixa #|maquininha/);
});

test("pendência só pode ser encerrada após dois NOT_FOUND espaçados e 30 s desde o envio", () => {
  const stored = storedAttemptFor(body([{ method: "CASH", amount: "150.00" }]), 7, at);
  const t0 = at.getTime();
  // First NOT_FOUND right after the refresh: wait (both the gap and the age are missing).
  const one = closeGate(stored, [t0 + 1_000], t0 + 1_000);
  assert.equal(one.allowed, false);
  assert.equal(one.waitMs, 29_000);
  assert.doesNotMatch(one.message, /certamente|com certeza/i);
  // Two answers but too close together: still waiting.
  assert.equal(closeGate(stored, [t0 + 31_000, t0 + 33_000], t0 + 33_000).allowed, false);
  // Two answers 5 s apart, attempt 36 s old: allowed.
  assert.deepEqual(closeGate(stored, [t0 + 31_000, t0 + 36_000], t0 + 36_000), { allowed: true });
  // Gap satisfied but the attempt too recent: wait for the age, then ask again.
  const young = closeGate(stored, [t0 + 1_000, t0 + 7_000], t0 + 7_000);
  assert.equal(young.allowed, false);
  assert.equal(young.waitMs, 23_000);
  // A start time "in the future" (clock changed) never shortens the wait.
  const future = { ...stored, startedAt: new Date(t0 + 3_600_000).toISOString() };
  assert.equal(closeGate(future, [t0, t0 + 6_000], t0 + 6_000).allowed, false);
});
