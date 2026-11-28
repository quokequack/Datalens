from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException

from app.errors import http_exception_handler, request_validation_exception_handler
from app.routes import router

app = FastAPI(
    title="DataLens API",
    description="API para análise de qualidade de dados",
    version="0.1.0",
)

app.add_exception_handler(HTTPException, http_exception_handler)
app.add_exception_handler(RequestValidationError, request_validation_exception_handler)
app.include_router(router)
