import "./vendor/chart.umd.js";
import { formatValue } from "./data.mjs";
import { comparisonModel, compositionModel, qualityModel } from "./chart-data.mjs";

const Chart = globalThis.Chart;
const FONT = 'Epilogue, "Helvetica Neue", Helvetica, Arial, sans-serif';
const COLORS = {
  forest: "#3B563F", dark: "#293B2F", sage: "#8B9D83", moss: "#606C38",
  clay: "#B08B6E", terracotta: "#C66B3D", ochre: "#C08E3A",
  sand: "#E8DCC7", oat: "#D4B895", muted: "#58664D", line: "#BAC1A6",
};
const PALETTE = [COLORS.forest, COLORS.sage, COLORS.terracotta, COLORS.ochre, COLORS.clay, COLORS.moss];
const instances = new Map();
const percentageFormat = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 });
const compactNumber = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });

function destroyFor(container) {
  const chart = instances.get(container);
  if (chart) {
    chart.destroy();
    instances.delete(container);
  }
}

export function destroyCharts() {
  for (const chart of instances.values()) chart.destroy();
  instances.clear();
}

export function resizeCharts() {
  for (const chart of instances.values()) chart.resize();
}

function message(container, text) {
  destroyFor(container);
  const paragraph = container.ownerDocument.createElement("p");
  paragraph.className = "chart-empty";
  paragraph.textContent = text;
  container.replaceChildren(paragraph);
  return { kind: "empty", displayed: 0, total: 0 };
}

function appendCaption(container, text) {
  const caption = container.ownerDocument.createElement("p");
  caption.className = "chart-caption";
  caption.textContent = text;
  container.append(caption);
}

function prepareCanvas(container, label, fallback, height) {
  destroyFor(container);
  const document = container.ownerDocument;
  const wrapper = document.createElement("div");
  wrapper.className = "chart-canvas-wrap";
  wrapper.style.position = "relative";
  wrapper.style.height = `${height}px`;
  wrapper.style.minHeight = `${height}px`;
  wrapper.style.width = "100%";
  const canvas = document.createElement("canvas");
  canvas.className = "chart-canvas";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", label);
  canvas.textContent = fallback;
  wrapper.append(canvas);
  container.replaceChildren(wrapper);
  return canvas;
}

