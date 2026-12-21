import assert from "node:assert/strict";
import { test } from "node:test";
import { addColors, addSizes, applyDefaultCost, cellKey, emptyGrid, individualCostCount, presentCells, SIZE_GROUPS } from "../src/components/admin/catalog/grid.ts";

const defaults = { costPrice: "40,00", minimumStock: "2" };

function filledGrid() {
  let g = addSizes(emptyGrid(), ["P", "M"], defaults);
  g = addColors(g, ["Preto"], defaults);
  g.cells[cellKey("Preto", "P")].initialStock = "5";
  g.cells[cellKey("Preto", "M")].initialStock = "3";
  return g;
}

test("adicionar cores preserva quantidades e cria uma linha por cor", () => {
  const g = addColors(filledGrid(), ["Branco", "azul-marinho", " preto "], defaults);
  assert.deepEqual(g.colors, ["Preto", "Branco", "Azul-Marinho"]); // "preto" duplicado pela normalização
  assert.equal(g.cells[cellKey("Preto", "P")].initialStock, "5");
  assert.equal(g.cells[cellKey("Preto", "M")].initialStock, "3");
  assert.equal(g.cells[cellKey("Branco", "M")].initialStock, "0");
  assert.equal(presentCells(g).length, 6);
});

test("cores personalizadas e bicolores", () => {
  const g = addColors(emptyGrid(), ["preto-branco", "Off-white", "vinho"], defaults);
  assert.deepEqual(g.colors, ["Preto-Branco", "Off-White", "Vinho"]);
});

test("conjunto de tamanhos em um clique, sem duplicar e sem perder dados", () => {
  const before = filledGrid();
  const g = addSizes(before, SIZE_GROUPS[0].sizes, defaults);
  assert.deepEqual(g.sizes, ["P", "M", "PP", "G", "GG", "XG"]);
  assert.equal(g.cells[cellKey("Preto", "P")].initialStock, "5");
  assert.equal(presentCells(g).length, 6);
  assert.equal(addSizes(emptyGrid(), SIZE_GROUPS[2].sizes, defaults).sizes[0], "ÚNICO");
  // The original grid object is not mutated.
  assert.deepEqual(before.sizes, ["P", "M"]);
});

test("combinação removida continua inexistente ao adicionar tamanhos", () => {
  const g = filledGrid();
  delete g.cells[cellKey("Preto", "M")];
  const next = addSizes(addColors(g, ["Rosa"], defaults), ["G"], defaults);
  assert.equal(next.cells[cellKey("Preto", "M")], undefined);
  assert.ok(next.cells[cellKey("Rosa", "M")]);
});

test("custo padrão não sobrescreve custos individuais sem confirmação", () => {
  let g = filledGrid();
  g.cells[cellKey("Preto", "M")].costPrice = "55,00"; // individual
  g = applyDefaultCost(g, "40,00", "42,00");
  assert.equal(g.cells[cellKey("Preto", "P")].costPrice, "42,00");
  assert.equal(g.cells[cellKey("Preto", "M")].costPrice, "55,00");
  assert.equal(individualCostCount(g, "42,00"), 1);
  g = applyDefaultCost(g, "42,00", "42,00", true);
  assert.equal(g.cells[cellKey("Preto", "M")].costPrice, "42,00");
  assert.equal(individualCostCount(g, "42,00"), 0);
});

test("custo em branco segue o padrão; formatos equivalentes também", () => {
  let g = addColors(addSizes(emptyGrid(), ["M"], { costPrice: "", minimumStock: "2" }), ["Verde"], { costPrice: "", minimumStock: "2" });
  g = applyDefaultCost(g, "", "39,9");
  assert.equal(g.cells[cellKey("Verde", "M")].costPrice, "39,9");
  g = applyDefaultCost(g, "39,90", "45,00"); // "39,9" == "39,90"
  assert.equal(g.cells[cellKey("Verde", "M")].costPrice, "45,00");
});

test("custo de variação com movimentações nunca é alterado pelo custo padrão", () => {
  let g = filledGrid();
  const locked = g.cells[cellKey("Preto", "P")];
  locked.variantId = 10;
  locked.hasHistory = true;
  g = applyDefaultCost(g, "40,00", "50,00");
  assert.equal(g.cells[cellKey("Preto", "P")].costPrice, "40,00");
  assert.equal(g.cells[cellKey("Preto", "M")].costPrice, "50,00");
  g = applyDefaultCost(g, "50,00", "60,00", true);
  assert.equal(g.cells[cellKey("Preto", "P")].costPrice, "40,00");
  assert.equal(individualCostCount(g, "60,00"), 0);
});
