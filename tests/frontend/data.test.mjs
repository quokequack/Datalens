import test from "node:test";
import assert from "node:assert/strict";

import {
  buildResultsTable,
  exportFilename,
  formatValue,
  metricLabel,
  parseJSON,
  stringifyJSON,
  toCSV,
} from "../../app/static/data.mjs";

test("JSON keeps unsafe integers exact and numeric strings textual", () => {
  const parsed = parseJSON('{"safe":9007199254740991,"first":9007199254740992,"second":9007199254740993,"negative":-9007199254740993,"code":"9007199254740993","decimal":1.25,"exponent":1.2e3}');
  assert.equal(parsed.safe, Number.MAX_SAFE_INTEGER);
  assert.equal(parsed.first, 9007199254740992n);
  assert.equal(parsed.second, 9007199254740993n);
  assert.equal(parsed.negative, -9007199254740993n);
  assert.equal(parsed.code, "9007199254740993");
  assert.equal(parsed.decimal, 1.25);
  assert.equal(parsed.exponent, 1200);
});

test("JSON parses escaped quotes, backslashes, Unicode and nested structures", () => {
  const source = '{"name":"Andr\\u00e9","message":"aspas \\" e \\\\","nested":[true,false,null,{"text":"\\n9007199254740993"}]}';
  assert.deepEqual(parseJSON(source), JSON.parse(source));
  assert.equal(Object.is(parseJSON("-0"), -0), true);
  assert.deepEqual(parseJSON(" \t\r\n[0, 2.5, -3, 1e-5]\n"), [0, 2.5, -3, 1e-5]);
});

test("JSON creates ordinary own properties without prototype pollution", () => {
  const parsed = parseJSON('{"__proto__":{"polluted":true},"constructor":"data","a":1,"a":2}');
  assert.equal(Object.getPrototypeOf(parsed), Object.prototype);
  assert.equal(Object.hasOwn(parsed, "__proto__"), true);
  assert.equal(parsed.__proto__.polluted, true);
  assert.equal({}.polluted, undefined);
  assert.equal(parsed.constructor, "data");
  assert.equal(parsed.a, 2);
});

test("JSON rejects malformed documents instead of accepting partial data", () => {
  for (const source of ["", "01", "[1,]", '{"a":1,}', "{a:1}", '{"a" 1}', "truefalse", '"unfinished', '"bad\\q"', "[1 2]", "NaN", "undefined", "1.2.3", "[1]\v"]) {
    assert.throws(() => parseJSON(source), SyntaxError, source);
  }
});

