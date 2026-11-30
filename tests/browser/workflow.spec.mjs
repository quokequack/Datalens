import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { parseJSON } from "../../app/static/data.mjs";

const simpleCSV = Buffer.from("categoria,valor\nQA Norte,10\nQA Sul,20\n", "utf8");
const brazilianCSV = Buffer.from([
  "Relatório QA — valores exclusivos de teste",
  "codigo;setor;data;valor",
  "001;QA Norte;01/11/2026;1.000,00",
  "002;QA Sul;02/11/2026;2.000,00",
  "003;QA Norte;01/12/2026;500,00",
  "004;QA Sul;02/12/2026;750,00",
].join("\n"), "utf8");
const dashboardCSV = Buffer.from([
  "categoria,valor,observacao",
  "QA Norte,1000,QA validado",
  "QA Sul,-200,QA validado",
  "QA Leste,0,QA validado",
  "QA Oeste,300,",
  "QA Centro,1250,QA validado",
  "QA Norte,500,QA validado",
  "QA Sul,-50,",
  "QA Leste,0,QA validado",
  "QA Oeste,100,QA validado",
  "QA Centro,250,",
  "QA Norte,0,QA validado",
  "QA Sul,100,QA validado",
].join("\n"), "utf8");

let workbook;
test.beforeAll(() => {
  const python = fileURLToPath(new URL("../../.env/bin/python", import.meta.url));
  workbook = execFileSync(python, ["-c", [
    "from io import BytesIO",
    "import sys",
    "from openpyxl import Workbook",
    "book = Workbook()",
    "summary = book.active",
    "summary.title = 'Resumo QA'",
    "summary.append(['ignorar'])",
    "summary.append(['QA resumo'])",
    "sales = book.create_sheet('Vendas QA')",
    "sales.append(['Relatório QA de teste'])",
    "sales.append(['codigo', 'valor'])",
    "sales.append(['00123', 10])",
    "sales.append(['00456', 20])",
    "buffer = BytesIO()",
    "book.save(buffer)",
    "book.close()",
    "sys.stdout.buffer.write(buffer.getvalue())",
  ].join("\n")]);
});

async function chooseFile(page, buffer = simpleCSV, name = "qa-planilha.csv") {
  const responsePromise = page.waitForResponse((response) =>
    response.url().includes("/imports/preview") && response.request().method() === "POST");
  await page.getByLabel("Selecionar planilha", { exact: true }).setInputFiles({
    name, mimeType: name.endsWith(".xlsx")
      ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
      : "text/csv",
    buffer,
  });
  await responsePromise;
  await expect(page.locator('[data-pane="preview"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "Atualizar prévia", exact: true })).toBeEnabled();
}

async function refreshPreview(page) {
  const responsePromise = page.waitForResponse((response) =>
    response.url().includes("/imports/preview") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Atualizar prévia", exact: true }).click();
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  await expect(page.getByRole("button", { name: "Usar esta leitura", exact: true })).toBeEnabled();
}

async function confirmReading(page) {
  await page.getByRole("button", { name: "Usar esta leitura", exact: true }).click();
  await expect(page.locator('[data-pane="query"]')).toBeVisible();
}

async function calculate(page) {
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/analyses") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Calcular resultados", exact: true }).click();
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  await expect(page.locator('[data-pane="results"]')).toBeVisible();
  return parseJSON(await response.text());
}

async function downloadedText(page, buttonName) {
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: buttonName, exact: true }).click();
  const download = await downloadPromise;
  expect(await download.failure()).toBeNull();
  return { text: await readFile(await download.path(), "utf8"), name: download.suggestedFilename() };
}

