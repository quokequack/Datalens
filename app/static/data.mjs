const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const NUMBER_TOKEN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/;
const INTEGER_TOKEN = /^-?(?:0|[1-9]\d*)$/;
const METRIC_NAMES = {
  row_count: "Quantidade de registros",
  count: "Valores preenchidos",
  distinct_count: "Valores distintos",
  sum: "Soma",
  mean: "Média",
  median: "Mediana",
  std: "Desvio padrão",
  min: "Mínimo",
  max: "Máximo",
  "25%": "Primeiro quartil",
  "50%": "Mediana",
  "75%": "Terceiro quartil",
};

/** Parse JSON without rounding integer tokens before the application sees them. */
export function parseJSON(source) {
  if (typeof source !== "string") source = String(source);
  let position = 0;

  const invalid = () => {
    throw new SyntaxError(`JSON inválido na posição ${position}.`);
  };
  const whitespace = () => {
    while (/[\t\n\r ]/.test(source[position] ?? "\0")) position += 1;
  };
  const string = () => {
    const start = position;
    if (source[position++] !== '"') invalid();
    while (position < source.length) {
      const character = source[position++];
      if (character === '"') return JSON.parse(source.slice(start, position));
      if (character === "\\") position += 1;
    }
    return invalid();
  };

  function value(depth) {
    if (depth > 256) throw new SyntaxError("A resposta JSON tem níveis demais.");
    whitespace();
    const character = source[position];
    if (character === '"') return string();
    if (character === "[") {
      position += 1;
      const result = [];
      whitespace();
      if (source[position] === "]") {
        position += 1;
        return result;
      }
      while (position < source.length) {
        result.push(value(depth + 1));
        whitespace();
        const separator = source[position++];
        if (separator === "]") return result;
        if (separator !== ",") invalid();
      }
      return invalid();
    }
    if (character === "{") {
      position += 1;
      const result = {};
      whitespace();
      if (source[position] === "}") {
        position += 1;
        return result;
      }
      while (position < source.length) {
        whitespace();
        if (source[position] !== '"') invalid();
        const key = string();
        whitespace();
        if (source[position++] !== ":") invalid();
        // Assignment to __proto__ must create a data property, as JSON.parse does.
        Object.defineProperty(result, key, {
          value: value(depth + 1), enumerable: true, configurable: true, writable: true,
        });
        whitespace();
        const separator = source[position++];
        if (separator === "}") return result;
        if (separator !== ",") invalid();
      }
      return invalid();
    }
    for (const [token, parsed] of [["true", true], ["false", false], ["null", null]]) {
      if (source.startsWith(token, position)) {
        position += token.length;
        return parsed;
      }
    }
    const match = source.slice(position).match(NUMBER_TOKEN);
    if (!match) return invalid();
    const token = match[0];
    position += token.length;
    if (INTEGER_TOKEN.test(token)) {
      const integer = BigInt(token);
      if (integer > MAX_SAFE_BIGINT || integer < -MAX_SAFE_BIGINT) return integer;
    }
    return Number(token);
  }

  const result = value(0);
  whitespace();
  if (position !== source.length) invalid();
  return result;
}

/** JSON.stringify semantics for data values, with exact BigInt number tokens. */
export function stringifyJSON(value, space = 2) {
  const gap = typeof space === "number"
    ? " ".repeat(Math.max(0, Math.min(10, Math.trunc(space) || 0)))
    : typeof space === "string" ? space.slice(0, 10) : "";
  const ancestors = new Set();

  function serialize(input, depth, key) {
    if (input && typeof input === "object" && typeof input.toJSON === "function") {
      input = input.toJSON(key);
    }
    if (input === null) return "null";
    if (typeof input === "bigint") return input.toString();
    if (typeof input === "string" || typeof input === "boolean") return JSON.stringify(input);
    if (typeof input === "number") return Number.isFinite(input) ? String(input) : "null";
    if (typeof input !== "object") return undefined;
    if (ancestors.has(input)) throw new TypeError("Não é possível serializar uma referência circular.");
    ancestors.add(input);
    const indent = gap.repeat(depth);
    const nextIndent = gap.repeat(depth + 1);
    let result;
    if (Array.isArray(input)) {
      const items = Array.from(input, (item, index) => serialize(item, depth + 1, String(index)) ?? "null");
      result = items.length === 0 ? "[]" : gap
        ? `[\n${nextIndent}${items.join(`,\n${nextIndent}`)}\n${indent}]`
        : `[${items.join(",")}]`;
    } else {
      const entries = [];
      for (const name of Object.keys(input)) {
        const item = serialize(input[name], depth + 1, name);
        if (item !== undefined) entries.push(`${JSON.stringify(name)}:${gap ? " " : ""}${item}`);
      }
      result = entries.length === 0 ? "{}" : gap
        ? `{\n${nextIndent}${entries.join(`,\n${nextIndent}`)}\n${indent}}`
        : `{${entries.join(",")}}`;
    }
    ancestors.delete(input);
    return result;
  }

  return serialize(value, 0, "");
}