test("JSON serialization round-trips large integers without quotes or rounding", () => {
  const value = { first: 9007199254740992n, second: 9007199254740993n, negative: -9007199254740993n, code: "00123", list: [null, true] };
  const serialized = stringifyJSON(value);
  assert.match(serialized, /"second": 9007199254740993/);
  assert.doesNotMatch(serialized, /"second": "/);
  assert.deepEqual(parseJSON(serialized), value);
  assert.equal(stringifyJSON(9007199254740993n, 0), "9007199254740993");
});

test("normal JSON serialization matches native whitespace and missing-value rules", () => {
  const value = { name: "André", list: [1, undefined, null, false], nested: { absent: undefined, amount: 1.5 }, nonFinite: Infinity };
  for (const spacing of [0, 2, 4, "\t"]) assert.equal(stringifyJSON(value, spacing), JSON.stringify(value, null, spacing));
  assert.equal(stringifyJSON(new Date("2026-11-27T00:00:00Z")), '"2026-11-27T00:00:00.000Z"');
  const circular = {};
  circular.self = circular;
  assert.throws(() => stringifyJSON(circular), TypeError);
});

test("formatting uses pt-BR while preserving large integer labels", () => {
  assert.equal(formatValue(1234.56), "1.234,56");
  assert.equal(formatValue(9007199254740993n), "9.007.199.254.740.993");
  assert.equal(formatValue("00123"), "00123");
  assert.equal(formatValue(true), "Sim");
  assert.equal(formatValue(false), "Não");
  for (const value of [null, undefined, NaN, Infinity]) assert.equal(formatValue(value), "Sem valor");
  assert.notEqual(formatValue(0.000000001), "0");
});

test("metric labels describe their operation and source column", () => {
  assert.equal(metricLabel({ operation: "sum", column: "valor" }), "Soma · valor");
  assert.equal(metricLabel({ operation: "row_count", column: null }), "Quantidade de registros");
  assert.equal(metricLabel({ operation: "distinct_count", column: "setor" }), "Valores distintos · setor");
});

function groupedResponse() {
  return {
    filename: "vendas.csv",
    query_result: {
      query: {
        group_by: [{ column: "codigo" }],
        metrics: [{ operation: "row_count", column: null }, { operation: "sum", column: "valor" }],
      },
      percentage_base: 3,
      filtered_rows: 3,
      groups: [
        { keys: { codigo: 9007199254740993n }, row_count: 2, percentage: 2 / 3 * 100,
          metrics: [{ operation: "row_count", column: null, value: 2 }, { operation: "sum", column: "valor", value: 1234.56 }] },
        { keys: { codigo: null }, row_count: 1, percentage: 1 / 3 * 100,
          metrics: [{ operation: "row_count", column: null, value: 1 }, { operation: "sum", column: "valor", value: null }] },
      ],
    },
  };
}

test("grouped tables keep raw values and omit the duplicate row-count metric", () => {
  const table = buildResultsTable(groupedResponse());
  assert.deepEqual(table.headers, ["codigo", "Registros", "Percentual (%)", "Soma · valor"]);
  assert.equal(table.rows[0][0], 9007199254740993n);
  assert.equal(table.rows[0][3], 1234.56);
  assert.equal(table.rows[1][0], null);
  assert.equal(table.rows[1][3], null);
  assert.match(table.caption, /3 registros/);
});

test("a grouped query without matching rows keeps columns and an empty table", () => {
  const response = groupedResponse();
  response.query_result.groups = [];
  response.query_result.filtered_rows = 0;
  response.query_result.percentage_base = 0;
  const table = buildResultsTable(response);
  assert.equal(table.headers.length, 4);
  assert.deepEqual(table.rows, []);
});

test("ungrouped metrics produce export rows matching the calculated values", () => {
  const response = { query_result: {
    query: { group_by: [] }, filtered_rows: 5,
    metrics: [{ operation: "row_count", column: null, value: 5 }, { operation: "mean", column: "valor", value: 12.5 }],
  } };
  const table = buildResultsTable(response);
  assert.deepEqual(table.headers, ["Cálculo", "Coluna", "Resultado"]);
  assert.deepEqual(table.rows, [["Quantidade de registros", "Todos os registros", 5], ["Média", "valor", 12.5]]);
  response.query_result.filtered_rows = 0;
  assert.deepEqual(buildResultsTable(response).rows, []);
});

test("summary-only responses can export the original summary statistics", () => {
  const table = buildResultsTable({ analysis: {
    total_registros: 2, preenchidos_por_coluna: { valor: 2 }, distintos_por_coluna: { valor: 2 },
    estatisticas: { valor: { sum: 30, mean: 15, median: 15, min: 10, max: 20 } },
  } });
  assert.deepEqual(table.rows[0], ["Quantidade de registros", "Todos os registros", 2]);
  assert.ok(table.rows.some((row) => row[0] === "Soma" && row[1] === "valor" && row[2] === 30));
});

test("CSV uses BOM, semicolons, CRLF, escaped quotes and Portuguese decimal values", () => {
  const csv = toCSV({ headers: ["nome", "valor", "observação"], rows: [["André", 1234.56, 'linha 1; "texto"\nlinha 2'], ["00123", null, true]] });
  assert.equal(csv, '\uFEFFnome;valor;observação\r\nAndré;1234,56;"linha 1; ""texto""\nlinha 2"\r\n00123;;Sim\r\n');
});

test("CSV makes formula-like strings literal while preserving numeric negatives", () => {
  const csv = toCSV({ headers: ["=unsafe", "valor"], rows: [["=1+1", -12.5], ["  +SUM(A1)", -9007199254740993n], ["@name", "-12"], ["\tvalue", 0]] });
  assert.equal(csv, "\uFEFF'=unsafe;valor\r\n'=1+1;-12,5\r\n'  +SUM(A1);-9007199254740993\r\n'@name;'-12\r\n'\tvalue;0\r\n");
});

test("CSV and JSON exports keep adjacent large integer groups distinct", () => {
  const response = groupedResponse();
  const csv = toCSV(buildResultsTable(response));
  assert.match(csv, /9007199254740993/);
  const exported = parseJSON(stringifyJSON(response));
  assert.equal(exported.query_result.groups[0].keys.codigo, 9007199254740993n);
});

test("export filenames preserve Unicode while removing unsafe path characters", () => {
  assert.equal(exportFilename("relatório.csv", "json"), "relatório-resultados.json");
  assert.equal(exportFilename("pasta/valores.xlsx", ".csv"), "pasta_valores-resultados.csv");
  assert.equal(exportFilename(".csv", "csv"), "analise-resultados.csv");
  assert.throws(() => exportFilename("data.csv", "../json"), TypeError);
});
