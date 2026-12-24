import assert from "node:assert/strict";
import { test } from "node:test";
import { applySaleFilters, EMPTY_SALE_FILTERS, patchSearch, saleFiltersFrom, saleQueryFrom } from "../src/lib/pos-sales-filters.ts";

const query = (search) => JSON.parse(JSON.stringify(saleQueryFrom(new URLSearchParams(search))));
const ALL = { page: 1, pageSize: 20 };
const form = (f) => ({ ...EMPTY_SALE_FILTERS, ...f });

test("Todas → Pix → Todas: a restrição anterior desaparece", () => {
  let s = applySaleFilters("", EMPTY_SALE_FILTERS);
  assert.deepEqual(query(s), ALL);
  s = applySaleFilters(s, form({ forma: "PIX" }));
  assert.deepEqual(query(s), { ...ALL, method: "PIX" });
  s = applySaleFilters(s, EMPTY_SALE_FILTERS);
  assert.equal(s, "");
  assert.deepEqual(query(s), ALL);
});

test("datas inexistentes e ids fora do limite na URL são ignorados, no campo e na consulta", () => {
  assert.deepEqual(query("?de=2026-02-31&ate=2025-02-29&vendedor=99999999999&operador=0"), ALL);
  assert.deepEqual(saleFiltersFrom(new URLSearchParams("?de=2026-02-31&vendedor=99999999999")), EMPTY_SALE_FILTERS);
  assert.deepEqual(query("?de=2024-02-29"), { ...ALL, from: "2024-02-29" });
});

test("cada pesquisa usa só os filtros atuais e volta à primeira página", () => {
  let s = "?forma=PIX&vendedor=1&operador=2&de=2026-12-01&ate=2026-12-31&pagina=3";
  assert.deepEqual(query(s), { from: "2026-12-01", to: "2026-12-31", method: "PIX", sellerId: 1, operatorId: 2, page: 3, pageSize: 20 });
  for (const forma of ["CREDIT", "DEBIT", "CASH", "NONE"]) {
    s = applySaleFilters(s, form({ forma }));
    assert.deepEqual(query(s), { ...ALL, method: forma });
  }
  s = applySaleFilters("?pagina=2&vendedor=1", form({ operador: "3", de: "2026-12-24" }));
  assert.deepEqual(query(s), { ...ALL, operatorId: 3, from: "2026-12-24" });
});

test("paginar e abrir uma venda preservam os filtros; limpar remove todos", () => {
  const s = patchSearch(patchSearch("?forma=PIX", { pagina: 2 }), { venda: 9 });
  assert.equal(s, "?forma=PIX&pagina=2&venda=9");
  assert.equal(patchSearch(s, { venda: null }), "?forma=PIX&pagina=2");
  assert.equal(applySaleFilters("?forma=PIX&vendedor=1&operador=2&de=2026-12-01&ate=2026-12-31&pagina=2", EMPTY_SALE_FILTERS), "");
});

test("valores inválidos na URL são ignorados no formulário e na consulta", () => {
  const s = "?forma=BOLETO&vendedor=abc&operador=-1&de=ontem&ate=&pagina=1.5";
  assert.deepEqual(saleFiltersFrom(new URLSearchParams(s)), EMPTY_SALE_FILTERS);
  assert.deepEqual(query(s), ALL);
});
