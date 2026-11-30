import {
  parseJSON, stringifyJSON, formatValue, metricLabel, buildResultsTable,
  toCSV, downloadFile, exportFilename,
} from "./data.mjs";
import {
  renderChart, renderCompositionChart, renderQualityChart, destroyCharts, resizeCharts,
} from "./chart.mjs";

const $ = (selector) => document.querySelector(selector);
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const PAGE_SIZE = 50;
const TYPE_NAMES = { text: "Texto", number: "Número", date: "Data", boolean: "Sim/Não" };
const OPERATIONS = ["row_count", "count", "distinct_count", "sum", "mean", "median", "min", "max"];
const NUMERIC_OPERATIONS = new Set(["sum", "mean", "median", "min", "max"]);
const OPERATORS = {
  eq: "Igual a", ne: "Diferente de", gt: "Maior que", gte: "Maior ou igual a",
  lt: "Menor que", lte: "Menor ou igual a", in: "Está na lista", not_in: "Não está na lista",
  contains: "Contém o texto", is_null: "Sem valor", not_null: "Com valor",
};
const PERIODS = { day: "Dia", month: "Mês", year: "Ano" };
const defaultOptions = () => ({ separator: ",", encoding: "utf-8-sig", decimal: ".", thousands: null,
  header_row: 0, sheet_name: 0, column_types: {}, date_format: null });
const state = {
  file: null, pane: "upload", options: defaultOptions(), preview: null, readingDirty: false,
  confirmed: false, queryInitialized: false, selected: new Set(), groups: [], metrics: [],
  filters: [], analysis: null, table: null, page: 0, busy: false,
};
let nextId = 1;
let requestSequence = 0;
let controller = null;

function element(tag, text = null, className = "") {
  const node = document.createElement(tag);
  if (text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const ICON_PATHS = {
  upload: "M4 16v5h16v-5M12 16V3m-5 5 5-5 5 5",
  table: "M3 4h18v16H3zM3 10h18M9 10v10M15 10v10",
  settings: "M4 6h16M4 12h16M4 18h16M8 3v6M16 9v6M10 15v6",
  chart: "M4 3v18h17M9 16v-5M14 16V7M19 16v-9",
  rows: "M4 4h16v16H4zM4 9h16M4 14h16",
  columns: "M4 4h16v16H4zM10 4v16M16 4v16",
  missing: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM8 12h8",
  copy: "M8 8h12v12H8zM4 16V4h12",
  download: "M4 16v5h16v-5M12 3v13m-5-5 5 5 5-5",
};

function icon(name, className = "") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", width: "22", height: "22",
    fill: "none", stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round",
    "stroke-linejoin": "round", "aria-hidden": "true", class: className })) svg.setAttribute(key, value);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICON_PATHS[name]);
  svg.append(path);
  return svg;
}

