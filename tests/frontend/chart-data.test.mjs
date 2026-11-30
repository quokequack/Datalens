import test from "node:test";
import assert from "node:assert/strict";

import {
  comparisonModel,
  compositionModel,
  percentage,
  qualityModel,
  sumCounts,
} from "../../app/static/chart-data.mjs";

function groupedResponse(counts, { base, excluded = 0 } = {}) {
  return {
    analysis: { total_registros: counts.reduce((sum, count) => sum + count, 0) + excluded },
    query_result: {
      query: { group_by: [{ column: "setor" }] },
      percentage_base: base ?? counts.reduce((sum, count) => sum + count, 0),
      excluded_group_rows: excluded,
      groups: counts.map((count, index) => ({
        keys: { setor: `Setor ${index + 1}` }, row_count: count,
        metrics: [{ operation: "sum", column: "valor", value: -1000 - index }],
      })),
    },
  };
}

test("composition uses record counts independently of negative selected measures", () => {
  const response = groupedResponse([3, 3, 2, 2, 2]);
  const original = structuredClone(response);
  const model = compositionModel(response);
  assert.equal(model.kind, "groups");
  assert.equal(model.total, 12);
  assert.deepEqual(model.slices.map((slice) => slice.count), [3, 3, 2, 2, 2]);
  assert.deepEqual(model.slices.map((slice) => slice.label), ["Setor 1", "Setor 2", "Setor 3", "Setor 4", "Setor 5"]);
  assert.equal(model.slices[0].percentage, 25);
  assert.deepEqual(response, original);
});

test("top-five composition aggregates every remaining group over the complete base", () => {
  const response = groupedResponse([1, 2, 3, 4, 5, 6, 7, 8]);
  const model = compositionModel(response);
  assert.equal(model.total, 36);
  assert.equal(model.totalGroups, 8);
  assert.equal(model.combinedGroups, 3);
  assert.deepEqual(model.slices.map((slice) => slice.count), [8, 7, 6, 5, 4, 6]);
  assert.match(model.slices.at(-1).label, /Outros.*3 grupos/);
  assert.equal(model.slices.reduce((sum, slice) => sum + slice.count, 0), 36);
  assert.ok(Math.abs(model.slices.at(-1).percentage - 100 / 6) < 1e-10);
});

test("composition keeps the full base even when the comparison only shows twenty groups", () => {
  const response = groupedResponse(Array.from({ length: 32 }, () => 1));
  const comparison = comparisonModel(response);
  const composition = compositionModel(response);
  assert.equal(comparison.entries.length, 20);
  assert.equal(comparison.total, 32);
  assert.equal(composition.total, 32);
  assert.equal(composition.slices.at(-1).count, 27);
  assert.equal(composition.slices[0].percentage, 100 / 32);
  assert.equal(composition.slices.at(-1).percentage, 27 / 32 * 100);
});

test("null groups and exclusions follow the backend's percentage base", () => {
  const included = groupedResponse([3, 2]);
  included.query_result.groups[1].keys.setor = null;
  const includedModel = compositionModel(included);
  assert.equal(includedModel.slices[1].label, "Sem valor");
  assert.equal(includedModel.slices[1].percentage, 40);
  const excluded = groupedResponse([3], { base: 3, excluded: 2 });
  const excludedModel = compositionModel(excluded);
  assert.equal(excludedModel.total, 3);
  assert.equal(excludedModel.excludedRows, 2);
  assert.equal(excludedModel.slices[0].percentage, 100);
});

test("all excluded groups retain an empty base rather than creating a full circle", () => {
  const model = compositionModel(groupedResponse([], { base: 0, excluded: 5 }));
  assert.equal(model.total, 0);
  assert.equal(model.excludedRows, 5);
  assert.deepEqual(model.slices, []);
});

function cellResponse() {
  return {
    analysis: {
      total_registros: 3,
      preenchidos_por_coluna: { nome: 3, valor: 2 },
      nulos_por_coluna: { nome: 0, valor: 1 },
    },
    query_result: { query: { group_by: [] } },
  };
}