test("CSV brasileiro: conferir tipos, filtrar, agrupar e baixar os mesmos resultados", async ({ page }, testInfo) => {
  await page.goto("/");
  await chooseFile(page, brazilianCSV, "qa-vendas.csv");
  await page.getByLabel("Linha do cabeçalho", { exact: true }).fill("2");
  await page.getByLabel("Separador das colunas", { exact: true }).selectOption(";");
  await page.getByLabel("Separador decimal", { exact: true }).selectOption(",");
  await page.getByLabel("Separador de milhar", { exact: true }).selectOption(".");
  await page.getByLabel("Formato das datas", { exact: true }).selectOption("%d/%m/%Y");
  await refreshPreview(page);
  await page.getByLabel("Tipo da coluna codigo", { exact: true }).selectOption("text");
  await page.getByLabel("Tipo da coluna valor", { exact: true }).selectOption("number");
  await page.getByLabel("Tipo da coluna data", { exact: true }).selectOption("date");
  await refreshPreview(page);
  await expect(page.getByRole("region", { name: "Prévia dos dados", exact: true })).toContainText("001");
  await confirmReading(page);

  await page.getByRole("button", { name: "Adicionar agrupamento", exact: true }).click();
  await page.getByLabel("Coluna do agrupamento 1", { exact: true }).selectOption("setor");
  await page.getByLabel("Operação do cálculo 1", { exact: true }).selectOption("sum");
  await page.getByLabel("Coluna do cálculo 1", { exact: true }).selectOption("valor");
  await page.locator("#filters-details > summary").click();
  await page.getByRole("button", { name: "Adicionar filtro", exact: true }).click();
  await page.getByLabel("Coluna do filtro 1", { exact: true }).selectOption("setor");
  await page.getByLabel("Operador do filtro 1", { exact: true }).selectOption("eq");
  await page.getByLabel("Valor do filtro 1", { exact: true }).fill("QA Norte");

  const response = await calculate(page);
  expect(response.analysis.total_registros).toBe(2);
  expect(response.query_result.filtered_rows).toBe(2);
  expect(response.query_result.metrics).toContainEqual({ operation: "sum", column: "valor", value: 1500 });
  await expect(page.locator("#result-kpis")).toContainText("2");
  await expect(page.locator("#global-metrics")).toContainText("1.500");
  const table = page.getByRole("region", { name: "Tabela de resultados", exact: true });
  await expect(table).toContainText("QA Norte");
  await expect(table).toContainText("1.500");
  await expect(table).not.toContainText("QA Sul");
  await page.screenshot({ path: testInfo.outputPath("desktop-results.png"), fullPage: true });

  const csv = await downloadedText(page, "Baixar CSV");
  expect(csv.name).toMatch(/\.csv$/);
  const rows = csv.text.replace(/^\uFEFF/u, "").trim().split(/\r?\n/u);
  expect(rows).toHaveLength(2);
  expect(rows[1]).toContain("QA Norte");
  expect(rows[1]).toContain("1500");
  expect(csv.text).not.toContain("QA Sul");
  const json = await downloadedText(page, "Baixar JSON");
  expect(json.name).toMatch(/\.json$/);
  const exported = JSON.parse(json.text);
  expect(exported.query_result.query.filters).toContainEqual({ column: "setor", operator: "eq", value: "QA Norte" });
  expect(exported.query_result.metrics).toEqual(response.query_result.metrics);
  expect(exported.query_result.groups).toEqual(response.query_result.groups);
  expect(exported.analysis.total_registros).toBe(2);
});

test("Excel: escolher aba e cabeçalho preserva códigos com zeros", async ({ page }) => {
  await page.goto("/");
  await chooseFile(page, workbook, "qa-abas.xlsx");
  await page.getByLabel("Aba", { exact: true }).selectOption({ label: "Vendas QA" });
  await page.getByLabel("Linha do cabeçalho", { exact: true }).fill("2");
  await refreshPreview(page);
  await expect(page.getByRole("region", { name: "Prévia dos dados", exact: true })).toContainText("00123");
  await expect(page.getByRole("region", { name: "Prévia dos dados", exact: true })).toContainText("00456");
  await page.getByLabel("Tipo da coluna codigo", { exact: true }).selectOption("text");
  await refreshPreview(page);
  await confirmReading(page);
  const response = await calculate(page);
  expect(response.import_info.selected_sheet).toBe("Vendas QA");
  expect(response.import_info.options.header_row).toBe(1);
  expect(response.analysis.total_registros).toBe(2);
});

test("carregamento e erro da API permitem corrigir e tentar novamente", async ({ page }) => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/imports/preview", async (route) => {
    await held;
    await route.fulfill({ status: 422, contentType: "application/json", body: JSON.stringify({
      code: "invalid_csv", detail: "O arquivo QA de teste precisa ser corrigido.",
    }) });
  });
  await page.goto("/");
  await page.getByLabel("Selecionar planilha", { exact: true }).setInputFiles({
    name: "qa-erro.csv", mimeType: "text/csv", buffer: simpleCSV,
  });
  try {
    await expect(page.locator("#status")).toBeVisible();
    await expect(page.getByRole("button", { name: "Usar esta leitura", exact: true })).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByRole("alert")).toContainText("O arquivo QA de teste precisa ser corrigido.");
  await expect(page.locator("#status")).toBeHidden();
  await page.unroute("**/imports/preview");
  await refreshPreview(page);
  await expect(page.getByRole("alert")).toBeHidden();
});