function quantity(value, singular, plural) {
  return `${formatValue(value)} ${value === 1 || value === 1n ? singular : plural}`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${formatValue(bytes)} bytes`;
  const unit = bytes < 1024 * 1024 ? "KB" : "MB";
  const value = bytes / (unit === "KB" ? 1024 : 1024 * 1024);
  return `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(value)} ${unit}`;
}

function selectControl(label, id, options, value) {
  const field = element("div", null, "field");
  const caption = element("label", label);
  caption.htmlFor = id;
  const select = element("select");
  select.id = id;
  select.setAttribute("aria-label", label);
  for (const option of options) {
    const node = element("option", option.label);
    node.value = option.value;
    node.disabled = Boolean(option.disabled);
    select.append(node);
  }
  select.value = value ?? "";
  field.append(caption, select);
  return { field, select };
}

function clearError() { $("#alert").hidden = true; }
function showError(message, target = null) {
  $("#alert-message").textContent = message;
  $("#alert").hidden = false;
  (target ?? $("#alert")).focus({ preventScroll: true });
  $("#alert").scrollIntoView({ block: "nearest" });
}

function canUsePreview() {
  return Boolean(state.preview && !state.readingDirty && state.preview.total_registros > 0
    && state.preview.columns.length > 0);
}

function updateNavigation() {
  const available = {
    upload: true, preview: Boolean(state.file),
    query: state.confirmed && canUsePreview(), results: Boolean(state.analysis),
  };
  for (const button of document.querySelectorAll("[data-step]")) {
    button.disabled = state.busy || !available[button.dataset.step];
    if (button.dataset.step === state.pane) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
  }
  $("#confirm-reading").disabled = state.busy || !canUsePreview();
  $("#download-csv").disabled = !state.analysis || state.busy;
  $("#download-json").disabled = !state.analysis || state.busy;
}

function showPane(pane, focus = true) {
  state.pane = pane;
  for (const section of document.querySelectorAll("[data-pane]")) {
    section.hidden = section.dataset.pane !== pane;
  }
  updateNavigation();
  if (focus) {
    $(`[data-pane="${pane}"] h1`).focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  if (pane === "results" && state.analysis) renderDashboard();
  else destroyCharts();
  updateScrollHints();
}

function updateScrollHints() {
  for (const hint of document.querySelectorAll("[data-scroll-help]")) {
    const target = document.getElementById(hint.dataset.scrollHelp);
    hint.hidden = !target.clientWidth || target.scrollWidth <= target.clientWidth + 1;
  }
}

function setBusy(busy, message = "") {
  state.busy = busy;
  $("#import-settings").disabled = busy;
  $("#query-controls").disabled = busy;
  $("#status").hidden = !busy;
  $("#status-message").textContent = message;
  $("#refresh-preview").textContent = busy && state.pane === "preview" ? "Lendo planilha…" : "Atualizar prévia";
  $("#run-analysis").textContent = busy && state.pane === "query" ? "Calculando…" : "Calcular resultados";
  for (const section of document.querySelectorAll("[data-pane]")) {
    section.setAttribute("aria-busy", String(busy && section.dataset.pane === state.pane));
  }
  updateNavigation();
}

function invalidateResult() {
  destroyCharts();
  state.analysis = null;
  state.table = null;
  state.page = 0;
  updateNavigation();
}

function markReadingChanged() {
  state.readingDirty = true;
  state.confirmed = false;
  $("#reading-dirty").hidden = false;
  invalidateResult();
}

function markQueryChanged() { clearError(); invalidateResult(); }

function cancelRequest() {
  requestSequence += 1;
  controller?.abort();
  controller = null;
  setBusy(false);
}

async function postFile(path, options, query, signal) {
  const form = new FormData();
  form.append("file", state.file, state.file.name);
  form.append("options", stringifyJSON(options, 0));
  if (query !== undefined) form.append("query", stringifyJSON(query, 0));
  let response;
  try {
    response = await fetch(path, { method: "POST", body: form, signal, cache: "no-store" });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error("Não foi possível acessar o serviço. Confira sua conexão e tente novamente.");
  }
  let body;
  try { body = parseJSON(await response.text()); }
  catch { throw new Error("O serviço retornou uma resposta inesperada. Tente novamente."); }
  if (!response.ok) {
    throw new Error(typeof body.detail === "string" ? body.detail : "Não foi possível processar a planilha.");
  }
  return body;
}

function resetSession(clearInput = true) {
  cancelRequest();
  destroyCharts();
  Object.assign(state, {
    file: null, preview: null, options: defaultOptions(), readingDirty: false, confirmed: false,
    queryInitialized: false, selected: new Set(), groups: [], metrics: [], filters: [],
    analysis: null, table: null, page: 0,
  });
  if (clearInput) $("#file-input").value = "";
  $("#import-form").reset();
  $("#custom-date-field").hidden = true;
  $("#custom-date-format").required = false;
  $("#header-row").disabled = false;
  $("#reading-dirty").hidden = true;
  $("#preview-table-region").replaceChildren(element("p", "Aguarde a leitura do arquivo ou ajuste as opções e atualize a prévia.", "empty-inline"));
  $("#preview-warnings").replaceChildren();
  $("#preview-caption").textContent = "";
  $("#file-card").hidden = true;
  clearError();
  showPane("upload", false);
}

async function chooseFile(file) {
  if (!file) return;
  if (!/\.(csv|xlsx)$/i.test(file.name)) {
    showError("Selecione um arquivo CSV ou Excel (.xlsx).");
    return;
  }
  if (file.size > MAX_FILE_SIZE) {
    showError("A planilha excede o limite de 5 MB. Escolha um arquivo menor.");
    return;
  }
  if (file.size === 0) { showError("O arquivo está vazio. Escolha uma planilha com dados."); return; }
  resetSession(false);
  state.file = file;
  $("#file-card").hidden = false;
  $("#file-name").textContent = file.name;
  $("#file-size").textContent = `${formatBytes(file.size)} · ${file.name.toLowerCase().endsWith(".xlsx") ? "Excel" : "CSV"}`;
  const excel = /\.xlsx$/i.test(file.name);
  $("#sheet-field").hidden = !excel;
  $("#sheet-name").replaceChildren();
  $("#sheet-name").disabled = true;
  for (const field of document.querySelectorAll(".csv-setting")) field.hidden = excel;
  showPane("preview");
  await loadPreview(defaultOptions());
}

function readingOptions() {
  if (!$("#import-form").reportValidity()) return null;
  const options = {
    separator: $("#separator").value === "tab" ? "\t" : $("#separator").value,
    encoding: $("#encoding").value,
    decimal: $("#decimal").value,
    thousands: $("#thousands").value || null,
    header_row: $("#has-header").checked ? Number($("#header-row").value) - 1 : null,
    sheet_name: /\.xlsx$/i.test(state.file.name) ? $("#sheet-name").value || 0 : 0,
    date_format: $("#date-format").value === "custom" ? $("#custom-date-format").value.trim() : $("#date-format").value || null,
    column_types: Object.fromEntries([...document.querySelectorAll("[data-column-type]")]
      .filter((select) => select.value !== "").map((select) => [select.dataset.columnType, select.value])),
  };
  if (options.decimal === options.thousands) {
    showError("Os separadores decimal e de milhar precisam ser diferentes.", $("#thousands"));
    return null;
  }
  return options;
}

async function loadPreview(options) {
  if (!state.file) return;
  controller?.abort();
  controller = new AbortController();
  const sequence = ++requestSequence;
  clearError();
  setBusy(true, "Enviando a planilha e conferindo a leitura…");
  try {
    const preview = await postFile("/imports/preview", options, undefined, controller.signal);
    if (sequence !== requestSequence) return;
    state.preview = preview;
    state.options = options;
    state.readingDirty = false;
    state.confirmed = false;
    state.queryInitialized = false;
    invalidateResult();
    renderPreview();
  } catch (error) {
    if (sequence !== requestSequence || error.name === "AbortError") return;
    state.readingDirty = true;
    state.confirmed = false;
    $("#reading-dirty").hidden = false;
    showError(error.message);
  } finally {
    if (sequence === requestSequence) setBusy(false);
  }
}

function previewValue(value, column) {
  if (column.type === "date" && typeof value === "string") {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}:\d{2})(?::(\d{2}))?.*)?$/);
    if (match) {
      const time = match[4] && (match[4] !== "00:00" || (match[5] && match[5] !== "00"))
        ? ` ${match[4]}${match[5] && match[5] !== "00" ? `:${match[5]}` : ""}` : "";
      return `${match[3]}/${match[2]}/${match[1]}${time}`;
    }
  }
  return formatValue(value);
}

function renderWarnings(container, warnings) {
  container.replaceChildren();
  if (!warnings?.length) return;
  const details = element("details");
  details.open = true;
  details.append(element("summary", `${formatValue(warnings.length)} ${warnings.length === 1 ? "aviso de leitura" : "avisos de leitura"}`));
  const list = element("ul", null, "warning-list");
  for (const warning of warnings) {
    const item = element("li");
    if (warning.column) item.append(element("strong", warning.column));
    const message = warning.code === "ambiguous_dates"
      ? "Esta coluna foi mantida como texto. Escolha Data no tipo da coluna e ajuste Formato das datas para convertê-la."
      : warning.message;
    item.append(element("p", message));
    if (warning.count !== null && warning.count !== undefined) {
      item.append(element("p", `Ocorrências: ${formatValue(warning.count)}.`, "secondary"));
    }
    if (warning.examples?.length) {
      item.append(element("p", `Exemplos: ${warning.examples.join("; ")}`, "warning-examples"));
    }
    list.append(item);
  }
  details.append(list);
  container.append(details);
}

function renderPreview() {
  const preview = state.preview;
  $("#reading-dirty").hidden = true;
  const sheets = preview.import_info.sheet_names;
  const sheetSelect = $("#sheet-name");
  sheetSelect.replaceChildren();
  for (const name of sheets) { const option = element("option", name); option.value = name; sheetSelect.append(option); }
  if (sheets.length) sheetSelect.value = preview.import_info.selected_sheet;
  sheetSelect.disabled = !sheets.length;
  $("#preview-caption").textContent = `${formatValue(preview.rows.length)} de ${quantity(preview.total_registros, "registro", "registros")} · ${quantity(preview.total_colunas, "coluna", "colunas")}`;
  const region = $("#preview-table-region");
  region.replaceChildren();
  if (!preview.columns.length) {
    region.append(element("p", "Esta aba está vazia. Escolha outra aba ou revise a linha do cabeçalho.", "empty-inline"));
  } else {
    const table = element("table");
    const caption = element("caption", "Primeiros registros da planilha, com os tipos reconhecidos e as configurações de coluna.", "sr-only");
    const head = element("thead");
    const headerRow = element("tr");
    for (const column of preview.columns) {
      const th = element("th");
      th.scope = "col";
      const name = element("span", column.name, "column-name");
      name.title = column.name;
      th.append(name);
      const select = element("select", null, "type-select");
      select.dataset.columnType = column.name;
      select.setAttribute("aria-label", `Tipo da coluna ${column.name}`);
      const automatic = element("option", `Automático (${TYPE_NAMES[column.type]})`);
      automatic.value = "";
      select.append(automatic);
      for (const [type, label] of Object.entries(TYPE_NAMES)) {
        const option = element("option", label); option.value = type; select.append(option);
      }
      select.value = Object.hasOwn(state.options.column_types, column.name) ? state.options.column_types[column.name] : "";
      th.append(select, element("span", `Ausentes: ${formatValue(column.null_count)}`, "type-meta"));
      headerRow.append(th);
    }
    head.append(headerRow);
    const body = element("tbody");
    for (const record of preview.rows) {
      const row = element("tr");
      for (const column of preview.columns) {
        const value = record[column.name];
        const cell = element("td", previewValue(value, column), column.type === "number" ? "numeric" : "");
        cell.title = typeof value === "bigint" ? value.toString() : value == null ? "Sem valor" : String(value);
        row.append(cell);
      }
      body.append(row);
    }
    table.append(caption, head, body);
    region.append(table);
    if (!preview.rows.length) region.append(element("p", "Nenhum registro com a leitura atual. Ajuste o cabeçalho ou escolha outra aba.", "empty-inline"));
  }
  renderWarnings($("#preview-warnings"), preview.import_info.warnings);
  updateScrollHints();
  updateNavigation();
}

function selectedColumns() { return state.preview.columns.filter((column) => state.selected.has(column.name)); }
function columnInfo(name) { return state.preview.columns.find((column) => column.name === name); }
function numericColumns() { return selectedColumns().filter((column) => column.type === "number"); }
function referencedColumn(name) {
  return state.groups.some((row) => row.column === name) || state.filters.some((row) => row.column === name)
    || state.metrics.some((row) => row.column === name);
}

function initializeQuery() {
  state.selected = new Set(state.preview.columns.map((column) => column.name));
  state.groups = [];
  state.filters = [];
  state.metrics = [{ id: nextId++, operation: "row_count", column: null }];
  $("#include-null-groups").checked = true;
  state.queryInitialized = true;
}

function renderQueryEditor() {
  $("#query-caption").textContent = `${quantity(state.preview.total_registros, "registro disponível", "registros disponíveis")} em ${quantity(state.preview.total_colunas, "coluna", "colunas")}. Os cálculos usam os tipos confirmados na leitura.`;
  const selection = $("#column-selection");
  selection.replaceChildren();
  $("#column-selection-message").textContent = "";
  for (const column of state.preview.columns) {
    const label = element("label", null, "checkbox-label");
    const input = element("input");
    input.type = "checkbox";
    input.checked = state.selected.has(column.name);
    input.setAttribute("aria-label", `Incluir coluna ${column.name}`);
    input.addEventListener("change", () => {
      if (!input.checked && (referencedColumn(column.name) || state.selected.size === 1)) {
        input.checked = true;
        $("#column-selection-message").textContent = state.selected.size === 1
          ? "Selecione pelo menos uma coluna."
          : `Remova os filtros, agrupamentos e cálculos de ${column.name} antes de desmarcar a coluna.`;
        return;
      }
      if (input.checked) state.selected.add(column.name); else state.selected.delete(column.name);
      $("#column-selection-message").textContent = "";
      markQueryChanged();
      renderBuilders();
    });
    label.append(input, document.createTextNode(column.name));
    selection.append(label);
  }
  renderBuilders();
}

function removeButton(kind, row, index) {
  const labels = { group: "agrupamento", metric: "cálculo", filter: "filtro" };
  const button = element("button", "Remover", "text-button remove-row");
  button.type = "button";
  button.setAttribute("aria-label", `Remover ${labels[kind]} ${index + 1}`);
  button.addEventListener("click", () => {
    const key = { group: "groups", metric: "metrics", filter: "filters" }[kind];
    state[key] = state[key].filter((candidate) => candidate.id !== row.id);
    markQueryChanged();
    renderBuilders();
    $({ group: "#add-group", metric: "#add-metric", filter: "#add-filter" }[kind]).focus();
  });
  return button;
}

function renderGroups() {
  const region = $("#group-rows");
  region.replaceChildren();
  state.groups.forEach((group, index) => {
    const row = element("div", null, "builder-row group-row");
    const columns = selectedColumns().map((column) => ({ value: column.name, label: column.name,
      disabled: state.groups.some((candidate) => candidate.id !== group.id && candidate.column === column.name) }));
    const column = selectControl(`Coluna do agrupamento ${index + 1}`, `group-${group.id}-column`, columns, group.column);
    column.select.addEventListener("change", () => {
      group.column = column.select.value;
      group.period = null;
      markQueryChanged(); renderBuilders(); $(`#group-${group.id}-column`).focus();
    });
    const date = columnInfo(group.column)?.type === "date";
    const periods = [{ value: "", label: "Por valor" }, ...(date ? Object.entries(PERIODS).map(([value, label]) => ({ value, label })) : [])];
    const period = selectControl(`Período do agrupamento ${index + 1}`, `group-${group.id}-period`, periods, group.period);
    period.select.disabled = !date;
    period.select.addEventListener("change", () => { group.period = period.select.value || null; markQueryChanged(); });
    row.append(column.field, period.field, removeButton("group", group, index));
    region.append(row);
  });
  $("#no-groups").hidden = state.groups.length > 0;
  $("#add-group").disabled = state.groups.length >= state.selected.size;
}