const standardNumber = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 6 });
const tinyNumber = new Intl.NumberFormat("pt-BR", {
  notation: "scientific", maximumSignificantDigits: 6,
});

export function formatValue(value) {
  if (value === null || value === undefined) return "Sem valor";
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (typeof value === "bigint") return standardNumber.format(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "Sem valor";
    if (value !== 0 && Math.abs(value) < 0.000001) return tinyNumber.format(value);
    return standardNumber.format(Object.is(value, -0) ? 0 : value);
  }
  return String(value);
}

export function metricLabel(specification) {
  const label = METRIC_NAMES[specification?.operation] ?? specification?.operation ?? "Resultado";
  return specification?.column != null && specification.operation !== "row_count"
    ? `${label} · ${specification.column}` : label;
}

function metricValue(metrics, specification) {
  return metrics.find((item) => item.operation === specification.operation
    && (item.column ?? null) === (specification.column ?? null))?.value ?? null;
}

export function buildResultsTable(response) {
  const result = response?.query_result;
  if (result?.query?.group_by?.length) {
    const groupColumns = result.query.group_by.map((group) => group.column);
    const metrics = result.query.metrics.filter((metric) => metric.operation !== "row_count");
    return {
      headers: [...groupColumns, "Registros", "Percentual (%)", ...metrics.map(metricLabel)],
      rows: result.groups.map((group) => [
        ...groupColumns.map((column) => group.keys[column] ?? null),
        group.row_count, group.percentage,
        ...metrics.map((metric) => metricValue(group.metrics, metric)),
      ]),
      caption: result.groups.length
        ? `${formatValue(result.groups.length)} ${result.groups.length === 1 ? "grupo" : "grupos"}. Percentuais sobre ${formatValue(result.percentage_base)} ${result.percentage_base === 1 ? "registro" : "registros"}.`
        : "Nenhum grupo contém registros com a configuração atual.",
    };
  }
  if (result) {
    return {
      headers: ["Cálculo", "Coluna", "Resultado"],
      rows: result.filtered_rows === 0 ? [] : result.metrics.map((metric) => [
        METRIC_NAMES[metric.operation] ?? metric.operation,
        metric.column ?? "Todos os registros", metric.value,
      ]),
      caption: result.filtered_rows === 0
        ? "Nenhum registro atende aos filtros."
        : `Cálculos sobre ${formatValue(result.filtered_rows)} registros.`,
    };
  }
  const analysis = response?.analysis;
  const rows = [];
  if (analysis?.total_registros > 0) {
    rows.push([METRIC_NAMES.row_count, "Todos os registros", analysis.total_registros]);
    for (const [column, count] of Object.entries(analysis.preenchidos_por_coluna ?? {})) {
      rows.push([METRIC_NAMES.count, column, count]);
    }
    for (const [column, count] of Object.entries(analysis.distintos_por_coluna ?? {})) {
      rows.push([METRIC_NAMES.distinct_count, column, count]);
    }
    for (const [column, statistics] of Object.entries(analysis.estatisticas ?? {})) {
      for (const operation of ["sum", "mean", "median", "std", "min", "25%", "75%", "max"]) {
        if (Object.hasOwn(statistics, operation)) rows.push([METRIC_NAMES[operation], column, statistics[operation]]);
      }
    }
  }
  return { headers: ["Cálculo", "Coluna", "Resultado"], rows, caption: "Resumo da análise." };
}

function csvValue(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return Number.isFinite(value) ? String(value).replace(".", ",") : "";
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  let text = String(value);
  if (/^\s*[=+\-@]/u.test(text) || /^[\t\r\n]/u.test(text)) text = `'${text}`;
  return /[;"\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCSV(table) {
  return "\uFEFF" + [table.headers, ...table.rows]
    .map((row) => row.map(csvValue).join(";"))
    .join("\r\n") + "\r\n";
}

export function exportFilename(original, extension) {
  const suffix = String(extension).replace(/^\./u, "").toLowerCase();
  if (!/^[a-z0-9]+$/u.test(suffix)) throw new TypeError("Extensão de exportação inválida.");
  const base = String(original ?? "analise").replace(/\.[^.]*$/u, "")
    .replace(/[\\/:"*?<>|\u0000-\u001F]/gu, "_").trim().replace(/[. ]+$/u, "");
  return `${Array.from(base || "analise").slice(0, 120).join("")}-resultados.${suffix}`;
}

export function downloadFile(filename, content, mime = "application/octet-stream") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.hidden = true;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
