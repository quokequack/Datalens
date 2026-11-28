from fastapi import HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.schemas import ErrorCode, ErrorResponse


class APIError(HTTPException):
    def __init__(self, status_code: int, code: ErrorCode, detail: str):
        super().__init__(status_code=status_code, detail=detail)
        self.code = code


async def http_exception_handler(request: Request, exc: StarletteHTTPException):
    code: ErrorCode = "http_error"
    if isinstance(exc, APIError):
        code = exc.code
    elif exc.status_code == 400:
        code = "invalid_request"
    elif exc.status_code == 404:
        code = "not_found"
    elif exc.status_code == 405:
        code = "method_not_allowed"

    error = ErrorResponse(detail=str(exc.detail), code=code)
    return JSONResponse(
        status_code=exc.status_code,
        content=error.model_dump(),
        headers=exc.headers,
    )


async def request_validation_exception_handler(request: Request, exc: RequestValidationError):
    option_errors = [
        error for error in exc.errors()
        if error["loc"][:2] == ("body", "options")
    ]
    if option_errors:
        problems = []
        for error in option_errors[:3]:
            field = ".".join(str(part) for part in error["loc"][2:]) or "options"
            problems.append(f"{field}: {error['msg']}")
        error = ErrorResponse(
            detail="Configuração de importação inválida. " + "; ".join(problems),
            code="invalid_options",
        )
        return JSONResponse(status_code=422, content=error.model_dump())

    error = ErrorResponse(
        detail="A requisição é inválida. Verifique os campos enviados; o arquivo deve estar no campo 'file'.",
        code="invalid_request",
    )
    return JSONResponse(status_code=422, content=error.model_dump())