function eligibleMetricColumns(operation) { return NUMERIC_OPERATIONS.has(operation) ? numericColumns() : selectedColumns(); }

function renderMetrics() {
  const region = $("#metric-rows");
  region.replaceChildren();
  state.metrics.forEach((metric, index) => {
    const row = element("div", null, "builder-row metric-row");
    const operation = selectControl(`Operação do cálculo ${index + 1}`, `metric-${metric.id}-operation`, OPERATIONS.map((value) => ({ value,
      label: metricLabel({ operation: value }), disabled: NUMERIC_OPERATIONS.has(value) && numericColumns().length === 0 })), metric.operation);
    operation.select.addEventListener("change", () => {
      metric.operation = operation.select.value;
      const available = eligibleMetricColumns(metric.operation);
      metric.column = metric.operation === "row_count" ? null
        : available.some((column) => column.name === metric.column) ? metric.column : available[0]?.name;
      markQueryChanged(); renderBuilders(); $(`#metric-${metric.id}-operation`).focus();
    });
    row.append(operation.field);
    if (metric.operation === "row_count") {
      const field = element("div", null, "field");
      field.append(element("p", "Todos os registros selecionados", "field-help"));
      row.append(field);
    } else {
      const column = selectControl(`Coluna do cálculo ${index + 1}`, `metric-${metric.id}-column`, eligibleMetricColumns(metric.operation)
        .map((item) => ({ value: item.name, label: item.name })), metric.column);
      column.select.addEventListener("change", () => { metric.column = column.select.value; markQueryChanged(); });
      row.append(column.field);
    }
    row.append(removeButton("metric", metric, index));
    region.append(row);
  });
  if (!state.metrics.length) region.append(element("p", "Adicione pelo menos um cálculo para continuar.", "empty-inline"));
}

