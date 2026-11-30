"""Agregações numéricas compartilhadas pelas consultas e pelo resumo de dados."""

import math
from numbers import Integral

import numpy as np
import pandas as pd
from pandas.api.types import is_integer_dtype


def _finite_scalar(value) -> int | float | None:
    if value is None or value is pd.NA or pd.isna(value):
        return None
    if isinstance(value, Integral):
        return int(value)
    try:
        number = float(value)
    except (OverflowError, TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def numeric_aggregate(series: pd.Series, operation: str) -> int | float | None:
    """Retorna null para conjuntos sem valores ou resultados não finitos.

    Inteiros são somados como inteiros Python para evitar o overflow dos tipos
    fixos do NumPy. Nenhuma das operações altera a série recebida.
    """
    if operation not in {"sum", "mean", "median", "min", "max"}:
        raise ValueError(f"Operação numérica desconhecida: {operation}.")

    present = series.dropna()
    if present.empty:
        return None

    if is_integer_dtype(present.dtype):
        if operation == "sum":
            return sum(int(value) for value in present)
        if operation == "mean":
            return _finite_scalar(sum(int(value) for value in present) / len(present))
        if operation == "median":
            ordered = sorted(int(value) for value in present)
            middle = len(ordered) // 2
            if len(ordered) % 2:
                return ordered[middle]
            total = ordered[middle - 1] + ordered[middle]
            return total // 2 if total % 2 == 0 else _finite_scalar(total / 2)

    with np.errstate(invalid="ignore", over="ignore", divide="ignore"):
        if operation == "sum":
            value = present.sum(min_count=1)
        else:
            value = getattr(present, operation)()
    return _finite_scalar(value)
