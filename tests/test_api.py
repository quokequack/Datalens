import json
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from app.dependencies import get_analysis_service
from app.main import app
from app.service import AnalysisService


class TestAnalysisAPI:
    def setup_method(self):
        self.client = TestClient(app)

    def test_health(self):
        response = self.client.get("/health")

        assert response.status_code == 200
        assert response.json() == {"status": "ok"}

    @pytest.mark.parametrize(
        ("method", "path", "status_code", "code"),
        [
            ("GET", "/missing", 404, "not_found"),
            ("POST", "/health", 405, "method_not_allowed"),
        ],
    )
    def test_http_errors_use_the_error_contract(self, method, path, status_code, code):
        response = self.client.request(method, path)

        assert response.status_code == status_code
        assert set(response.json()) == {"code", "detail"}
        assert response.json()["code"] == code
        assert isinstance(response.json()["detail"], str)
        if status_code == 405:
            assert "GET" in response.headers["allow"].split(", ")

    def test_malformed_multipart_uses_the_error_contract(self):
        response = self.client.post(
            "/analyses",
            content=b"invalid multipart body",
            headers={"Content-Type": "multipart/form-data"},
        )

        assert response.status_code == 400
        assert set(response.json()) == {"code", "detail"}
        assert response.json()["code"] == "invalid_request"
        assert isinstance(response.json()["detail"], str)

    def test_upload_csv(self):
        content = b"name,age\nAna,20\nBruno,30"

        response = self.client.post(
            "/analyses",
            files={
                "file": (
                    "example.csv",
                    content,
                    "text/csv"
                )
            }
        )

        assert response.status_code == 200
        assert response.json()["filename"] == "example.csv"
        result = response.json()["analysis"]

        assert result["total_registros"] == 2
        assert result["total_colunas"] == 2
        assert result["nulos_por_coluna"] == {"name": 0, "age": 0}
        assert result["preenchidos_por_coluna"] == {"name": 2, "age": 2}
        assert result["distintos_por_coluna"] == {"name": 2, "age": 2}
        assert result["duplicados"] == 0
        assert response.json()["query_result"] is None
        assert result["estatisticas"]["age"] == {
            "count": 2.0,
            "mean": 25.0,
            "std": pytest.approx(7.0710678118654755),
            "min": 20.0,
            "25%": 22.5,
            "50%": 25.0,
            "75%": 27.5,
            "max": 30.0,
            "sum": 50.0,
            "median": 25.0,
        }

    def test_reject_invalid_extension(self):
        response = self.client.post(
            "/analyses",
            files={
                "file": (
                    "example.txt",
                    b"invalid",
                    "text/plain"
                )
            }
        )

        assert response.status_code == 400
        assert response.json()["code"] == "invalid_file_type"
        assert isinstance(response.json()["detail"], str)

    @pytest.mark.parametrize("content", [b"", b" \n\n", b"name,age\n"])
    def test_reject_empty_csv(self, content):
        response = self.client.post(
            "/analyses", files={"file": ("empty.csv", content, "text/csv")}
        )

        assert response.status_code == 422
        assert response.json()["code"] == "empty_file"
        assert response.json()["detail"]

    @pytest.mark.parametrize(
        ("content", "code"),
        [
            (b'name,age\n"Ana,20', "invalid_csv"),
            (b"name,age\nAndr\xe9,20", "invalid_encoding"),
        ],
    )
    def test_reject_unreadable_csv(self, content, code):
        response = self.client.post(
            "/analyses", files={"file": ("invalid.csv", content, "text/csv")}
        )

        assert response.status_code == 422
        assert set(response.json()) == {"code", "detail"}
        assert response.json()["code"] == code
        assert isinstance(response.json()["detail"], str)
        assert response.json()["detail"]

    @pytest.mark.parametrize(
        "request_kwargs",
        [{}, {"json": {"file": "example.csv"}}, {"data": {"file": "text"}}],
    )
    def test_reject_invalid_upload_request(self, request_kwargs):
        response = self.client.post("/analyses", **request_kwargs)

        assert response.status_code == 422
        assert set(response.json()) == {"code", "detail"}
        assert response.json()["code"] == "invalid_request"
        assert isinstance(response.json()["detail"], str)

    def test_accept_file_at_size_limit(self):
        content = b"name\n" + b"a" * (5 * 1024 * 1024 - len(b"name\n"))

        response = self.client.post(
            "/analyses", files={"file": ("limit.csv", content, "text/csv")}
        )

        assert response.status_code == 200
        assert response.json()["analysis"]["total_registros"] == 1

    def test_reject_file_exceeding_size_limit(self):
        content = b"a" * (5 * 1024 * 1024 + 1)

        response = self.client.post(
            "/analyses", files={"file": ("large.csv", content, "text/csv")}
        )

        assert response.status_code == 413
        assert response.json()["code"] == "file_too_large"
        assert response.json()["detail"]

    def test_single_numeric_record_has_null_standard_deviation(self):
        response = self.client.post(
            "/analyses", files={"file": ("single.CSV", b"age\n20", "text/csv")}
        )

        assert response.status_code == 200
        statistics = response.json()["analysis"]["estatisticas"]["age"]
        assert statistics["mean"] == 20.0
        assert statistics["std"] is None

    def test_non_finite_statistics_are_valid_json(self):
        response = self.client.post(
            "/analyses",
            files={"file": ("infinite.csv", b"value\n1\ninf\n-inf", "text/csv")},
        )

        assert response.status_code == 200
        result = response.json()
        json.dumps(result, allow_nan=False)
        statistics = result["analysis"]["estatisticas"]["value"]
        assert statistics["count"] == 3.0
        assert statistics["min"] is None
        assert statistics["max"] is None

    def test_non_numeric_csv_has_no_numeric_statistics(self):
        response = self.client.post(
            "/analyses",
            files={"file": ("names.csv", b"name\nAna\nBruno", "text/csv")},
        )

        assert response.status_code == 200
        assert response.json()["analysis"]["estatisticas"] == {}

    def test_analysis_service_can_be_overridden(self):
        from app.schemas import ImportOptions

        service = Mock(spec=AnalysisService)
        service.analyze_upload.return_value = {
            "analysis": {
                "total_registros": 7,
                "total_colunas": 1,
                "nulos_por_coluna": {"name": 0},
                "preenchidos_por_coluna": {"name": 7},
                "distintos_por_coluna": {"name": 7},
                "duplicados": 0,
                "estatisticas": {},
            },
            "import_info": {
                "format": "csv",
                "options": {},
                "sheet_names": [],
                "selected_sheet": None,
                "warnings": [],
            },
        }
        app.dependency_overrides[get_analysis_service] = lambda: service
        try:
            response = self.client.post(
                "/analyses",
                files={"file": ("override.csv", b"name\nAna", "text/csv")},
            )
        finally:
            app.dependency_overrides.pop(get_analysis_service, None)

        assert response.status_code == 200
        assert response.json()["analysis"]["total_registros"] == 7
        service.analyze_upload.assert_called_once_with(
            b"name\nAna", "override.csv", ImportOptions()
        )

    def test_openapi_describes_upload_success_and_error_contracts(self):
        response = self.client.get("/openapi.json")

        assert response.status_code == 200
        document = response.json()
        operation = document["paths"]["/analyses"]["post"]
        components = document["components"]["schemas"]

        request_body = operation["requestBody"]
        assert request_body["required"] is True
        upload_ref = request_body["content"]["multipart/form-data"]["schema"]["$ref"]
        upload = components[upload_ref.rsplit("/", 1)[-1]]
        assert "file" in upload["required"]

        responses = operation["responses"]
        success_ref = responses["200"]["content"]["application/json"]["schema"]["$ref"]
        success = components[success_ref.rsplit("/", 1)[-1]]
        assert set(success["required"]) == {"filename", "analysis"}
        analysis_ref = success["properties"]["analysis"]["$ref"]
        analysis = components[analysis_ref.rsplit("/", 1)[-1]]
        assert set(analysis["required"]) == {
            "total_registros", "total_colunas", "nulos_por_coluna",
            "preenchidos_por_coluna", "distintos_por_coluna", "duplicados", "estatisticas"
        }

        for status_code in ("400", "413", "422"):
            error_ref = responses[status_code]["content"]["application/json"]["schema"]["$ref"]
            error = components[error_ref.rsplit("/", 1)[-1]]
            assert set(error["required"]) == {"code", "detail"}