function filterOperators(type) {
  const ordered = ["gt", "gte", "lt", "lte"];
  return Object.entries(OPERATORS).filter(([operator]) => (!ordered.includes(operator) || ["number", "date"].includes(type))
    && (operator !== "contains" || type === "text"));
}

function renderFilterValue(filter, index) {
  const field = element("div", null, "field");
  if (["is_null", "not_null"].includes(filter.operator)) {
    field.append(element("p", "Esta condição usa a presença ou ausência de valor.", "field-help"));
    return field;
  }
  const type = columnInfo(filter.column)?.type ?? "text";
  const list = ["in", "not_in"].includes(filter.operator);
  const id = `filter-${filter.id}-value`;
  const label = element("label", `Valor do filtro ${index + 1}`);
  label.htmlFor = id;
  field.append(label);
  let input;
  if (type === "boolean" && !list) {
    input = element("select");
    for (const [value, text] of [["true", "Sim"], ["false", "Não"]]) {
      const option = element("option", text); option.value = value; input.append(option);
    }
    if (!["true", "false"].includes(filter.raw)) filter.raw = "true";
  } else {
    input = element(list ? "textarea" : "input");
    if (!list) input.type = "text";
    if (type === "number" && !list) input.inputMode = "decimal";
    if (type === "date") input.placeholder = "2026-11-27";
    input.required = !list || !filter.includeNull;
  }
  input.id = id;
  input.setAttribute("aria-label", `Valor do filtro ${index + 1}`);
  input.value = filter.raw;
  input.addEventListener("input", () => { filter.raw = input.value; markQueryChanged(); });
  input.addEventListener("change", () => { filter.raw = input.value; markQueryChanged(); });
  field.append(input);
  const hints = [];
  if (list) hints.push("Um valor por linha.");
  if (type === "number") hints.push("Use 1234,56 ou 1234.56, sem separador de milhar.");
  if (type === "date") hints.push("Use ano-mês-dia. Inclua hora e fuso se a coluna os tiver.");
  if (type === "boolean" && list) hints.push("Use Sim ou Não.");
  if (hints.length) {
    const help = element("p", hints.join(" "), "field-help");
    help.id = `${id}-help`;
    input.setAttribute("aria-describedby", help.id);
    field.append(help);
  }
  if (list) {
    const nullLabel = element("label", null, "checkbox-label");
    const checkbox = element("input");
    checkbox.type = "checkbox"; checkbox.checked = filter.includeNull;
    checkbox.addEventListener("change", () => {
      filter.includeNull = checkbox.checked; input.required = !checkbox.checked; markQueryChanged();
    });
    nullLabel.append(checkbox, document.createTextNode("Incluir valores ausentes na lista"));
    field.append(nullLabel);
  }
  return field;
}