test("falha de rede apresenta erro e libera uma nova tentativa", async ({ page }) => {
  await page.route("**/imports/preview", (route) => route.abort("connectionfailed"));
  await page.goto("/");
  await page.getByLabel("Selecionar planilha", { exact: true }).setInputFiles({
    name: "qa-rede.csv", mimeType: "text/csv", buffer: simpleCSV,
  });
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator("#alert-message")).not.toBeEmpty();
  await expect(page.locator("#status")).toBeHidden();
  await page.unroute("**/imports/preview");
  await refreshPreview(page);
});

test("filtro sem resultados exibe seleção vazia e exporta a mesma consulta", async ({ page }) => {
  await page.goto("/");
  await chooseFile(page);
  await confirmReading(page);
  await page.locator("#filters-details > summary").click();
  await page.getByRole("button", { name: "Adicionar filtro", exact: true }).click();
  await page.getByLabel("Coluna do filtro 1", { exact: true }).selectOption("valor");
  await page.getByLabel("Operador do filtro 1", { exact: true }).selectOption("gt");
  await page.getByLabel("Valor do filtro 1", { exact: true }).fill("9999");
  const response = await calculate(page);
  expect(response.query_result.filtered_rows).toBe(0);
  await expect(page.locator("#result-empty")).toBeVisible();
  await expect(page.locator("#result-empty")).toContainText("Nenhum registro atende aos filtros");
  const exported = JSON.parse((await downloadedText(page, "Baixar JSON")).text);
  expect(exported.query_result.filtered_rows).toBe(0);
  expect(exported.query_result.query.filters[0]).toEqual({ column: "valor", operator: "gt", value: 9999 });
});

test("alterar configuração invalida resultados e trocar arquivo inicia uma nova leitura", async ({ page }) => {
  await page.goto("/");
  await chooseFile(page);
  await confirmReading(page);
  await calculate(page);
  await expect(page.getByRole("button", { name: "Baixar CSV", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Editar consulta", exact: true }).click();
  await page.getByLabel("Operação do cálculo 1", { exact: true }).selectOption("sum");
  await page.getByLabel("Coluna do cálculo 1", { exact: true }).selectOption("valor");
  await expect(page.locator('[data-step="results"]')).toBeDisabled();
  await expect(page.locator("#download-csv")).toBeDisabled();
  await expect(page.locator("#download-json")).toBeDisabled();
  await page.getByRole("button", { name: "Trocar arquivo", exact: true }).click();
  await chooseFile(page, Buffer.from("categoria,valor\nQA Novo,99"), "qa-novo.csv");
  await expect(page.locator("#file-name")).toHaveText("qa-novo.csv");
  await expect(page.getByRole("region", { name: "Prévia dos dados", exact: true })).toContainText("QA Novo");
  await expect(page.locator('[data-step="results"]')).toBeDisabled();
});

test("recarregar limpa o arquivo e a consulta sem guardar dados no navegador", async ({ page }) => {
  await page.goto("/");
  await chooseFile(page);
  await confirmReading(page);
  await calculate(page);
  await page.reload();
  await expect(page.locator('[data-pane="upload"]')).toBeVisible();
  await expect(page.locator("#file-card")).toBeHidden();
  await expect(page.locator('[data-step="query"]')).toBeDisabled();
  expect(await page.locator("#file-input").evaluate((input) => input.files.length)).toBe(0);
  expect(await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })))
    .toEqual({ local: 0, session: 0 });
});

