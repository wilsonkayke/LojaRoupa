import assert from "node:assert/strict";
import { test } from "node:test";
import { movementFiltersFrom, movementQueryFrom, productFiltersFrom, productQueryFrom, reservationQueryFrom, stockFiltersFrom, stockQueryFrom } from "../src/lib/catalog-filters.ts";
import { patchSearch } from "../src/lib/url-filters.ts";

const clean = (o) => JSON.parse(JSON.stringify(o));
const products = (s, canManage = true) => clean(productQueryFrom(new URLSearchParams(s), canManage));
const stock = (s, canManage = true) => clean(stockQueryFrom(new URLSearchParams(s), canManage));
const PRODUCTS = { status: "all", sort: "name", order: "asc", page: 1, pageSize: 20 };
const STOCK = { page: 1, pageSize: 25 };

test("produtos: cada filtro da URL chega à consulta, sozinho ou combinado", () => {
  assert.deepEqual(products(""), PRODUCTS);
  for (const [s, q] of [
    ["?busca=+camisa+", { search: "camisa" }],
    ["?categoria=3", { categoryId: 3 }],
    ["?situacao=inactive", { status: "inactive" }],
    ["?estoque=low_stock", { availability: "low_stock" }],
    ["?visibilidade=store_only", { visibility: "store_only" }],
    ["?tipo=KIT", { type: "KIT" }],
    ["?ordem=salePrice-desc", { sort: "salePrice", order: "desc" }],
    ["?pagina=2", { page: 2 }],
  ]) assert.deepEqual(products(s), { ...PRODUCTS, ...q }, s);
  assert.deepEqual(products("?busca=a&categoria=3&situacao=active&estoque=in_stock&visibilidade=site&ordem=stock-asc&pagina=4"), {
    search: "a", categoryId: 3, status: "active", availability: "in_stock", visibility: "site", sort: "stock", order: "asc", page: 4, pageSize: 20,
  });
});

test("estoque: cada filtro da URL chega à consulta, sozinho ou combinado", () => {
  assert.deepEqual(stock(""), STOCK);
  for (const [s, q] of [
    ["?busca=SKU-1", { search: "SKU-1" }],
    ["?categoria=3", { categoryId: 3 }],
    ["?cor=Azul", { color: "Azul" }],
    ["?tamanho=GG", { size: "GG" }],
    ["?estoque=disponiveis", { availability: "available" }],
    ["?estoque=baixo", { availability: "low" }],
    ["?estoque=esgotados", { availability: "out" }],
    ["?situacao=inativos", { status: "inactive" }],
    ["?situacao=todos", { status: "all" }],
    ["?situacao=ativos", {}],
  ]) assert.deepEqual(stock(s), { ...STOCK, ...q }, s);
  assert.deepEqual(stock("?cor=Azul&tamanho=M&estoque=baixo&situacao=todos&pagina=2"), { color: "Azul", size: "M", availability: "low", status: "all", page: 2, pageSize: 25 });
});

test("vendedor: a situação na URL não vale, e os demais filtros sim", () => {
  const { status, ...rest } = PRODUCTS;
  assert.equal(status, "all");
  assert.deepEqual(products("?situacao=inactive&estoque=in_stock", false), { ...rest, availability: "in_stock" });
  assert.equal(productFiltersFrom(new URLSearchParams("?situacao=inactive"), false).status, "all");
  assert.deepEqual(stock("?situacao=todos&cor=Azul", false), { ...STOCK, color: "Azul" });
  assert.equal(stockFiltersFrom(new URLSearchParams("?situacao=todos"), false).status, "");
});

test("valores inválidos na URL são ignorados nos campos e na consulta", () => {
  assert.deepEqual(products("?categoria=x&situacao=nada&estoque=1&visibilidade=2&tipo=3&ordem=toString&pagina=-1"), PRODUCTS);
  assert.deepEqual(stock("?categoria=1.5&estoque=constructor&situacao=nada&pagina=abc"), STOCK);
});

test("trocar um filtro preserva os outros; valor vazio remove a restrição", () => {
  const s = patchSearch("?busca=a&situacao=active&pagina=3", { pagina: null, situacao: "" });
  assert.equal(s, "?busca=a");
  assert.equal(patchSearch(s, { busca: "" }), "");
});

const HISTORY = { page: 1, pageSize: 30 };
const start = (d) => new Date(`${d}T00:00:00`).toISOString();
const end = (d) => new Date(`${d}T23:59:59.999`).toISOString();

test("histórico: cada filtro da URL chega à consulta, sozinho ou combinado", () => {
  const q = (s) => clean(movementQueryFrom(new URLSearchParams(s)));
  assert.deepEqual(q(""), HISTORY);
  for (const [s, e] of [
    ["?busca=+camisa+", { search: "camisa" }],
    ["?variante=7&rotulo=Camisa", { variantId: 7 }],
    ["?pedido=9", { orderId: 9 }],
    ["?tipo=SALE", { type: "SALE" }],
    ["?responsavel=3", { userId: 3 }],
    ["?cor=Azul", { color: "Azul" }],
    ["?tamanho=GG", { size: "GG" }],
    ["?de=2026-12-23", { from: start("2026-12-23") }],
    ["?ate=2026-12-23", { to: end("2026-12-23") }],
    ["?tipo=LOSS&responsavel=1&de=2026-12-01&ate=2026-12-02&pagina=3", { type: "LOSS", userId: 1, from: start("2026-12-01"), to: end("2026-12-02"), page: 3 }],
  ]) assert.deepEqual(q(s), { ...HISTORY, ...e }, s);
  assert.deepEqual(q("?variante=x&pedido=0&tipo=toString&responsavel=-1&de=2026-02-31&ate=ontem&pagina=0"), HISTORY);
  assert.equal(movementFiltersFrom(new URLSearchParams("?de=2026-02-31")).from, "");
});

test("reservas: cada filtro da URL chega à consulta, sozinho ou combinado", () => {
  const q = (s) => clean(reservationQueryFrom(new URLSearchParams(s)));
  assert.deepEqual(q(""), HISTORY);
  assert.deepEqual(q("?pedido=12&busca=bone&situacao=EXPIRED&de=2026-12-01&ate=2026-12-02&pagina=2"), {
    orderId: 12, search: "bone", status: "EXPIRED", from: start("2026-12-01"), to: end("2026-12-02"), page: 2, pageSize: 30,
  });
  assert.deepEqual(q("?pedido=abc&situacao=ativa&de=1&ate=2026-13-01"), HISTORY);
});
