from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    FiniteFloat,
    JsonValue,
    NonNegativeInt,
    model_validator,
)

ErrorCode = Literal[
    "invalid_file_type",
    "file_too_large",
    "empty_file",
    "invalid_encoding",
    "invalid_csv",
    "invalid_excel",
    "invalid_options",
    "invalid_request",
    "not_found",
    "method_not_allowed",
    "http_error",
]

ColumnType = Literal["text", "number", "date", "boolean"]


class ImportOptions(BaseModel):
    """Configuração compartilhada pela prévia e pela análise do arquivo completo."""

    model_config = ConfigDict(extra="forbid")

    separator: Literal[",", ";", "\t", "|"] = ","
    encoding: Literal["utf-8-sig", "utf-8", "latin-1", "cp1252"] = "utf-8-sig"
    decimal: Literal[".", ","] = "."
    thousands: Literal[".", ",", " "] | None = None
    header_row: Annotated[int, Field(ge=0, strict=True)] | None = Field(
        default=0,
        description="Índice da linha do cabeçalho, começando em zero; null para arquivo sem cabeçalho.",
    )
    sheet_name: str | Annotated[int, Field(ge=0, strict=True)] = Field(
        default=0,
        description="Nome ou índice da aba do Excel, começando em zero.",
    )
    column_types: dict[str, ColumnType] = Field(default_factory=dict)
    date_format: str | None = Field(
        default=None,
        min_length=1,
        max_length=100,
        description="Formato explícito para conversão de datas, por exemplo %d/%m/%Y.",
    )

    @model_validator(mode="after")
    def validate_separators(self):
        if self.thousands == self.decimal:
            raise ValueError("Os separadores decimal e de milhar precisam ser diferentes.")
        if self.sheet_name == "":
            raise ValueError("O nome da aba não pode ser vazio.")
        return self


class ImportWarning(BaseModel):
    code: str
    message: str
    column: str | None = None
    count: NonNegativeInt | None = None
    examples: list[str] = Field(default_factory=list)


class ImportInfo(BaseModel):
    format: Literal["csv", "xlsx"]
    options: ImportOptions
    sheet_names: list[str]
    selected_sheet: str | None
    warnings: list[ImportWarning]


class ColumnInfo(BaseModel):
    name: str
    type: ColumnType
    dtype: str
    null_count: NonNegativeInt


class PreviewResponse(BaseModel):
    filename: str
    import_info: ImportInfo
    total_registros: NonNegativeInt
    total_colunas: NonNegativeInt
    columns: list[ColumnInfo]
    rows: list[dict[str, JsonValue]]
    limit: int
    truncated: bool


class HealthResponse(BaseModel):
    status: Literal["ok"]


class NumericStatistics(BaseModel):
    """Estatísticas de uma coluna; valores indefinidos são representados por null."""

    count: FiniteFloat = Field(ge=0)
    mean: FiniteFloat | None
    std: FiniteFloat | None
    min: FiniteFloat | None
    q25: FiniteFloat | None = Field(alias="25%")
    q50: FiniteFloat | None = Field(alias="50%")
    q75: FiniteFloat | None = Field(alias="75%")
    max: FiniteFloat | None


class AnalysisResult(BaseModel):
    total_registros: NonNegativeInt
    total_colunas: NonNegativeInt
    nulos_por_coluna: dict[str, NonNegativeInt]
    duplicados: NonNegativeInt
    estatisticas: dict[str, NumericStatistics]


class AnalysisResponse(BaseModel):
    filename: str
    analysis: AnalysisResult
    import_info: ImportInfo | None = None


class ErrorResponse(BaseModel):
    detail: str = Field(description="Mensagem para orientar a correção da requisição.")
    code: ErrorCode = Field(description="Código estável para tratamento do erro pelo cliente.")