function renderFilters() {
  const region = $("#filter-rows");
  region.replaceChildren();
  state.filters.forEach((filter, index) => {
    const row = element("div", null, "builder-row filter-row");
    const column = selectControl(`Coluna do filtro ${index + 1}`, `filter-${filter.id}-column`, selectedColumns().map((item) => ({ value: item.name, label: item.name })), filter.column);
    column.select.addEventListener("change", () => {
      filter.column = column.select.value;
      filter.operator = "eq"; filter.raw = ""; filter.includeNull = false;
      markQueryChanged(); renderBuilders(); $(`#filter-${filter.id}-column`).focus();
    });
    const operator = selectControl(`Operador do filtro ${index + 1}`, `filter-${filter.id}-operator`, filterOperators(columnInfo(filter.column)?.type)
      .map(([value, label]) => ({ value, label })), filter.operator);
    operator.select.addEventListener("change", () => {
      const previousList = ["in", "not_in"].includes(filter.operator);
      filter.operator = operator.select.value;
      if (previousList !== ["in", "not_in"].includes(filter.operator)) filter.raw = "";
      markQueryChanged(); renderBuilders(); $(`#filter-${filter.id}-operator`).focus();
    });
    row.append(column.field, operator.field, renderFilterValue(filter, index), removeButton("filter", filter, index));
    region.append(row);
  });
  $("#filter-count").textContent = state.filters.length ? `(${state.filters.length})` : "";
}

function renderBuilders() { renderGroups(); renderMetrics(); renderFilters(); }

function numberInput(raw) {
  const text = raw.trim();
  if (/^[+-]?\d+$/.test(text)) {
    const integer = BigInt(text);
    return integer > BigInt(Number.MAX_SAFE_INTEGER) || integer < BigInt(Number.MIN_SAFE_INTEGER) ? integer : Number(integer);
  }
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
    throw new Error("Informe um número sem separador de milhar, como 1234,56.");
  }
  const number = Number(text.replace(",", "."));
  if (!Number.isFinite(number)) throw new Error("O valor numérico do filtro está fora do intervalo aceito.");
  return number;
}

