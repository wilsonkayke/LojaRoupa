import assert from "node:assert/strict";
import { test } from "node:test";
import { collapseName, loginError, nameError, normalizeLogin, passwordErrors, ROLE_HELP } from "../src/lib/employee-form.ts";

test("login: normalizado como no servidor e validado por formato", () => {
  assert.equal(normalizeLogin("  Ana.Silva "), "ana.silva");
  assert.equal(loginError("  Ana.Silva "), undefined);
  assert.ok(loginError(""));
  assert.ok(loginError("ab"));
  assert.ok(loginError("joão"));
  assert.ok(loginError("com espaco"));
  assert.ok(loginError("a".repeat(65)));
});

test("nome: espaços colapsados, mínimo de 2 e máximo de 120 caracteres", () => {
  assert.equal(collapseName("  Ana   Maria "), "Ana Maria");
  assert.equal(nameError("Ana Maria"), undefined);
  assert.ok(nameError(" "));
  assert.ok(nameError("A"));
  assert.ok(nameError("a".repeat(121)));
});

test("senha: mesma política do servidor e confirmação obrigatória", () => {
  assert.deepEqual(passwordErrors("senha-valida-123", "senha-valida-123"), {});
  assert.match(passwordErrors("curta", "curta").password, /12/);
  assert.match(passwordErrors(" senha-valida-123", " senha-valida-123").password, /espaços/);
  assert.equal(passwordErrors("senha-valida-123", "senha-valida-124").confirmation, "A confirmação não confere com a senha.");
  assert.ok(passwordErrors("senha-valida-123", "").confirmation);
  assert.ok(passwordErrors("", "").password);
});

test("texto de perfis explica as permissões e não oferece proprietário", () => {
  assert.deepEqual(Object.keys(ROLE_HELP).sort(), ["MANAGER", "SELLER"]);
  assert.match(ROLE_HELP.SELLER, /5%/);
  assert.match(ROLE_HELP.MANAGER, /Não gerencia funcionários/);
});
