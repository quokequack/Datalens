"""Consultas estruturadas sem execução de expressões fornecidas pelo visitante."""

from dataclasses import dataclass
from datetime import date, datetime
import math
from numbers import Integral, Real
import re

import pandas as pd
from pandas.api.types import (
    is_bool_dtype,
    is_complex_dtype,
    is_datetime64_any_dtype,
    is_integer_dtype,
    is_numeric_dtype,
)

from app.metrics import numeric_aggregate
from app.schemas import FilterCondition, QueryOptions


class QueryError(ValueError):
    """Consulta válida como JSON, mas incompatível com os dados importados."""


@dataclass
class QueryExecution:
    dataframe: pd.DataFrame
    result: dict


_ISO_DATE = re.compile(
    r"^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$"
)
_NUMERIC_METRICS = {"sum", "mean", "median", "min", "max"}
_ORDERED_FILTERS = {"gt", "gte", "lt", "lte"}


def _kind(series: pd.Series) -> str:
    if is_bool_dtype(series.dtype):
        return "boolean"
    if is_datetime64_any_dtype(series.dtype):
        return "date"
    if is_numeric_dtype(series.dtype) and not is_complex_dtype(series.dtype):
        return "number"
    return "text"


def _json_scalar(value):
    """Normaliza somente a saída; valores não finitos continuam nos cálculos."""
    if value is None or value is pd.NA or value is pd.NaT or pd.isna(value):
        return None
    if isinstance(value, (datetime, date, pd.Timestamp)):
        return value.isoformat()
    if isinstance(value, bool):
        return value
    if isinstance(value, Integral):
        return int(value)
    if isinstance(value, Real):
        number = float(value)
        return number if math.isfinite(number) else None
    if hasattr(value, "item"):
        return _json_scalar(value.item())
    return str(value)


def _compatible_value(series: pd.Series, value, column: str):
    kind = _kind(series)
    if kind == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise QueryError(f"O filtro da coluna '{column}' precisa de um número JSON, sem aspas.")
        return value
    if kind == "boolean":
        if not isinstance(value, bool):
            raise QueryError(f"O filtro da coluna '{column}' precisa de true ou false.")
        return value
    if kind == "text":
        if not isinstance(value, str):
            raise QueryError(f"O filtro da coluna '{column}' precisa de um texto.")
        return value

    if not isinstance(value, str) or not _ISO_DATE.fullmatch(value):
        raise QueryError(
            f"O filtro da coluna '{column}' precisa de uma data ISO, como 2026-01-31 ou 2026-01-31T12:00:00."
        )
    try:
        timestamp = pd.Timestamp(value)
    except (ValueError, OverflowError) as exc:
        raise QueryError(f"A data do filtro da coluna '{column}' é inválida.") from exc
    timezone = series.dt.tz
    if (timezone is None) != (timestamp.tzinfo is None):
        raise QueryError(
            f"O fuso horário da data do filtro é incompatível com a coluna '{column}'. "
            "Use datas com fuso para colunas com fuso e datas sem fuso para colunas sem fuso."
        )
    return timestamp.tz_convert(timezone) if timezone is not None else timestamp


def _validated_filter(series: pd.Series, condition: FilterCondition):
    operation = condition.operator
    if operation in ("is_null", "not_null"):
        return None
    if operation == "contains" and _kind(series) != "text":
        raise QueryError(f"O filtro contains só pode ser usado em colunas de texto: '{condition.column}'.")
    if operation in _ORDERED_FILTERS and _kind(series) not in ("number", "date"):
        raise QueryError(
            f"O filtro {operation} só pode ser usado em colunas numéricas ou de data: '{condition.column}'."
        )
    if operation in ("in", "not_in"):
        return [
            None if value is None else _compatible_value(series, value, condition.column)
            for value in condition.value
        ]
    return _compatible_value(series, condition.value, condition.column)


def _filter_mask(series: pd.Series, operation: str, value) -> pd.Series:
    present = series.notna()
    if operation == "is_null":
        return ~present
    if operation == "not_null":
        return present
    if operation == "contains":
        return series.str.contains(value, case=True, regex=False, na=False) & present
    if operation in ("in", "not_in"):
        include_null = any(item is None for item in value)
        members = [item for item in value if item is not None]
        compared = series.astype(object) if is_integer_dtype(series.dtype) else series
        matched = compared.isin(pd.Series(members, dtype=object))
        if operation == "in":
            return matched | ~present if include_null else matched & present
        return ~matched & present

    # Comparações de inteiros grandes devem preservar a precisão do valor JSON.
    compared = series.astype(object) if is_integer_dtype(series.dtype) else series
    comparisons = {
        "eq": compared.eq,
        "ne": compared.ne,
        "gt": compared.gt,
        "gte": compared.ge,
        "lt": compared.lt,
        "lte": compared.le,
    }
    return comparisons[operation](value).fillna(False) & present