function typedFilterValue(raw, column) {
  if (column.type === "number") return numberInput(raw);
  if (column.type === "boolean") {
    const normalized = raw.trim().toLocaleLowerCase("pt-BR");
    if (["sim", "true", "1"].includes(normalized)) return true;
    if (["não", "nao", "false", "0"].includes(normalized)) return false;
    throw new Error("Use Sim ou Não para filtrar uma coluna de valores booleanos.");
  }
  if (column.type === "date" && !/^\d{4}-\d{2}-\d{2}(?:[T ].*)?$/.test(raw.trim())) {
    throw new Error("Informe a data no formato ano-mês-dia, como 2026-11-27.");
  }
  return column.type === "date" ? raw.trim() : raw;
}

function collectQuery() {
  if (!state.metrics.length) throw new Error("Adicione pelo menos um cálculo para continuar.");
  const metrics = state.metrics.map(({ operation, column }) => operation === "row_count" ? { operation } : { operation, column });
  const identifiers = metrics.map((metric) => stringifyJSON([metric.operation, metric.column ?? null], 0));
  if (new Set(identifiers).size !== identifiers.length) throw new Error("Um cálculo está repetido para a mesma coluna. Remova a repetição ou escolha outra operação.");
  const filters = state.filters.map((filter) => {
    const condition = { column: filter.column, operator: filter.operator };
    if (["is_null", "not_null"].includes(filter.operator)) return condition;
    const column = columnInfo(filter.column);
    if (["in", "not_in"].includes(filter.operator)) {
      condition.value = filter.raw.split(/\r?\n/).filter((line) => line.trim() !== "").map((line) => typedFilterValue(line, column));
      if (filter.includeNull) condition.value.push(null);
      if (!condition.value.length) throw new Error("Adicione pelo menos um valor à lista do filtro.");
    } else {
      condition.value = typedFilterValue(filter.raw, column);
    }
    return condition;
  });
  return {
    columns: selectedColumns().map((column) => column.name),
    filters,
    group_by: state.groups.map(({ column, period }) => ({ column, period })),
    metrics,
    include_null_groups: $("#include-null-groups").checked,
  };
}

async function calculate() {
  if (!state.confirmed || !canUsePreview()) { showError("Confira a leitura da planilha antes de calcular."); return; }
  if (!$("#query-form").reportValidity()) return;
  let query;
  try { query = collectQuery(); } catch (error) { showError(error.message); return; }
  controller?.abort();
  controller = new AbortController();
  const sequence = ++requestSequence;
  clearError();
  invalidateResult();
  setBusy(true, "Aplicando os filtros e calculando os resultados…");
  try {
    const result = await postFile("/analyses", state.options, query, controller.signal);
    if (sequence !== requestSequence) return;
    state.analysis = result;
    state.table = buildResultsTable(result);
    state.page = 0;
    renderResults();
    showPane("results");
  } catch (error) {
    if (sequence !== requestSequence || error.name === "AbortError") return;
    showError(error.message);
  } finally {
    if (sequence === requestSequence) setBusy(false);
  }
}

function renderQuerySummary(result) {
  const summary = $("#result-query-summary");
  summary.replaceChildren();
  const query = result.query;
  const grouping = query.group_by.map((group) => `${group.column}${group.period ? ` por ${PERIODS[group.period].toLocaleLowerCase("pt-BR")}` : ""}`).join("; ");
  const pills = element("div", null, "query-pills");
  pills.append(element("span", grouping ? `Por ${grouping}` : "Toda a seleção", "query-pill"));
  pills.append(element("span", query.filters.length ? quantity(query.filters.length, "filtro aplicado", "filtros aplicados") : "Sem filtros", "query-pill"));
  if (query.group_by.length) pills.append(element("span", `Base: ${quantity(result.percentage_base, "registro", "registros")}`, "query-pill"));
  summary.append(pills);
  const details = element("details", null, "query-details");
  details.append(element("summary", "Ver filtros e critérios"));
  details.append(element("p", grouping ? `Agrupamento: ${grouping}.` : "Sem agrupamento: resultados de toda a seleção."));
  if (query.filters.length) {
    const filters = query.filters.map((filter) => {
      const value = Array.isArray(filter.value) ? filter.value.map(formatValue).join(", ") : filter.value == null ? "" : formatValue(filter.value);
      return `${filter.column} ${OPERATORS[filter.operator].toLocaleLowerCase("pt-BR")}${value ? ` ${value}` : ""}`;
    });
    details.append(element("p", `Filtros: ${filters.join("; ")}.`));
  } else details.append(element("p", "Nenhum filtro aplicado."));
  if (query.group_by.length) {
    details.append(element("p", `Percentuais sobre ${quantity(result.percentage_base, "registro", "registros")}. ${quantity(result.excluded_group_rows, "registro excluído", "registros excluídos")} dos grupos por ausência de chave. Os cálculos da seleção incluem todos os registros filtrados.`));
  }
  summary.append(details);
}