test("mobile de 375px mantém a página sem transbordamento horizontal", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Os números da sua planilha");
  await page.screenshot({ path: testInfo.outputPath("mobile-initial.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await chooseFile(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await confirmReading(page);
  await calculate(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("atalho de teclado e labels permitem acessar os controles principais", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Pular para o conteúdo", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#main")).toBeFocused();
  await chooseFile(page);
  for (const name of ["Linha do cabeçalho", "Separador das colunas", "Separador decimal", "Formato das datas"]) {
    await expect(page.getByLabel(name, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "Usar esta leitura", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Escolha o que calcular.", exact: true })).toBeVisible();
  await expect(page.getByLabel("Operação do cálculo 1", { exact: true })).toBeVisible();
});

test("datas ISO agrupadas por mês exibem os totais no gráfico de linhas mobile", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");
  await chooseFile(page, Buffer.from([
    "data,valor",
    "2026-11-01,100",
    "2026-11-20,200",
    "2026-12-01,50",
    "2026-12-10,75",
  ].join("\n")), "qa-periodos.csv");
  await expect(page.getByLabel("Tipo da coluna data", { exact: true }).locator("option:checked"))
    .toHaveText("Automático (Data)");
  await confirmReading(page);
  await page.getByRole("button", { name: "Adicionar agrupamento", exact: true }).click();
  await page.getByLabel("Coluna do agrupamento 1", { exact: true }).selectOption("data");
  await page.getByLabel("Período do agrupamento 1", { exact: true }).selectOption("month");
  await page.getByLabel("Operação do cálculo 1", { exact: true }).selectOption("sum");
  await page.getByLabel("Coluna do cálculo 1", { exact: true }).selectOption("valor");

  const response = await calculate(page);
  expect(response.query_result.groups.map((group) => group.keys.data)).toEqual(["2026-11", "2026-12"]);
  expect(response.query_result.groups.map((group) => group.metrics[0].value)).toEqual([300, 125]);
  await page.getByLabel("Medida do gráfico", { exact: true }).selectOption({ label: "Soma · valor" });
  const chart = page.getByRole("img", { name: /Gráfico de linhas: Soma · valor por período/u });
  await expect(chart).toBeVisible();
  await expect(chart).toContainText("2026-11");
  await expect(chart).toContainText("2026-12");
  await expect(chart).toContainText("300");
  await expect(chart).toContainText("125");
  const table = page.getByRole("region", { name: "Tabela de resultados", exact: true });
  await expect(table.getByRole("row").filter({ hasText: "2026-11" })).toContainText("300");
  await expect(table.getByRole("row").filter({ hasText: "2026-12" })).toContainText("125");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("mobile-results.png"), fullPage: true });
});

test("inteiros grandes permanecem distintos na tela, nas exportações e no filtro numérico", async ({ page }) => {
  await page.goto("/");
  await chooseFile(page, Buffer.from([
    "category,amount",
    "9007199254740992,10",
    "9007199254740993,20",
    ",30",
  ].join("\n")), "qa-inteiros.csv");
  await confirmReading(page);
  await page.getByRole("button", { name: "Adicionar agrupamento", exact: true }).click();
  await page.getByLabel("Coluna do agrupamento 1", { exact: true }).selectOption("category");
  await page.getByLabel("Operação do cálculo 1", { exact: true }).selectOption("sum");
  await page.getByLabel("Coluna do cálculo 1", { exact: true }).selectOption("amount");
  await calculate(page);

  const table = page.getByRole("region", { name: "Tabela de resultados", exact: true });
  await expect(table).toContainText("9.007.199.254.740.992");
  await expect(table).toContainText("9.007.199.254.740.993");
  const csv = await downloadedText(page, "Baixar CSV");
  const csvRows = csv.text.replace(/^\uFEFF/u, "").trim().split(/\r?\n/u);
  expect(csvRows).toHaveLength(4);
  expect(csvRows[1]).toMatch(/^9007199254740992;/u);
  expect(csvRows[2]).toMatch(/^9007199254740993;/u);
  const exportedText = (await downloadedText(page, "Baixar JSON")).text;
  expect(exportedText).toContain("9007199254740992");
  expect(exportedText).toContain("9007199254740993");
  const exported = parseJSON(exportedText);
  expect(exported.query_result.groups.map((group) => group.keys.category))
    .toEqual([9007199254740992n, 9007199254740993n, null]);
  expect(exported.query_result.groups.map((group) => group.metrics[0].value)).toEqual([10, 20, 30]);

  await page.getByRole("button", { name: "Editar consulta", exact: true }).click();
  await page.locator("#filters-details > summary").click();
  await page.getByRole("button", { name: "Adicionar filtro", exact: true }).click();
  await page.getByLabel("Coluna do filtro 1", { exact: true }).selectOption("category");
  await page.getByLabel("Operador do filtro 1", { exact: true }).selectOption("eq");
  await page.getByLabel("Valor do filtro 1", { exact: true }).fill("9007199254740993");
  const filteredResponse = await calculate(page);
  expect(filteredResponse.query_result.query.filters[0].value).toBe(9007199254740993n);
  expect(filteredResponse.query_result.filtered_rows).toBe(1);
  expect(filteredResponse.query_result.metrics).toContainEqual({ operation: "sum", column: "amount", value: 20 });
  await expect(table).toContainText("9.007.199.254.740.993");
  await expect(table).not.toContainText("9.007.199.254.740.992");
  const filteredExport = parseJSON((await downloadedText(page, "Baixar JSON")).text);
  expect(filteredExport.query_result.query.filters[0].value).toBe(9007199254740993n);
  expect(filteredExport.query_result.groups[0].keys.category).toBe(9007199254740993n);
  expect(filteredExport.query_result.filtered_rows).toBe(1);
  expect(filteredExport.query_result.metrics[0].value).toBe(20);
});

async function chartSnapshot(page, region) {
  return page.locator(`${region} canvas`).evaluate((canvas) => {
    const chart = window.Chart?.getChart(canvas);
    if (!chart) return null;
    return {
      version: window.Chart.version,
      type: chart.config.type,
      labels: chart.data.labels,
      datasets: chart.data.datasets.map((dataset) => ({ label: dataset.label, data: dataset.data })),
      legend: chart.legend?.legendItems?.map((item) => item.text) ?? [],
      stacked: Object.values(chart.options.scales ?? {}).every((scale) => scale.stacked === true),
    };
  });
}

async function chartCount(page) {
  return page.evaluate(() => Object.keys(window.Chart?.instances ?? {}).length);
}

async function groupedDashboard(page) {
  await chooseFile(page, dashboardCSV, "qa-dashboard.csv");
  await confirmReading(page);
  await page.getByRole("button", { name: "Adicionar agrupamento", exact: true }).click();
  await page.getByLabel("Coluna do agrupamento 1", { exact: true }).selectOption("categoria");
  await page.getByLabel("Operação do cálculo 1", { exact: true }).selectOption("sum");
  await page.getByLabel("Coluna do cálculo 1", { exact: true }).selectOption("valor");
  return calculate(page);
}

test("sem agrupamento usa Chart.js real para qualidade e cobertura, com assets locais", async ({ page }) => {
  const requests = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await chooseFile(page, Buffer.from("categoria,valor\nQA Norte,10\nQA Sul,\nQA Norte,0"), "qa-cobertura.csv");
  await confirmReading(page);
  await calculate(page);
  await expect(page.locator("#chart-region canvas")).toBeVisible();
  await expect(page.locator("#composition-chart-region canvas")).toBeVisible();
  const quality = await chartSnapshot(page, "#chart-region");
  expect(quality.version).toMatch(/^4\.6\.2(?:\.|$)/u);
  expect(quality.type).toBe("bar");
  expect(quality.stacked).toBe(true);
  expect(quality.labels).toEqual(["categoria", "valor"]);
  expect(quality.datasets.find((dataset) => /preenchid/iu.test(dataset.label)).data).toEqual([3, 2]);
  expect(quality.datasets.find((dataset) => /ausent/iu.test(dataset.label)).data).toEqual([0, 1]);
  const coverage = await chartSnapshot(page, "#composition-chart-region");
  expect(coverage.type).toBe("doughnut");
  expect(coverage.datasets.flatMap((dataset) => dataset.data).sort((left, right) => left - right)).toEqual([1, 5]);
  expect(coverage.legend.join(" ")).toMatch(/preenchid/iu);
  expect(coverage.legend.join(" ")).toMatch(/ausent/iu);
  await expect(page.getByLabel("Medida do gráfico", { exact: true })).toBeHidden();
  await expect(page.locator("#column-chart-card")).toBeHidden();
  expect(await chartCount(page)).toBe(2);
  await page.evaluate(async () => { await document.fonts.ready; });
  expect(requests.some((url) => url.endsWith("/static/vendor/chart.umd.js"))).toBe(true);
  expect(requests.some((url) => url.endsWith("/static/vendor/epilogue-latin-wght-normal.woff2"))).toBe(true);
  const origin = new URL(page.url()).origin;
  expect(requests.filter((url) => /^https?:/u.test(url)).every((url) => new URL(url).origin === origin)).toBe(true);
});

test("dashboard agrupado mostra comparação, composição e qualidade em desktop e mobile", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const response = await groupedDashboard(page);
  expect(response.query_result.filtered_rows).toBe(12);
  expect(response.query_result.groups).toHaveLength(5);
  await page.getByLabel("Medida do gráfico", { exact: true }).selectOption({ label: "Soma · valor" });
  await expect(page.locator("#column-chart-card")).toBeVisible();
  const comparison = await chartSnapshot(page, "#chart-region");
  const composition = await chartSnapshot(page, "#composition-chart-region");
  const quality = await chartSnapshot(page, "#column-chart-region");
  expect([comparison.type, composition.type, quality.type]).toEqual(["bar", "doughnut", "bar"]);
  expect(comparison.datasets[0].data).toEqual([1500, -150, 0, 400, 1500]);
  expect(composition.labels).toEqual(["QA Norte", "QA Sul", "QA Leste", "QA Oeste", "QA Centro"]);
  expect(composition.datasets[0].data).toEqual([3, 3, 2, 2, 2]);
  expect(composition.datasets[0].data.every((value) => value >= 0)).toBe(true);
  for (const category of composition.labels) expect(composition.legend.join(" ")).toContain(category);
  expect(quality.stacked).toBe(true);
  expect(quality.labels).toEqual(["categoria", "valor", "observacao"]);
  expect(quality.datasets.find((dataset) => /preenchid/iu.test(dataset.label)).data).toEqual([12, 12, 9]);
  expect(quality.datasets.find((dataset) => /ausent/iu.test(dataset.label)).data).toEqual([0, 0, 3]);
  expect(await chartCount(page)).toBe(3);
  await expect(page.locator("#global-metrics")).toContainText("3.250");
  await expect(page.locator("#global-metrics")).toContainText("Soma · valor");
  await page.evaluate(async () => { await document.fonts.ready; });
  const primaryBox = await page.locator("#chart-region").boundingBox();
  const compositionBox = await page.locator("#composition-chart-region").boundingBox();
  expect(compositionBox.x).toBeGreaterThan(primaryBox.x);
  expect(compositionBox.y).toBeLessThan(primaryBox.y + primaryBox.height);
  await page.screenshot({ path: testInfo.outputPath("dashboard-desktop.png"), fullPage: true });

  await page.locator("#chart-region canvas").scrollIntoViewIfNeeded();
  const point = await page.locator("#chart-region canvas").evaluate((canvas) => {
    const chart = window.Chart.getChart(canvas);
    const center = chart.getDatasetMeta(0).data[0].getCenterPoint();
    const box = canvas.getBoundingClientRect();
    return { x: box.left + center.x, y: box.top + center.y };
  });
  await page.mouse.move(point.x, point.y);
  await expect.poll(() => page.locator("#chart-region canvas").evaluate((canvas) => window.Chart.getChart(canvas).tooltip.opacity)).toBeGreaterThan(0);
  const tooltip = await page.locator("#chart-region canvas").evaluate((canvas) => {
    const content = window.Chart.getChart(canvas).tooltip;
    return [...(content.title ?? []), ...(content.body ?? []).flatMap((item) => item.lines)].join(" ");
  });
  expect(tooltip).toContain("QA Norte");
  expect(tooltip).toContain("1.500");
  await page.mouse.move(0, 0);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.locator("#chart-region canvas")).toBeVisible();
  const mobilePrimary = await page.locator("#chart-region").boundingBox();
  const mobileComposition = await page.locator("#composition-chart-region").boundingBox();
  expect(mobileComposition.y).toBeGreaterThanOrEqual(mobilePrimary.y + mobilePrimary.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("dashboard-mobile.png"), fullPage: true });
});

