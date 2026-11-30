import re

import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client


def test_home_serves_portuguese_spreadsheet_interface(client):
    response = client.get("/")

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert '<html lang="pt-BR">' in response.text
    assert "DataLens" in response.text
    assert "Selecionar planilha" in response.text
    assert "Usar esta leitura" in response.text
    assert "Calcular resultados" in response.text
    assert "Baixar CSV" in response.text
    assert "Baixar JSON" in response.text
    assert '<script type="module" src="/static/app.mjs">' in response.text


def test_home_referenced_assets_are_served_with_correct_content_types(client):
    html = client.get("/").text
    assets = set(re.findall(r'(?:src|href)="(/static/[^\"]+)"', html))

    assert {"/static/app.mjs", "/static/styles.css"}.issubset(assets)
    for asset in assets:
        response = client.get(asset)
        assert response.status_code == 200, asset
        assert response.content, asset
        content_type = response.headers["content-type"].split(";", 1)[0]
        if asset.endswith(".mjs"):
            assert content_type in {"text/javascript", "application/javascript"}
        elif asset.endswith(".css"):
            assert content_type == "text/css"
        elif asset.endswith(".svg"):
            assert content_type == "image/svg+xml"


@pytest.mark.parametrize("asset", ["data.mjs", "chart.mjs"])
def test_frontend_helper_modules_are_served(client, asset):
    response = client.get(f"/static/{asset}")

    assert response.status_code == 200
    assert response.content
    assert response.headers["content-type"].split(";", 1)[0] in {
        "text/javascript", "application/javascript"
    }


def test_frontend_preserves_health_and_api_documentation(client):
    assert client.get("/health").json() == {"status": "ok"}
    docs = client.get("/docs")
    assert docs.status_code == 200
    assert docs.headers["content-type"].startswith("text/html")
    schema = client.get("/openapi.json")
    assert schema.status_code == 200
    assert {"/health", "/analyses", "/imports/preview"}.issubset(schema.json()["paths"])
    assert "/" not in schema.json()["paths"]


def test_missing_static_asset_keeps_json_error_contract(client):
    response = client.get("/static/missing-file.mjs")

    assert response.status_code == 404
    assert response.json()["code"] == "not_found"
    assert isinstance(response.json()["detail"], str)


@pytest.mark.parametrize(
    ("asset", "content_types", "marker"),
    [
        ("chart.umd.js", {"text/javascript", "application/javascript"}, b"4.6.2"),
        ("epilogue-latin-wght-normal.woff2", {"font/woff2", "application/font-woff2"}, b"wOF2"),
        ("chart-LICENSE.md", {"text/markdown", "text/plain"}, b"MIT"),
        ("epilogue-LICENSE.txt", {"text/plain"}, b"SIL OPEN FONT LICENSE"),
    ],
)
def test_dashboard_vendor_assets_and_licenses_are_served_locally(client, asset, content_types, marker):
    response = client.get(f"/static/vendor/{asset}")

    assert response.status_code == 200
    assert response.headers["content-type"].split(";", 1)[0] in content_types
    assert marker in response.content
    assert response.headers["etag"]
    cached = client.get(f"/static/vendor/{asset}", headers={"If-None-Match": response.headers["etag"]})
    assert cached.status_code == 304
    assert cached.content == b""