function renderResults() {
  const response = state.analysis;
  const summary = response.analysis;
  const result = response.query_result;
  $("#results-caption").textContent = `${response.filename} · ${formatValue(result.filtered_rows)} de ${quantity(result.source_rows, "registro", "registros")} na seleção.`;
  const kpis = $("#result-kpis");
  kpis.replaceChildren();
  const missing = Object.values(summary.nulos_por_coluna).reduce((total, count) => total + Number(count), 0);
  for (const [label, value, note, symbol] of [
    ["Registros analisados", summary.total_registros, "Após aplicar os filtros", "rows"],
    ["Colunas selecionadas", summary.total_colunas, "Campos da consulta", "columns"],
    ["Valores ausentes", missing, "Células sem preenchimento", "missing"],
    ["Linhas duplicadas", summary.duplicados, "Nos campos selecionados", "copy"],
  ]) {
    const item = element("div", null, "kpi");
    const top = element("div", null, "kpi-top");
    const symbolContainer = element("span", null, "kpi-icon"); symbolContainer.append(icon(symbol));
    top.append(element("p", label), symbolContainer);
    item.append(top, element("strong", formatValue(value)), element("p", note, "kpi-note"));
    kpis.append(item);
  }
  renderQuerySummary(result);
  $("#result-empty").hidden = result.filtered_rows > 0;
  const metrics = $("#global-metrics");
  metrics.replaceChildren();
  for (const metric of result.metrics) {
    const item = element("div", null, "metric-card"); item.append(element("p", metricLabel(metric)), element("strong", formatValue(metric.value))); metrics.append(item);
  }
  const chartSelect = $("#chart-metric");
  chartSelect.replaceChildren();
  const counts = element("option", "Quantidade de registros"); counts.value = "rows"; chartSelect.append(counts);
  result.query.metrics.forEach((metric, index) => {
    if (metric.operation === "row_count") return;
    const option = element("option", metricLabel(metric)); option.value = String(index); chartSelect.append(option);
  });
  chartSelect.value = result.query.metrics[0]?.operation === "row_count" ? "rows" : "0";
  chartSelect.disabled = !result.groups.length;
  const grouped = result.query.group_by.length > 0;
  $("#chart-metric-field").hidden = !grouped;
  $("#chart-title").textContent = grouped ? "Comparação dos grupos" : "Preenchimento por coluna";
  $("#chart-description").textContent = grouped ? "Explore a medida escolhida em cada grupo." : "Valores preenchidos e ausentes na sua seleção.";
  $("#composition-title").textContent = grouped ? "Participação dos grupos" : "Preenchimento da seleção";
  $("#composition-description").textContent = grouped ? "Distribuição pela quantidade de registros." : "Células preenchidas e ausentes nos campos selecionados.";
  $("#column-chart-card").hidden = !grouped;
  $("#dashboard-grid").hidden = result.filtered_rows === 0;
  renderResultTable();
  renderQualityTable(summary);
  renderWarnings($("#results-warnings"), response.import_info?.warnings ?? []);
}

function makeTable(headers, rows, caption) {
  const table = element("table");
  if (caption) table.append(element("caption", caption, "sr-only"));
  const head = element("thead"); const headerRow = element("tr");
  for (const text of headers) { const th = element("th", text); th.scope = "col"; headerRow.append(th); }
  head.append(headerRow);
  const body = element("tbody");
  for (const record of rows) {
    const row = element("tr");
    for (const value of record) {
      const cell = element("td", formatValue(value), typeof value === "number" || typeof value === "bigint" ? "numeric" : "");
      cell.title = value == null ? "Sem valor" : String(value);
      row.append(cell);
    }
    body.append(row);
  }
  table.append(head, body);
  return table;
}

function renderResultTable() {
  const table = state.table;
  const start = state.page * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, table.rows.length);
  const region = $("#results-table-region");
  region.replaceChildren(makeTable(table.headers, table.rows.slice(start, end), "Resultados completos da consulta, apresentados por página."));
  if (!table.rows.length) region.append(element("p", "Não há linhas para exibir com a seleção atual.", "empty-inline"));
  $("#results-table-caption").textContent = table.caption;
  $("#table-pagination").hidden = table.rows.length <= PAGE_SIZE;
  $("#page-caption").textContent = `${formatValue(start + 1)}–${formatValue(end)} de ${formatValue(table.rows.length)}`;
  $("#previous-page").disabled = state.page === 0;
  $("#next-page").disabled = end >= table.rows.length;
  updateScrollHints();
}

function renderQualityTable(summary) {
  const rows = Object.keys(summary.nulos_por_coluna).map((name) => [name, summary.preenchidos_por_coluna[name], summary.nulos_por_coluna[name], summary.distintos_por_coluna[name]]);
  $("#quality-table").replaceChildren(makeTable(["Coluna", "Preenchidos", "Ausentes", "Distintos"], rows, "Contagens nas colunas selecionadas, depois de aplicar os filtros."));
}

function updateChart() {
  if (!state.analysis || state.pane !== "results" || state.analysis.query_result.filtered_rows === 0) return;
  const selected = $("#chart-metric").value;
  const metric = selected === "rows" ? null : state.analysis.query_result.query.metrics[Number(selected)];
  renderChart($("#chart-region"), state.analysis, metric);
}

function renderDashboard() {
  destroyCharts();
  if (!state.analysis || state.analysis.query_result.filtered_rows === 0) return;
  updateChart();
  renderCompositionChart($("#composition-chart-region"), state.analysis);
  if (state.analysis.query_result.query.group_by.length) {
    renderQualityChart($("#column-chart-region"), state.analysis);
  }
}

