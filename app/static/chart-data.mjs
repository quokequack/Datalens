import { formatValue, metricLabel } from "./data.mjs";

const MAX_SAFE_COUNT = BigInt(Number.MAX_SAFE_INTEGER);

function count(value = 0) {
  if (typeof value === "bigint" && value >= 0n) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
  throw new TypeError("A contagem do gráfico precisa ser um inteiro não negativo e exato.");
}

function compactCount(value) {
  return value <= MAX_SAFE_COUNT ? Number(value) : value;
}

export function sumCounts(values) {
  return compactCount(values.reduce((total, value) => total + BigInt(count(value)), 0n));
}

function subtractCounts(left, right) {
  const difference = BigInt(count(left)) - BigInt(count(right));
  if (difference < 0n) throw new TypeError("A contagem de ausências excede os registros da coluna.");
  return compactCount(difference);
}

export function percentage(countValue, total) {
  if (total === 0 || total === 0n) return 0;
  if (typeof countValue === "bigint" || typeof total === "bigint") {
    return Number(BigInt(count(countValue)) * 10_000_000_000n / BigInt(count(total))) / 100_000_000;
  }
  return count(countValue) / count(total) * 100;
}

export function groupLabel(group, groupings) {
  return groupings.length === 1
    ? formatValue(group.keys[groupings[0].column])
    : groupings.map((grouping) => `${grouping.column}: ${formatValue(group.keys[grouping.column])}`).join(" / ");
}

function metricValue(group, metric) {
  if (metric === null) return group.row_count;
  return group.metrics.find((item) => item.operation === metric.operation
    && (item.column ?? null) === (metric.column ?? null))?.value ?? null;
}

function periodTime(value, period) {
  if (typeof value !== "string") return null;
  const date = period === "year" ? `${value}-01-01` : period === "month" ? `${value}-01` : value;
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function comparisonModel(response, metric = null, limit = 20) {
  const result = response?.query_result;
  const groupings = result?.query?.group_by ?? [];
  if (!groupings.length) return { kind: "quality", entries: [], total: 0 };
  const kind = groupings.length === 1 && groupings[0].period ? "line" : "bar";
  const entries = (result.groups ?? []).map((group) => ({
    label: groupLabel(group, groupings),
    value: metricValue(group, metric),
    time: kind === "line" ? periodTime(group.keys[groupings[0].column], groupings[0].period) : null,
  }));
  const dated = kind === "line"
    ? entries.filter((entry) => entry.time !== null).sort((left, right) => left.time - right.time)
    : entries;
  return {
    kind,
    entries: dated.slice(0, limit),
    total: dated.length,
    missingDates: entries.length - dated.length,
    label: metric === null ? "Quantidade de registros" : metricLabel(metric),
    period: kind === "line" ? groupings[0].period : null,
  };
}

export function qualityModel(response, limit = 12) {
  const analysis = response?.analysis ?? {};
  const filled = analysis.preenchidos_por_coluna ?? {};
  const missing = analysis.nulos_por_coluna ?? {};
  const names = [...new Set([...Object.keys(filled), ...Object.keys(missing)])];
  const records = count(analysis.total_registros ?? 0);
  const columns = names.map((name) => {
    const absent = count(missing[name] ?? 0);
    const present = Object.hasOwn(filled, name) ? count(filled[name]) : subtractCounts(records, absent);
    return { name, filled: present, missing: absent, total: sumCounts([present, absent]) };
  });
  return {
    columns: columns.slice(0, limit),
    totalColumns: columns.length,
    records,
    totalFilled: sumCounts(columns.map((column) => column.filled)),
    totalMissing: sumCounts(columns.map((column) => column.missing)),
    totalCells: sumCounts(columns.map((column) => column.total)),
  };
}

export function compositionModel(response, limit = 5) {
  const result = response?.query_result;
  const groupings = result?.query?.group_by ?? [];
  if (groupings.length) {
    const total = count(result.percentage_base ?? 0);
    const sorted = (result.groups ?? []).map((group, index) => ({
      label: groupLabel(group, groupings),
      count: count(group.row_count),
      index,
    })).sort((left, right) => left.count > right.count ? -1 : left.count < right.count ? 1 : left.index - right.index);
    const slices = sorted.slice(0, limit).map((group) => ({
      label: group.label, count: group.count, percentage: percentage(group.count, total),
    }));
    const remainder = sorted.slice(limit);
    if (remainder.length) {
      const remaining = sumCounts(remainder.map((group) => group.count));
      slices.push({
        label: `Outros (${formatValue(remainder.length)} ${remainder.length === 1 ? "grupo" : "grupos"})`,
        count: remaining,
        percentage: percentage(remaining, total),
      });
    }
    return {
      kind: "groups",
      total,
      slices,
      totalGroups: sorted.length,
      combinedGroups: remainder.length,
      excludedRows: count(result.excluded_group_rows ?? 0),
    };
  }
  const quality = qualityModel(response, Infinity);
  return {
    kind: "cells",
    total: quality.totalCells,
    totalGroups: 0,
    combinedGroups: 0,
    excludedRows: 0,
    slices: [
      { label: "Preenchidas", count: quality.totalFilled, percentage: percentage(quality.totalFilled, quality.totalCells) },
      { label: "Ausentes", count: quality.totalMissing, percentage: percentage(quality.totalMissing, quality.totalCells) },
    ],
  };
}