test("trocar medida, recalcular e limpar destrói os gráficos anteriores sem acumular instâncias", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await groupedDashboard(page);
  expect(await chartCount(page)).toBe(3);
  for (const label of ["Soma · valor", "Quantidade de registros", "Soma · valor"]) {
    await page.getByLabel("Medida do gráfico", { exact: true }).selectOption({ label });
    expect(await chartCount(page)).toBe(3);
    expect(await chartSnapshot(page, "#chart-region")).not.toBeNull();
  }
  await page.getByRole("button", { name: "Editar consulta", exact: true }).click();
  await page.getByRole("button", { name: "Adicionar cálculo", exact: true }).click();
  await page.getByLabel("Operação do cálculo 2", { exact: true }).selectOption("mean");
  await page.getByLabel("Coluna do cálculo 2", { exact: true }).selectOption("valor");
  await calculate(page);
  expect(await chartCount(page)).toBe(3);
  await page.getByRole("button", { name: "Trocar arquivo", exact: true }).click();
  await chooseFile(page, simpleCSV, "qa-outro-dashboard.csv");
  expect(await chartCount(page)).toBe(0);
  await confirmReading(page);
  await calculate(page);
  expect(await chartCount(page)).toBe(2);
  await page.getByRole("button", { name: "Limpar consulta", exact: true }).click();
  await expect(page.locator('[data-pane="upload"]')).toBeVisible();
  expect(await chartCount(page)).toBe(0);
  expect(errors).toEqual([]);
});
