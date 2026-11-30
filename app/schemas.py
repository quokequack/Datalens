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
    "invalid_query",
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


FilterScalar = str | bool | int | FiniteFloat | None
MetricOperation = Literal[
    "row_count", "count", "distinct_count", "sum", "mean", "median", "min", "max"
]


class FilterCondition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    column: str = Field(min_length=1)
    operator: Literal[
        "eq", "ne", "gt", "gte", "lt", "lte", "in", "not_in",
        "contains", "is_null", "not_null",
    ]
    value: FilterScalar | list[FilterScalar] = None

    @model_validator(mode="after")
    def validate_value(self):
        if self.operator in ("is_null", "not_null"):
            if self.value is not None:
                raise ValueError("Filtros de ausência não recebem value.")
        elif self.operator in ("in", "not_in"):
            if not isinstance(self.value, list) or not self.value:
                raise ValueError("Filtros in e not_in precisam de uma lista não vazia.")
        elif self.value is None or isinstance(self.value, list):
            raise ValueError("Este filtro precisa de um valor escalar não nulo.")
        elif self.operator == "contains" and not isinstance(self.value, str):
            raise ValueError("O filtro contains precisa de um texto.")
        return self


class GroupBy(BaseModel):
    model_config = ConfigDict(extra="forbid")

    column: str = Field(min_length=1)
    period: Literal["day", "month", "year"] | None = None


class MetricSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    operation: MetricOperation
    column: str | None = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def validate_column(self):
        if self.operation == "row_count" and self.column is not None:
            raise ValueError("row_count conta registros e não recebe uma coluna.")
        if self.operation != "row_count" and self.column is None:
            raise ValueError("A métrica precisa de uma coluna.")
        return self


class QueryOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    columns: list[Annotated[str, Field(min_length=1)]] | None = Field(
        default=None,
        min_length=1,
        description="Colunas da consulta; filtros, grupos e métricas devem usar essas colunas.",
    )
    filters: list[FilterCondition] = Field(default_factory=list)
    group_by: list[GroupBy] = Field(default_factory=list)
    metrics: list[MetricSpec] = Field(
        default_factory=lambda: [MetricSpec(operation="row_count")], min_length=1
    )
    include_null_groups: bool = True

    @model_validator(mode="after")
    def validate_duplicates(self):
        if self.columns is not None and len(set(self.columns)) != len(self.columns):
            raise ValueError("columns não pode repetir nomes.")
        groups = [item.column for item in self.group_by]
        if len(set(groups)) != len(groups):
            raise ValueError("Uma coluna só pode aparecer uma vez em group_by.")
        metrics = [(item.operation, item.column) for item in self.metrics]
        if len(set(metrics)) != len(metrics):
            raise ValueError("metrics não pode repetir uma operação para a mesma coluna.")
        return self


class MetricResult(BaseModel):
    operation: MetricOperation
    column: str | None
    value: int | FiniteFloat | None


class GroupResult(BaseModel):
    keys: dict[str, FilterScalar]
    row_count: NonNegativeInt
    percentage: FiniteFloat = Field(ge=0, le=100)
    metrics: list[MetricResult]


class QueryResult(BaseModel):
    query: QueryOptions
    source_rows: NonNegativeInt
    filtered_rows: NonNegativeInt
    excluded_group_rows: NonNegativeInt
    percentage_base: NonNegativeInt
    metrics: list[MetricResult]
    groups: list[GroupResult]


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
    sum: FiniteFloat | None
    median: FiniteFloat | None


class AnalysisResult(BaseModel):
    total_registros: NonNegativeInt
    total_colunas: NonNegativeInt
    nulos_por_coluna: dict[str, NonNegativeInt]
    preenchidos_por_coluna: dict[str, NonNegativeInt]
    distintos_por_coluna: dict[str, NonNegativeInt]
    duplicados: NonNegativeInt
    estatisticas: dict[str, NumericStatistics]


class AnalysisResponse(BaseModel):
    filename: str
    analysis: AnalysisResult
    import_info: ImportInfo | None = None
    query_result: QueryResult | None = None


class ErrorResponse(BaseModel):
    detail: str = Field(description="Mensagem para orientar a correção da requisição.")
    code: ErrorCode = Field(description="Código estável para tratamento do erro pelo cliente.")
