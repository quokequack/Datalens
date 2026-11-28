from dataclasses import dataclass
from io import BytesIO, StringIO
from pathlib import Path
import re
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile

import pandas as pd
from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException
from pandas.errors import EmptyDataError, ParserError

from app.import_conversion import convert_columns
from app.schemas import ImportOptions, ImportWarning


class ImportReadError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


@dataclass
class ImportedData:
    dataframe: pd.DataFrame
    sheet_names: list[str]
    selected_sheet: str | None
    warnings: list[ImportWarning]


class SpreadsheetReader:
    def read(self, file_path: str | Path, options: ImportOptions | None = None) -> pd.DataFrame:
        path = Path(file_path)
        return self.read_bytes(path.read_bytes(), filename=path.name, options=options)

    def read_bytes(
        self,
        content: bytes,
        *,
        filename: str = "upload.csv",
        options: ImportOptions | None = None,
    ) -> pd.DataFrame:
        return self.import_bytes(content, filename, options).dataframe

    def import_bytes(
        self,
        content: bytes,
        filename: str,
        options: ImportOptions | None = None,
    ) -> ImportedData:
        options = options or ImportOptions()
        suffix = Path(filename).suffix.lower()
        if suffix == ".csv":
            imported = self._read_csv(content, options)
        elif suffix == ".xlsx":
            imported = self._read_excel(content, options)
        else:
            raise ImportReadError("invalid_options", "O arquivo precisa ser CSV ou Excel (.xlsx).")

        unknown = sorted(set(options.column_types) - set(imported.dataframe.columns))
        if unknown:
            names = ", ".join(unknown[:5])
            raise ImportReadError(
                "invalid_options", f"As colunas configuradas não existem na tabela: {names}."
            )
        imported.dataframe, conversion_warnings = convert_columns(imported.dataframe, options)
        imported.warnings.extend(conversion_warnings)
        return imported

    def _read_csv(self, content: bytes, options: ImportOptions) -> ImportedData:
        try:
            text = content.decode(options.encoding)
        except UnicodeError as exc:
            raise ImportReadError(
                "invalid_encoding", "Não foi possível ler o CSV com a codificação selecionada."
            ) from exc

        if not text.lstrip("\ufeff").strip():
            raise EmptyDataError("O CSV está vazio.")

        try:
            raw = pd.read_csv(
                StringIO(text), sep=options.separator, header=None,
                skiprows=options.header_row or 0, dtype=object,
                keep_default_na=False, na_filter=False, on_bad_lines="error",
            )
        except EmptyDataError as exc:
            raise ImportReadError(
                "invalid_options", "A linha de cabeçalho selecionada não existe no CSV."
            ) from exc
        except ParserError as exc:
            raise ImportReadError(
                "invalid_csv", "Não foi possível analisar o CSV. Verifique o separador e sua estrutura."
            ) from exc

        dataframe, warnings = self._apply_header(raw, options.header_row is not None)
        if len(dataframe.columns) == 1:
            sample = text.splitlines()[(options.header_row or 0) :][:10]
            alternatives = [symbol for symbol in (",", ";", "\t", "|") if symbol != options.separator]
            if any(symbol in line for line in sample for symbol in alternatives):
                warnings.append(ImportWarning(
                    code="separator_mismatch",
                    message="A tabela tem uma única coluna e contém outros separadores. Confira o separador selecionado.",
                ))
        return ImportedData(dataframe, [], None, warnings)

    def _read_excel(self, content: bytes, options: ImportOptions) -> ImportedData:
        if not content:
            raise EmptyDataError("O arquivo Excel está vazio.")

        workbook = None
        cached_workbook = None
        try:
            workbook = load_workbook(BytesIO(content), read_only=True, data_only=False)
            sheet_names = [sheet.title for sheet in workbook.worksheets]
            if not sheet_names:
                raise ImportReadError("invalid_excel", "O arquivo Excel não contém abas de dados.")
            selected = options.sheet_name
            if isinstance(selected, int):
                if selected < 0 or selected >= len(sheet_names):
                    raise ImportReadError("invalid_options", "O índice da aba selecionada não existe no Excel.")
                selected = sheet_names[selected]
            if selected not in sheet_names:
                raise ImportReadError("invalid_options", "A aba selecionada não existe no Excel.")

            worksheet = workbook[selected]
            cached_workbook = load_workbook(BytesIO(content), read_only=True, data_only=True)
            cached_worksheet = cached_workbook[selected]
            rows = []
            source_widths = []
            formula_count = missing_formula_count = error_count = 0
            missing_formulas = []
            error_cells = []
            for row, cached_row in zip(worksheet.iter_rows(), cached_worksheet.iter_rows(), strict=True):
                values = []
                source_width = 0
                for position, (cell, cached_cell) in enumerate(zip(row, cached_row, strict=True)):
                    value = cell.value
                    if not self._is_blank(value):
                        source_width = position + 1
                    if cell.data_type == "f":
                        formula_count += 1
                        value = cached_cell.value
                        if value is None:
                            missing_formula_count += 1
                            if len(missing_formulas) < 5:
                                missing_formulas.append(cell.coordinate)
                    if cell.data_type == "e" or cached_cell.data_type == "e":
                        error_count += 1
                        if len(error_cells) < 5:
                            error_cells.append(cell.coordinate)
                        value = None
                    # A formatação 00000 é comum em códigos; preserve o valor exibido.
                    if (
                        isinstance(value, (int, float)) and not isinstance(value, bool)
                        and re.fullmatch(r"0{2,}", cell.number_format or "")
                        and float(value).is_integer() and value >= 0
                    ):
                        value = str(int(value)).zfill(len(cell.number_format))
                    values.append(value)
                rows.append(values)
                source_widths.append(source_width)

            # Fórmulas sem cache e erros continuam sendo registros de origem.
            while rows and source_widths[-1] == 0:
                rows.pop()
                source_widths.pop()
            warnings = []
            if formula_count:
                warnings.append(ImportWarning(
                    code="formula_values",
                    message="Fórmulas não são executadas. A importação usa os resultados salvos pelo Excel.",
                    count=formula_count,
                ))
            if missing_formula_count:
                warnings.append(ImportWarning(
                    code="uncached_formulas",
                    message="Fórmulas sem resultado salvo foram importadas como valores ausentes. Recalcule e salve o arquivo no Excel.",
                    count=missing_formula_count, examples=missing_formulas,
                ))
            if error_count:
                warnings.append(ImportWarning(
                    code="excel_errors",
                    message="Células com erros do Excel foram importadas como valores ausentes.",
                    count=error_count, examples=error_cells,
                ))
            if not rows:
                return ImportedData(pd.DataFrame(), sheet_names, selected, warnings)

            offset = options.header_row or 0
            if offset >= len(rows):
                raise ImportReadError(
                    "invalid_options", "A linha de cabeçalho selecionada não existe na aba do Excel."
                )
            width = max(source_widths[offset:], default=0)
            rows = [row[:width] for row in rows]
            raw = pd.DataFrame(rows[offset:], dtype=object)
            dataframe, header_warnings = self._apply_header(raw, options.header_row is not None)
            warnings.extend(header_warnings)
            return ImportedData(dataframe, sheet_names, selected, warnings)
        except ImportReadError:
            raise
        except (BadZipFile, InvalidFileException, ParseError, KeyError, OSError, ValueError) as exc:
            raise ImportReadError(
                "invalid_excel", "Não foi possível abrir o Excel. Envie um arquivo .xlsx válido e sem senha."
            ) from exc
        finally:
            if cached_workbook is not None:
                cached_workbook.close()
            if workbook is not None:
                workbook.close()

    @staticmethod
    def _is_blank(value) -> bool:
        return value is None or (isinstance(value, str) and not value.strip())

    def _apply_header(self, raw: pd.DataFrame, has_header: bool) -> tuple[pd.DataFrame, list[ImportWarning]]:
        if not has_header:
            raw.columns = [f"column_{index + 1}" for index in range(len(raw.columns))]
            return raw.reset_index(drop=True), []
        if raw.empty:
            return raw, []

        headers = ["" if self._is_blank(value) else str(value).strip() for value in raw.iloc[0]]
        reserved = set(filter(None, headers))
        used = set()
        names, renamed, empty = [], [], []
        duplicate_count = empty_count = 0
        for position, header in enumerate(headers):
            name = header or f"column_{position + 1}"
            base, suffix = name, 1
            while name in used or (name != header and name in reserved):
                name = f"{base}.{suffix}"
                suffix += 1
            if header and name != header:
                duplicate_count += 1
                if len(renamed) < 5:
                    renamed.append(f"{header} → {name}")
            if not header:
                empty_count += 1
                if len(empty) < 5:
                    empty.append(name)
            names.append(name)
            used.add(name)

        dataframe = raw.iloc[1:].copy().reset_index(drop=True)
        dataframe.columns = names
        warnings = []
        if duplicate_count:
            warnings.append(ImportWarning(
                code="duplicate_headers",
                message="Cabeçalhos repetidos receberam nomes únicos. Use os nomes apresentados na prévia para configurar os tipos.",
                count=duplicate_count, examples=renamed,
            ))
        if empty_count:
            warnings.append(ImportWarning(
                code="empty_headers",
                message="Colunas sem cabeçalho receberam nomes gerados automaticamente.",
                count=empty_count, examples=empty,
            ))
        return dataframe, warnings


class CSVReader(SpreadsheetReader):
    """Nome mantido para compatibilidade com os consumidores da primeira versão."""