test("ungrouped composition measures cells over all selected columns", () => {
  const response = cellResponse();
  const quality = qualityModel(response);
  const composition = compositionModel(response);
  assert.equal(quality.totalColumns, 2);
  assert.equal(quality.records, 3);
  assert.deepEqual(quality.columns, [
    { name: "nome", filled: 3, missing: 0, total: 3 },
    { name: "valor", filled: 2, missing: 1, total: 3 },
  ]);
  assert.equal(composition.kind, "cells");
  assert.equal(composition.total, 6);
  assert.deepEqual(composition.slices.map((slice) => slice.count), [5, 1]);
  assert.equal(composition.slices[0].percentage, 5 / 6 * 100);
});

test("the quality limit never truncates cell totals used by composition", () => {
  const response = cellResponse();
  response.analysis.preenchidos_por_coluna = Object.fromEntries(Array.from({ length: 15 }, (_, index) => [`coluna ${index}`, 2]));
  response.analysis.nulos_por_coluna = Object.fromEntries(Array.from({ length: 15 }, (_, index) => [`coluna ${index}`, 1]));
  const quality = qualityModel(response);
  const composition = compositionModel(response);
  assert.equal(quality.columns.length, 12);
  assert.equal(quality.totalColumns, 15);
  assert.equal(quality.totalFilled, 30);
  assert.equal(quality.totalMissing, 15);
  assert.equal(composition.total, 45);
  assert.deepEqual(composition.slices.map((slice) => slice.count), [30, 15]);
});

test("completeness and totals preserve integers beyond the safe number range", () => {
  const model = qualityModel({ analysis: {
    total_registros: 9007199254740993n,
    preenchidos_por_coluna: { codigo: 9007199254740992n },
    nulos_por_coluna: { codigo: 1 },
  } });
  assert.equal(model.totalCells, 9007199254740993n);
  assert.equal(model.columns[0].filled, 9007199254740992n);
  assert.equal(sumCounts([9007199254740991, 2]), 9007199254740993n);
  assert.ok(percentage(9007199254740992n, 9007199254740993n) <= 100);
});

test("an empty filtered selection has zero cells and defined zero percentages", () => {
  const response = { analysis: {
    total_registros: 0,
    preenchidos_por_coluna: { nome: 0, valor: 0 }, nulos_por_coluna: { nome: 0, valor: 0 },
  } };
  const model = compositionModel(response);
  assert.equal(model.total, 0);
  assert.deepEqual(model.slices.map((slice) => slice.percentage), [0, 0]);
  assert.equal(comparisonModel(response).kind, "quality");
});

test("period comparison sorts actual dates, preserves elapsed time and keeps missing measures", () => {
  const response = {
    query_result: {
      query: { group_by: [{ column: "data", period: "day" }] },
      groups: [
        { keys: { data: "2026-11-10" }, row_count: 1, metrics: [{ operation: "sum", column: "valor", value: 9007199254740993n }] },
        { keys: { data: null }, row_count: 1, metrics: [{ operation: "sum", column: "valor", value: 100 }] },
        { keys: { data: "2026-11-01" }, row_count: 1, metrics: [{ operation: "sum", column: "valor", value: null }] },
        { keys: { data: "2026-11-02" }, row_count: 1, metrics: [{ operation: "sum", column: "valor", value: -25 }] },
      ],
    },
  };
  const original = structuredClone(response);
  const model = comparisonModel(response, { operation: "sum", column: "valor" });
  assert.equal(model.kind, "line");
  assert.deepEqual(model.entries.map((entry) => entry.label), ["2026-11-01", "2026-11-02", "2026-11-10"]);
  assert.deepEqual(model.entries.map((entry) => entry.value), [null, -25, 9007199254740993n]);
  assert.equal(model.entries[2].time - model.entries[0].time, (model.entries[1].time - model.entries[0].time) * 9);
  assert.equal(model.missingDates, 1);
  assert.deepEqual(response, original);
});

test("category comparison retains occurrence order and the exact selected measure", () => {
  const response = groupedResponse([2, 10, 4]);
  response.query_result.groups[1].metrics[0].value = 9007199254740993n;
  const model = comparisonModel(response, { operation: "sum", column: "valor" });
  assert.deepEqual(model.entries.map((entry) => entry.label), ["Setor 1", "Setor 2", "Setor 3"]);
  assert.equal(model.entries[1].value, 9007199254740993n);
  assert.equal(model.label, "Soma · valor");
});