function numericValue(value) {
  if (value === null || value === undefined || typeof value === "boolean") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function geometry(values) {
  const numbers = values.map(numericValue);
  const maximum = numbers.reduce((largest, value) => value === null ? largest : Math.max(largest, Math.abs(value)), 0);
  // A normalized scale also handles a finite +1e308/-1e308 range without overflow.
  const divisor = maximum > 1e100 ? maximum : 1;
  return { divisor, values: numbers.map((value) => value === null ? null : value / divisor) };
}

function shortLabel(value, length) {
  const characters = Array.from(String(value));
  return characters.length > length ? characters.slice(0, length - 1).join("") + "…" : value;
}

function axisValue(value, divisor = 1) {
  const number = Number(value) * divisor;
  if (!Number.isFinite(number)) return "";
  return Math.abs(number) >= 1_000_000 ? compactNumber.format(number) : formatValue(number);
}

function tooltip(callbacks) {
  return {
    enabled: true,
    backgroundColor: COLORS.dark,
    titleColor: COLORS.sand,
    bodyColor: COLORS.sand,
    borderColor: COLORS.sage,
    borderWidth: 1,
    cornerRadius: 12,
    padding: 13,
    displayColors: false,
    titleFont: () => ({ family: FONT, size: 14, weight: "600" }),
    bodyFont: () => ({ family: FONT, size: 14 }),
    callbacks,
  };
}

function baseOptions() {
  const reducedMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  return {
    responsive: true,
    maintainAspectRatio: false,
    color: COLORS.dark,
    locale: "pt-BR",
    animation: reducedMotion ? false : { duration: 380, easing: "easeOutQuart" },
    transitions: { active: { animation: { duration: reducedMotion ? 0 : 140 } } },
    layout: { padding: { top: 10, right: 8, bottom: 4, left: 0 } },
    plugins: {
      legend: {
        display: false,
        labels: { font: { family: FONT, size: 14 }, color: COLORS.dark },
      },
    },
  };
}

function ticks() {
  return { color: COLORS.muted, font: { family: FONT, size: 14 }, padding: 9 };
}

function legend(container, entries) {
  const document = container.ownerDocument;
  const list = document.createElement("ul");
  list.className = "chart-legend";
  list.setAttribute("aria-label", "Legenda do gráfico");
  for (const entry of entries) {
    const item = document.createElement("li");
    item.className = "chart-legend-item";
    const swatch = document.createElement("span");
    swatch.className = "chart-legend-swatch";
    swatch.style.backgroundColor = entry.color;
    swatch.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "chart-legend-label";
    label.textContent = entry.label;
    item.append(swatch, label);
    if (entry.count !== undefined) {
      const count = document.createElement("strong");
      count.className = "chart-legend-value";
      count.textContent = formatValue(entry.count);
      item.append(count);
    }
    if (entry.percentage !== undefined) {
      const percent = document.createElement("span");
      percent.className = "chart-legend-percentage";
      percent.textContent = `${percentageFormat.format(entry.percentage)}%`;
      item.append(percent);
    }
    list.append(item);
  }
  container.append(list);
}

function createChart(container, canvas, configuration) {
  const chart = new Chart(canvas, configuration);
  instances.set(container, chart);
  return chart;
}

function barChart(container, model) {
  const plotted = geometry(model.entries.map((entry) => entry.value));
  if (plotted.values.every((value) => value === null)) {
    return message(container, "Não há valores numéricos nos grupos exibidos. Consulte a tabela com o resultado completo.");
  }
  const height = Math.max(280, Math.min(660, model.entries.length * 34 + 76));
  const canvas = prepareCanvas(container, `Gráfico de barras: ${model.label} por grupo`,
    model.entries.map((entry) => `${entry.label}: ${formatValue(entry.value)}`).join(". "), height);
  const options = baseOptions();
  options.indexAxis = "y";
  options.interaction = { mode: "nearest", axis: "y", intersect: false };
  options.plugins.tooltip = tooltip({
    title: (items) => model.entries[items[0]?.dataIndex]?.label ?? "",
    label: (context) => `${model.label}: ${formatValue(model.entries[context.dataIndex].value)}`,
  });
  options.scales = {
    x: {
      beginAtZero: true,
      border: { display: false },
      grid: { color: "rgba(139,157,131,0.23)", drawTicks: false },
      ticks: {
        ...ticks(), maxTicksLimit: 5,
        precision: model.label === "Quantidade de registros" ? 0 : undefined,
        callback: (value) => axisValue(value, plotted.divisor),
      },
    },
    y: {
      border: { display: false },
      grid: { display: false },
      ticks: {
        ...ticks(), autoSkip: false,
        callback(value) {
          return shortLabel(model.entries[Number(value)]?.label ?? "", this.chart.width < 520 ? 15 : 32);
        },
      },
    },
  };
  createChart(container, canvas, {
    type: "bar",
    data: {
      labels: model.entries.map((entry) => entry.label),
      datasets: [{
        label: model.label, data: plotted.values,
        backgroundColor: COLORS.forest, hoverBackgroundColor: COLORS.moss,
        borderRadius: 8, borderSkipped: false, borderWidth: 0,
        maxBarThickness: 26, categoryPercentage: 0.8, barPercentage: 0.88,
      }],
    },
    options,
  });
  appendCaption(container,
    `Exibindo ${formatValue(model.entries.length)} de ${formatValue(model.total)} ${model.total === 1 ? "grupo" : "grupos"}, na ordem de ocorrência no arquivo. Toque ou passe o cursor para ver os valores; a tabela contém o resultado completo.`);
  return { kind: "bar", displayed: model.entries.length, total: model.total };
}

function lineChart(container, model) {
  const plotted = geometry(model.entries.map((entry) => entry.value));
  if (plotted.values.every((value) => value === null)) {
    return message(container, "Não há datas com valores numéricos nos períodos exibidos. Consulte a tabela de resultados.");
  }
  const canvas = prepareCanvas(container, `Gráfico de linhas: ${model.label} por período`,
    model.entries.map((entry) => `${entry.label}: ${formatValue(entry.value)}`).join(". "), 320);
  const labels = new Map(model.entries.map((entry) => [entry.time, entry.label]));
  const first = model.entries[0].time;
  const last = model.entries.at(-1).time;
  const options = baseOptions();
  options.interaction = { mode: "nearest", axis: "x", intersect: false };
  options.plugins.tooltip = tooltip({
    title: (items) => model.entries[items[0]?.dataIndex]?.label ?? "",
    label: (context) => `${model.label}: ${formatValue(model.entries[context.dataIndex].value)}`,
  });
  options.scales = {
    x: {
      type: "linear",
      min: first === last ? first - 86_400_000 : first,
      max: first === last ? last + 86_400_000 : last,
      afterBuildTicks(scale) { scale.ticks = model.entries.map((entry) => ({ value: entry.time })); },
      border: { display: false },
      grid: { display: false },
      ticks: {
        ...ticks(), maxTicksLimit: 6, maxRotation: 0, autoSkip: true, align: "inner",
        callback: (value) => labels.get(Number(value)) ?? "",
      },
    },
    y: {
      beginAtZero: true,
      border: { display: false },
      grid: { color: "rgba(139,157,131,0.23)", drawTicks: false },
      ticks: {
        ...ticks(), maxTicksLimit: 5,
        precision: model.label === "Quantidade de registros" ? 0 : undefined,
        callback: (value) => axisValue(value, plotted.divisor),
      },
    },
  };
  createChart(container, canvas, {
    type: "line",
    data: {
      datasets: [{
        label: model.label,
        data: model.entries.map((entry, index) => ({ x: entry.time, y: plotted.values[index] })),
        parsing: false,
        normalized: true,
        borderColor: COLORS.forest,
        borderWidth: 2.5,
        backgroundColor: (context) => {
          const area = context.chart.chartArea;
          if (!area) return "rgba(59,86,63,0.15)";
          const gradient = context.chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
          gradient.addColorStop(0, "rgba(59,86,63,0.25)");
          gradient.addColorStop(1, "rgba(59,86,63,0.02)");
          return gradient;
        },
        pointBackgroundColor: COLORS.forest,
        pointBorderColor: COLORS.sand,
        pointBorderWidth: 2,
        pointRadius: 4,
        pointHoverRadius: 6,
        pointHitRadius: 14,
        spanGaps: false,
        tension: 0.22,
        fill: "origin",
        clip: 8,
      }],
    },
    options,
  });
  let caption = `Exibindo ${formatValue(model.entries.length)} de ${formatValue(model.total)} ${model.total === 1 ? "período" : "períodos"}, em ordem cronológica e com espaçamento proporcional ao tempo.`;
  if (model.missingDates) caption += " O grupo sem data está disponível na tabela.";
  if (model.entries.some((entry) => entry.value === null)) caption += " Valores ausentes interrompem a linha.";
  appendCaption(container, caption);
  return { kind: "line", displayed: model.entries.length, total: model.total };
}

function qualityChart(container, response) {
  const model = qualityModel(response);
  if (!model.columns.length || model.totalCells === 0 || model.totalCells === 0n) {
    return message(container, "Não há células nos registros selecionados para mostrar o preenchimento.");
  }
  const values = geometry(model.columns.flatMap((column) => [column.filled, column.missing]));
  const canvas = prepareCanvas(container, "Preenchimento por coluna",
    model.columns.map((column) => `${column.name}: ${formatValue(column.filled)} preenchidos, ${formatValue(column.missing)} ausentes`).join(". "),
    Math.max(270, model.columns.length * 33 + 68));
  const options = baseOptions();
  options.indexAxis = "y";
  options.interaction = { mode: "index", axis: "y", intersect: false };
  options.plugins.tooltip = tooltip({
    title: (items) => model.columns[items[0]?.dataIndex]?.name ?? "",
    label: (context) => {
      const column = model.columns[context.dataIndex];
      const value = context.datasetIndex === 0 ? column.filled : column.missing;
      return `${context.dataset.label}: ${formatValue(value)}`;
    },
  });
  options.scales = {
    x: {
      stacked: true, beginAtZero: true,
      border: { display: false },
      grid: { color: "rgba(139,157,131,0.23)", drawTicks: false },
      ticks: { ...ticks(), maxTicksLimit: 5, precision: 0, callback: (value) => axisValue(value, values.divisor) },
    },
    y: {
      stacked: true,
      border: { display: false }, grid: { display: false },
      ticks: {
        ...ticks(), autoSkip: false,
        callback(value) {
          return shortLabel(model.columns[Number(value)]?.name ?? "", this.chart.width < 520 ? 15 : 32);
        },
      },
    },
  };
  createChart(container, canvas, {
    type: "bar",
    data: {
      labels: model.columns.map((column) => column.name),
      datasets: [
        { label: "Preenchidos", data: model.columns.map((column, index) => values.values[index * 2]), backgroundColor: COLORS.forest, hoverBackgroundColor: COLORS.moss },
        { label: "Ausentes", data: model.columns.map((column, index) => values.values[index * 2 + 1]), backgroundColor: COLORS.oat, hoverBackgroundColor: COLORS.clay },
      ].map((dataset) => ({ ...dataset, borderRadius: 8, borderSkipped: false, maxBarThickness: 25, categoryPercentage: 0.8, barPercentage: 0.88 })),
    },
    options,
  });
  legend(container, [
    { label: "Preenchidos", color: COLORS.forest },
    { label: "Ausentes", color: COLORS.oat },
  ]);
  appendCaption(container, `Exibindo ${formatValue(model.columns.length)} de ${formatValue(model.totalColumns)} ${model.totalColumns === 1 ? "coluna" : "colunas"} selecionadas. Cada barra representa os valores preenchidos e ausentes nos registros analisados. Os detalhes completos estão na tabela de qualidade.`);
  return { kind: "quality", displayed: model.columns.length, total: model.totalColumns };
}

function centerLabel(text, subtext) {
  return {
    id: "datalens-center",
    afterDraw(chart) {
      const firstArc = chart.getDatasetMeta(0).data[0];
      if (!firstArc) return;
      const context = chart.ctx;
      const x = firstArc.x;
      const y = firstArc.y;
      const diameter = Math.max(50, firstArc.innerRadius * 1.75);
      context.save();
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillStyle = COLORS.dark;
      let size = 28;
      context.font = `600 ${size}px ${FONT}`;
      while (size > 14 && context.measureText(text).width > diameter) {
        size -= 1;
        context.font = `600 ${size}px ${FONT}`;
      }
      context.fillText(text, x, y - 9);
      context.font = `400 14px ${FONT}`;
      context.fillStyle = COLORS.muted;
      context.fillText(subtext, x, y + 19);
      context.restore();
    },
  };
}

export function renderCompositionChart(container, response) {
  const model = compositionModel(response);
  if (model.total === 0 || model.total === 0n || !model.slices.length) {
    return message(container, model.kind === "groups"
      ? "Nenhum registro participa dos grupos selecionados para calcular a participação."
      : "Não há células nos registros selecionados para calcular o preenchimento.");
  }
  const canvas = prepareCanvas(container,
    model.kind === "groups" ? "Participação dos grupos na quantidade de registros" : "Preenchimento das células",
    model.slices.map((slice) => `${slice.label}: ${formatValue(slice.count)} (${percentageFormat.format(slice.percentage)}%)`).join(". "), 250);
  const options = baseOptions();
  options.cutout = "74%";
  options.layout = { padding: 10 };
  options.plugins.tooltip = tooltip({
    title: (items) => model.slices[items[0]?.dataIndex]?.label ?? "",
    label: (context) => {
      const slice = model.slices[context.dataIndex];
      return `${formatValue(slice.count)} ${model.kind === "groups" ? "registros" : "células"} (${percentageFormat.format(slice.percentage)}%)`;
    },
  });
  const colors = model.kind === "cells" ? [COLORS.forest, COLORS.oat] : PALETTE;
  createChart(container, canvas, {
    type: "doughnut",
    data: {
      labels: model.slices.map((slice) => slice.label),
      datasets: [{
        data: model.slices.map((slice) => Number(slice.count)),
        backgroundColor: model.slices.map((slice, index) => colors[index % colors.length]),
        borderColor: COLORS.sand,
        borderWidth: 3,
        borderRadius: 5,
        spacing: 2,
        hoverOffset: 5,
      }],
    },
    options,
    plugins: [centerLabel(
      model.kind === "groups" ? formatValue(model.total) : `${percentageFormat.format(model.slices[0].percentage)}%`,
      model.kind === "groups" ? "registros na base" : "preenchidas",
    )],
  });
  legend(container, model.slices.map((slice, index) => ({ ...slice, color: colors[index % colors.length] })));
  let caption;
  if (model.kind === "groups") {
    caption = `Participação sobre ${formatValue(model.total)} registros na base completa dos percentuais.`;
    if (model.combinedGroups) caption += ` Os cinco maiores grupos aparecem individualmente; os ${formatValue(model.combinedGroups)} restantes compõem Outros.`;
    if (model.excludedRows > 0) caption += ` ${formatValue(model.excludedRows)} registros com chaves ausentes ficaram fora da base.`;
  } else {
    caption = `Preenchimento de ${formatValue(model.total)} células nas colunas selecionadas e nos registros analisados.`;
  }
  appendCaption(container, caption);
  return { kind: "doughnut", displayed: model.slices.length, total: model.kind === "groups" ? model.totalGroups : 2 };
}

export function renderQualityChart(container, response) {
  return qualityChart(container, response);
}

/** Render comparison from grouped results, or completeness from the summary. */
export function renderChart(container, response, metric = null) {
  const model = comparisonModel(response, metric);
  if (model.kind === "quality") return qualityChart(container, response);
  if (!model.entries.length) return message(container, "Não há grupos com valores disponíveis para desenhar o gráfico.");
  return model.kind === "line" ? lineChart(container, model) : barChart(container, model);
}