$("#file-input").addEventListener("change", (event) => chooseFile(event.target.files[0]));
$("#change-file").addEventListener("click", () => { $("#file-input").value = ""; $("#file-input").click(); });
$("#reset-session").addEventListener("click", () => { resetSession(); $("#upload-title").focus(); });
$("#dismiss-alert").addEventListener("click", clearError);
for (const button of document.querySelectorAll("[data-step]")) {
  button.addEventListener("click", () => { clearError(); showPane(button.dataset.step); });
}
let dragDepth = 0;
$("#drop-zone").addEventListener("dragenter", (event) => { event.preventDefault(); dragDepth += 1; $("#drop-zone").classList.add("dragging"); });
$("#drop-zone").addEventListener("dragover", (event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; });
$("#drop-zone").addEventListener("dragleave", () => { dragDepth -= 1; if (dragDepth <= 0) $("#drop-zone").classList.remove("dragging"); });
$("#drop-zone").addEventListener("drop", (event) => {
  event.preventDefault(); dragDepth = 0; $("#drop-zone").classList.remove("dragging");
  if (event.dataTransfer.files.length !== 1) { showError("Envie uma planilha por vez."); return; }
  chooseFile(event.dataTransfer.files[0]);
});
$("#import-form").addEventListener("input", markReadingChanged);
$("#import-form").addEventListener("change", (event) => {
  if (event.target.id === "has-header") $("#header-row").disabled = !event.target.checked;
  if (event.target.id === "date-format") {
    const custom = event.target.value === "custom";
    $("#custom-date-field").hidden = !custom;
    $("#custom-date-format").required = custom;
  }
  markReadingChanged();
});
$("#import-form").addEventListener("submit", (event) => { event.preventDefault(); const options = readingOptions(); if (options) loadPreview(options); });
$("#confirm-reading").addEventListener("click", () => {
  if (!canUsePreview() || state.busy) return;
  state.confirmed = true;
  if (!state.queryInitialized) initializeQuery();
  renderQueryEditor(); clearError(); showPane("query");
});
$("#select-all-columns").addEventListener("click", () => { state.selected = new Set(state.preview.columns.map((column) => column.name)); markQueryChanged(); renderQueryEditor(); });
$("#add-group").addEventListener("click", () => {
  const column = selectedColumns().find((item) => !state.groups.some((group) => group.column === item.name));
  if (!column) return;
  const group = { id: nextId++, column: column.name, period: null };
  state.groups.push(group); markQueryChanged(); renderBuilders(); $(`#group-${group.id}-column`).focus();
});
$("#add-metric").addEventListener("click", () => {
  const candidates = [{ operation: "row_count", column: null }];
  for (const operation of ["sum", "mean", "median", "min", "max", "count", "distinct_count"]) {
    for (const column of eligibleMetricColumns(operation)) candidates.push({ operation, column: column.name });
  }
  const candidate = candidates.find((item) => !state.metrics.some((metric) => metric.operation === item.operation && metric.column === item.column));
  if (!candidate) { showError("Os cálculos disponíveis já foram adicionados. Edite ou remova um cálculo existente."); return; }
  const metric = { id: nextId++, ...candidate };
  state.metrics.push(metric); markQueryChanged(); renderBuilders(); $(`#metric-${metric.id}-operation`).focus();
});
$("#add-filter").addEventListener("click", () => {
  const filter = { id: nextId++, column: selectedColumns()[0].name, operator: "eq", raw: "", includeNull: false };
  state.filters.push(filter); $("#filters-details").open = true;
  markQueryChanged(); renderBuilders(); $(`#filter-${filter.id}-column`).focus();
});
$("#include-null-groups").addEventListener("change", markQueryChanged);
$("#query-form").addEventListener("submit", (event) => { event.preventDefault(); calculate(); });
$("#back-to-reading").addEventListener("click", () => { clearError(); showPane("preview"); });
$("#edit-query").addEventListener("click", () => { clearError(); showPane("query"); });
$("#chart-metric").addEventListener("change", updateChart);
$("#previous-page").addEventListener("click", () => { if (state.page > 0) { state.page -= 1; renderResultTable(); } });
$("#next-page").addEventListener("click", () => { if ((state.page + 1) * PAGE_SIZE < state.table.rows.length) { state.page += 1; renderResultTable(); } });
$("#download-csv").addEventListener("click", () => { if (state.analysis) downloadFile(exportFilename(state.analysis.filename, "csv"), toCSV(state.table), "text/csv;charset=utf-8"); });
$("#download-json").addEventListener("click", () => { if (state.analysis) downloadFile(exportFilename(state.analysis.filename, "json"), stringifyJSON(state.analysis, 2) + "\n", "application/json;charset=utf-8"); });
let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { resizeCharts(); updateScrollHints(); }, 150);
});
for (const [step, symbol] of Object.entries({ upload: "upload", preview: "table", query: "settings", results: "chart" })) {
  $(`[data-step="${step}"]`).prepend(icon(symbol, "nav-icon"));
}
for (const [index, card] of [...document.querySelectorAll(".capabilities p")].entries()) {
  const symbol = element("span", null, "capability-icon");
  symbol.append(icon(["table", "settings", "download"][index]));
  card.prepend(symbol);
}
document.fonts?.ready.then(resizeCharts);
updateNavigation();
