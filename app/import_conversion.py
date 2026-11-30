from datetime import date, datetime
import re

import pandas as pd

from app.schemas import ImportOptions, ImportWarning


def _missing(value) -> bool:
    if value is None or value is pd.NA or value is pd.NaT:
        return True
    if isinstance(value, str):
        return not value.strip()
    return bool(pd.isna(value))


def _examples(values: pd.Series) -> list[str]:
    examples = []
    for value in values:
        example = str(value)[:200]
        if example not in examples:
            examples.append(example)
        if len(examples) == 5:
            break
    return examples


def _text(values: pd.Series) -> pd.Series:
    return values.map(lambda value: pd.NA if _missing(value) else str(value)).astype("string")


def _numbers(values: pd.Series, options: ImportOptions) -> pd.Series:
    decimal = re.escape(options.decimal)
    integer = r"\d+"
    if options.thousands is not None:
        thousands = re.escape(options.thousands)
        integer = rf"(?:\d+|\d{{1,3}}(?:{thousands}\d{{3}})+)"
    pattern = re.compile(
        rf"^[+-]?(?:(?:{integer}(?:{decimal}\d*)?|{decimal}\d+)(?:[eE][+-]?\d+)?|inf(?:inity)?)$",
        re.IGNORECASE,
    )

    def normalize(value):
        if _missing(value):
            return pd.NA
        if isinstance(value, bool):
            return int(value)
        if isinstance(value, (int, float)):
            return value
        if not isinstance(value, str):
            return pd.NA
        value = value.strip()
        if not pattern.fullmatch(value):
            return pd.NA
        if options.thousands is not None:
            value = value.replace(options.thousands, "")
        if options.decimal != ".":
            value = value.replace(options.decimal, ".")
        return value

    return pd.to_numeric(
        values.map(normalize), errors="coerce", dtype_backend="numpy_nullable"
    )


def _dates(values: pd.Series, options: ImportOptions) -> pd.Series:
    def convert(value):
        if _missing(value):
            return pd.NaT
        if isinstance(value, (date, datetime, pd.Timestamp)):
            return pd.Timestamp(value)
        if not isinstance(value, str):
            return pd.NaT
        return pd.to_datetime(
            value.strip(), format=options.date_format or "ISO8601", errors="coerce"
        )

    converted = values.map(convert)
    try:
        return pd.to_datetime(converted)
    except ValueError:
        return pd.to_datetime(converted, utc=True)


def _booleans(values: pd.Series) -> pd.Series:
    recognized = {
        "true": True, "false": False, "sim": True, "não": False, "nao": False,
        "yes": True, "no": False, "1": True, "0": False,
    }

    def convert(value):
        if _missing(value):
            return pd.NA
        if isinstance(value, bool):
            return value
        if isinstance(value, (int, float)):
            return bool(value) if value in (0, 1) else pd.NA
        return recognized.get(str(value).strip().casefold(), pd.NA)

    return values.map(convert).astype("boolean")


def _conversion_warning(column: str, original: pd.Series, converted: pd.Series) -> ImportWarning | None:
    failures = original.notna() & converted.isna()
    if not failures.any():
        return None
    return ImportWarning(
        code="type_conversion",
        message="Valores incompatíveis com o tipo selecionado foram convertidos em valores ausentes.",
        column=column,
        count=int(failures.sum()),
        examples=_examples(original[failures]),
    )


def convert_columns(
    dataframe: pd.DataFrame, options: ImportOptions
) -> tuple[pd.DataFrame, list[ImportWarning]]:
    dataframe = dataframe.copy()
    warnings = []
    for column in dataframe.columns:
        values = dataframe[column].map(lambda value: pd.NA if _missing(value) else value)
        present = values[values.notna()]
        requested = options.column_types.get(column)
        if requested == "text":
            dataframe[column] = _text(values)
            continue
        if requested is not None:
            if requested == "number":
                converted = _numbers(values, options)
            elif requested == "date":
                converted = _dates(values, options)
            else:
                converted = _booleans(values)
            warning = _conversion_warning(column, values, converted)
            if warning is not None:
                warnings.append(warning)
            dataframe[column] = converted
            continue

        if present.empty:
            dataframe[column] = _text(values)
            continue
        if present.map(lambda value: isinstance(value, bool)).all():
            dataframe[column] = _booleans(values)
            continue
        if present.map(lambda value: isinstance(value, (date, datetime, pd.Timestamp))).all():
            dataframe[column] = _dates(values, options)
            continue

        textual = present.map(lambda value: str(value).strip())
        leading = textual.str.fullmatch(r"[+-]?0\d+")
        if leading.any():
            dataframe[column] = _text(values)
            warnings.append(ImportWarning(
                code="leading_zeroes",
                message="Valores com zeros à esquerda foram preservados como texto. Se forem medidas, selecione o tipo numérico explicitamente.",
                column=column, count=int(leading.sum()), examples=_examples(present[leading]),
            ))
            continue

        numbers = _numbers(values, options)
        if numbers.notna().sum() == len(present):
            dataframe[column] = numbers
            continue

        boolean_words = {"true", "false", "sim", "não", "nao", "yes", "no"}
        if textual.str.casefold().isin(boolean_words).all():
            dataframe[column] = _booleans(values)
            continue
        iso_dates = textual.str.fullmatch(r"\d{4}-\d{2}-\d{2}(?:[T ].*)?")
        if iso_dates.all():
            dates = _dates(values, options)
            if dates.notna().sum() == len(present):
                dataframe[column] = dates
                continue

        dataframe[column] = _text(values)
        if numbers.notna().any():
            failures = values.notna() & numbers.isna()
            warnings.append(ImportWarning(
                code="mixed_types",
                message="A coluna mistura números e outros valores e foi preservada como texto. Escolha um tipo para convertê-la.",
                column=column, count=int(failures.sum()), examples=_examples(values[failures]),
            ))
        else:
            numeric_like = textual.str.fullmatch(r"[+-]?\d[\d., ]*")
            if numeric_like.any():
                warnings.append(ImportWarning(
                    code="numeric_format",
                    message="Há valores parecidos com números que não seguem o formato selecionado. Confira os separadores decimal e de milhar.",
                    column=column, count=int(numeric_like.sum()), examples=_examples(present[numeric_like]),
                ))
        ambiguous_dates = textual.str.fullmatch(r"\d{1,2}[/-]\d{1,2}[/-]\d{2,4}(?:\s.*)?")
        if ambiguous_dates.any():
            warnings.append(ImportWarning(
                code="ambiguous_dates",
                message="Datas fora do formato ISO foram preservadas como texto. Selecione o tipo de data e informe date_format para evitar ambiguidades.",
                column=column, count=int(ambiguous_dates.sum()), examples=_examples(present[ambiguous_dates]),
            ))
    return dataframe, warnings
