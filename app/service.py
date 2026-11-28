import json
from pathlib import Path

import pandas as pd
from pandas.errors import EmptyDataError

from app.analyzer import DataAnalyzer
from app.reader import ImportedData, SpreadsheetReader
from app.schemas import ImportInfo, ImportOptions, ImportWarning


class AnalysisService:
    def __init__(self, reader: SpreadsheetReader, analyzer: DataAnalyzer):
        self.reader = reader
        self.analyzer = analyzer

    def analyze_file(self, file_path: str | Path, options: ImportOptions | None = None) -> dict:
        if options is None:
            dataframe = self.reader.read(file_path)
        else:
            dataframe = self.reader.read(file_path, options=options)
        return self._analyze(dataframe)

    def analyze_bytes(
        self,
        content: bytes,
        *,
        filename: str = "upload.csv",
        options: ImportOptions | None = None,
    ) -> dict:
        if filename == "upload.csv" and options is None:
            dataframe = self.reader.read_bytes(content)
        else:
            dataframe = self.reader.read_bytes(content, filename=filename, options=options)
        return self._analyze(dataframe)

    def analyze_upload(
        self, content: bytes, filename: str, options: ImportOptions | None = None
    ) -> dict:
        options = options or ImportOptions()
        imported = self.reader.import_bytes(content, filename, options)
        return {
            "analysis": self._analyze(imported.dataframe),
            "import_info": self._import_info(imported, filename, options),
        }

    def preview_bytes(
        self,
        content: bytes,
        filename: str,
        options: ImportOptions | None = None,
        limit: int = 20,
    ) -> dict:
        options = options or ImportOptions()
        imported = self.reader.import_bytes(content, filename, options)
        dataframe = imported.dataframe
        columns = [
            {
                "name": str(name),
                "type": self._column_type(dataframe[name]),
                "dtype": str(dataframe[name].dtype),
                "null_count": int(dataframe[name].isna().sum()),
            }
            for name in dataframe.columns
        ]
        rows = json.loads(
            dataframe.head(limit).to_json(
                orient="records", date_format="iso", double_precision=15
            )
        )
        return {
            "import_info": self._import_info(imported, filename, options),
            "total_registros": len(dataframe),
            "total_colunas": len(dataframe.columns),
            "columns": columns,
            "rows": rows,
            "limit": limit,
            "truncated": len(dataframe) > limit,
        }

    @staticmethod
    def _column_type(series: pd.Series) -> str:
        if pd.api.types.is_bool_dtype(series.dtype):
            return "boolean"
        if pd.api.types.is_datetime64_any_dtype(series.dtype):
            return "date"
        if pd.api.types.is_numeric_dtype(series.dtype):
            return "number"
        return "text"

    @staticmethod
    def _import_info(imported: ImportedData, filename: str, options: ImportOptions) -> dict:
        warnings = list(imported.warnings)
        if imported.dataframe.empty:
            warnings.append(
                ImportWarning(
                    code="empty_data",
                    message="A configuração selecionada não contém registros para analisar.",
                )
            )
        return ImportInfo(
            format="xlsx" if filename.lower().endswith(".xlsx") else "csv",
            options=options,
            sheet_names=imported.sheet_names,
            selected_sheet=imported.selected_sheet,
            warnings=warnings,
        ).model_dump()

    def _analyze(self, dataframe: pd.DataFrame) -> dict:
        if dataframe.empty:
            raise EmptyDataError("O arquivo precisa conter pelo menos um registro.")

        return self.analyzer.analyze(dataframe)
