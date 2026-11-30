from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from pandas.errors import EmptyDataError, ParserError
from pydantic import Json

from app.dependencies import get_analysis_service
from app.errors import APIError
from app.reader import ImportReadError
from app.query import QueryError
from app.schemas import (
    AnalysisResponse,
    ErrorResponse,
    HealthResponse,
    ImportOptions,
    PreviewResponse,
    QueryOptions,
)
from app.service import AnalysisService

MAX_FILE_SIZE = 5 * 1024 * 1024

router = APIRouter()

ImportFile = Annotated[
    UploadFile,
    File(description="Arquivo .csv ou .xlsx com até 5 MiB."),
]
OptionsForm = Annotated[
    Json[ImportOptions] | None,
    Form(description="Configuração de importação como objeto JSON. Omitir para usar os padrões."),
]
QueryForm = Annotated[
    Json[QueryOptions] | None,
    Form(description="Consulta quantitativa como objeto JSON: colunas, filtros, grupos e métricas."),
]
AnalysisDependency = Annotated[AnalysisService, Depends(get_analysis_service)]

IMPORT_ERROR_RESPONSES = {
    400: {
        "model": ErrorResponse,
        "description": "Extensão inválida (invalid_file_type) ou requisição malformada (invalid_request).",
    },
    413: {
        "model": ErrorResponse,
        "description": "Arquivo acima de 5 MiB (file_too_large).",
    },
    422: {
        "model": ErrorResponse,
        "description": (
            "Arquivo vazio (empty_file), codificação inválida (invalid_encoding), "
            "CSV malformado (invalid_csv), Excel inválido (invalid_excel), "
            "opções de importação inválidas (invalid_options) ou campos da "
            "requisição inválidos (invalid_request)."
        ),
    },
}
ANALYSIS_ERROR_RESPONSES = {
    **IMPORT_ERROR_RESPONSES,
    422: {
        "model": ErrorResponse,
        "description": (
            IMPORT_ERROR_RESPONSES[422]["description"]
            + " Consulta inválida ou operação incompatível com os dados (invalid_query)."
        ),
    },
}


@router.get("/health", response_model=HealthResponse, tags=["system"])
def health():
    return {"status": "ok"}


@router.post(
    "/analyses",
    response_model=AnalysisResponse,
    summary="Analisar um arquivo CSV ou Excel",
    tags=["analyses"],
    responses=ANALYSIS_ERROR_RESPONSES,
)
def create_analysis(
    file: ImportFile,
    service: AnalysisDependency,
    options: OptionsForm = None,
    query: QueryForm = None,
):
    return _process_upload(file, options, service, query=query)


@router.post(
    "/imports/preview",
    response_model=PreviewResponse,
    summary="Conferir a leitura de um CSV ou Excel antes de analisar",
    description=(
        "Importa o arquivo completo para reconhecer tipos e avisos, mas retorna "
        "somente as primeiras linhas. Reenvie o arquivo e as mesmas opções "
        "para /analyses depois de conferir a prévia."
    ),
    tags=["imports"],
    responses=IMPORT_ERROR_RESPONSES,
)
def preview_import(
    file: ImportFile,
    service: AnalysisDependency,
    options: OptionsForm = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
):
    return _process_upload(file, options, service, preview_limit=limit)


def _process_upload(
    file: UploadFile,
    options: ImportOptions | None,
    service: AnalysisService,
    *,
    preview_limit: int | None = None,
    query: QueryOptions | None = None,
) -> dict:
    if not file.filename or not file.filename.lower().endswith((".csv", ".xlsx")):
        raise APIError(400, "invalid_file_type", "O arquivo precisa ser CSV ou Excel (.xlsx).")

    content = file.file.read(MAX_FILE_SIZE + 1)
    if len(content) > MAX_FILE_SIZE:
        raise APIError(413, "file_too_large", "O arquivo excede 5 MB.")
    if not content:
        raise APIError(422, "empty_file", "O arquivo está vazio.")

    options = options or ImportOptions()
    try:
        if preview_limit is None:
            if query is None:
                result = service.analyze_upload(content, file.filename, options)
            else:
                result = service.analyze_upload(content, file.filename, options, query)
        else:
            result = service.preview_bytes(content, file.filename, options, preview_limit)
    except QueryError as exc:
        raise APIError(422, "invalid_query", str(exc)) from exc
    except ImportReadError as exc:
        raise APIError(422, exc.code, str(exc)) from exc
    except EmptyDataError as exc:
        raise APIError(422, "empty_file", "O arquivo está vazio ou não contém registros.") from exc
    except UnicodeError as exc:
        raise APIError(
            422,
            "invalid_encoding",
            "Não foi possível ler o CSV com a codificação selecionada.",
        ) from exc
    except ParserError as exc:
        raise APIError(422, "invalid_csv", "Não foi possível analisar o CSV. Verifique sua estrutura.") from exc

    return {"filename": file.filename, **result}