def _metrics(dataframe: pd.DataFrame, specifications) -> list[dict]:
    results = []
    for specification in specifications:
        operation = specification.operation
        column = specification.column
        if operation == "row_count":
            value = len(dataframe)
        elif operation == "count":
            value = int(dataframe[column].notna().sum())
        elif operation == "distinct_count":
            value = int(dataframe[column].nunique(dropna=True))
        else:
            value = numeric_aggregate(dataframe[column], operation)
        results.append({"operation": operation, "column": column, "value": value})
    return results


def _period_keys(series: pd.Series, period: str) -> pd.Series:
    year = series.dt.year.astype("Int64").astype("string").str.zfill(4)
    if period == "year":
        return year
    month = series.dt.month.astype("Int64").astype("string").str.zfill(2)
    if period == "month":
        return year + "-" + month
    day = series.dt.day.astype("Int64").astype("string").str.zfill(2)
    return year + "-" + month + "-" + day


class QueryEngine:
    def execute(self, dataframe: pd.DataFrame, query: QueryOptions) -> QueryExecution:
        if not dataframe.columns.is_unique or any(not isinstance(name, str) for name in dataframe.columns):
            raise QueryError("A consulta precisa de nomes de coluna textuais e únicos.")
        columns = list(dataframe.columns) if query.columns is None else list(query.columns)
        actual_columns = set(dataframe.columns)
        for column in columns:
            if column not in actual_columns:
                raise QueryError(f"A coluna selecionada '{column}' não existe na tabela.")

        allowed_columns = set(columns)

        def require_column(column):
            if column not in actual_columns:
                raise QueryError(f"A coluna '{column}' não existe na tabela.")
            if column not in allowed_columns:
                raise QueryError(f"A coluna '{column}' precisa estar incluída em columns.")

        # Toda a consulta é validada antes de filtrar, inclusive quando não há registros.
        validated_filters = []
        for condition in query.filters:
            require_column(condition.column)
            value = _validated_filter(dataframe[condition.column], condition)
            validated_filters.append((condition, value))
        for grouping in query.group_by:
            require_column(grouping.column)
            if grouping.period is not None and _kind(dataframe[grouping.column]) != "date":
                raise QueryError(
                    f"Agrupar '{grouping.column}' por período exige uma coluna de data já convertida na importação."
                )
        for specification in query.metrics:
            if specification.column is not None:
                require_column(specification.column)
            if specification.operation in _NUMERIC_METRICS and _kind(dataframe[specification.column]) != "number":
                raise QueryError(
                    f"A métrica {specification.operation} exige uma coluna numérica. "
                    f"'{specification.column}' não é numérica; converta seu tipo na importação se necessário."
                )

        mask = pd.Series(True, index=dataframe.index, dtype=bool)
        for condition, value in validated_filters:
            mask &= _filter_mask(dataframe[condition.column], condition.operator, value)
        filtered = dataframe.loc[mask, columns].copy()
        metrics = _metrics(filtered, query.metrics)
        groups = []
        excluded_rows = 0
        percentage_base = len(filtered)
        if query.group_by:
            group_columns = [grouping.column for grouping in query.group_by]
            keys = pd.DataFrame(index=filtered.index)
            for grouping in query.group_by:
                source = filtered[grouping.column]
                values = _period_keys(source, grouping.period) if grouping.period is not None else source
                # Ausências e infinitos compartilham a chave JSON null.
                # Construir como object evita que ints grandes + None sejam
                # convertidos para float antes da fatorização dos grupos.
                keys[grouping.column] = pd.Series(
                    [_json_scalar(value) for value in values],
                    index=values.index,
                    dtype=object,
                )
            if not query.include_null_groups:
                eligible = keys.notna().all(axis=1)
                excluded_rows = int((~eligible).sum())
                grouped_data = filtered.iloc[eligible.to_numpy()]
                keys = keys.iloc[eligible.to_numpy()]
                percentage_base -= excluded_rows
            else:
                grouped_data = filtered

            keys = keys.reset_index(drop=True)
            # Agrupar pelos códigos preserva também inteiros acima de 2**53:
            # índices de grupo do pandas podem converter ints + null para float.
            codes = pd.DataFrame({
                column: pd.factorize(keys[column], sort=False, use_na_sentinel=False)[0]
                for column in group_columns
            })
            grouped = codes.groupby(group_columns, dropna=False, sort=False, observed=True)
            ordered_groups = sorted(grouped.indices.items(), key=lambda item: int(item[1][0]))
            for _, positions in ordered_groups:
                first_key = keys.iloc[int(positions[0])]
                count = len(positions)
                groups.append({
                    "keys": {column: _json_scalar(first_key[column]) for column in group_columns},
                    "row_count": count,
                    "percentage": count / percentage_base * 100,
                    "metrics": _metrics(grouped_data.iloc[positions], query.metrics),
                })

        effective_query = query.model_copy(update={"columns": columns}, deep=True)
        result = {
            "query": effective_query.model_dump(mode="json"),
            "source_rows": len(dataframe),
            "filtered_rows": len(filtered),
            "excluded_group_rows": excluded_rows,
            "percentage_base": percentage_base,
            "metrics": metrics,
            "groups": groups,
        }
        return QueryExecution(dataframe=filtered, result=result)
