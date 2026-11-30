import json
from datetime import datetime
from io import BytesIO
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from openpyxl import Workbook

from app.main import app


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client


def workbook_bytes(sheets):
    workbook = Workbook()
    workbook.remove(workbook.active)
    for name, rows in sheets:
        sheet = workbook.create_sheet(name)
        for row in rows:
            sheet.append(row)
    content = BytesIO()
    workbook.save(content)
    workbook.close()
    return content.getvalue()


def upload(client, endpoint, content, filename="data.csv", options=None, limit=None):
    data = {}
    if options is not None:
        data["options"] = options if isinstance(options, str) else json.dumps(options)
    params = {} if limit is None else {"limit": limit}
    return client.post(
        endpoint,
        files={"file": (filename, content)},
        data=data,
        params=params,
    )


def assert_error(response, status_code, code):
    assert response.status_code == status_code, response.text
    body = response.json()
    assert set(body) == {"code", "detail"}
    assert body["code"] == code
    assert isinstance(body["detail"], str)
    assert body["detail"]


def test_preview_csv_default_contract(client):
    response = upload(client, "/imports/preview", b"name,amount\nAna,10\nBruno,20")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["filename"] == "data.csv"
    assert body["total_registros"] == 2
    assert body["total_colunas"] == 2
    assert body["limit"] == 20
    assert body["truncated"] is False
    assert body["rows"] == [{"name": "Ana", "amount": 10}, {"name": "Bruno", "amount": 20}]
    columns = {column["name"]: column for column in body["columns"]}
    assert columns["name"]["type"] == "text"
    assert columns["amount"]["type"] == "number"
    assert columns["amount"]["null_count"] == 0
    assert columns["amount"]["dtype"]
    info = body["import_info"]
    assert info["format"] == "csv"
    assert info["sheet_names"] == []
    assert info["selected_sheet"] is None
    assert info["options"]["separator"] == ","
    assert info["options"]["encoding"] == "utf-8-sig"
    assert info["warnings"] == []


def test_brazilian_numbers_have_same_interpretation_in_preview_and_analysis(client):
    content = b"name;amount\nAna;1.234,56\nBruno;2.000,44"
    options = {"separator": ";", "decimal": ",", "thousands": "."}

    preview = upload(client, "/imports/preview", content, options=options)
    analysis = upload(client, "/analyses", content, options=options)

    assert preview.status_code == 200, preview.text
    assert analysis.status_code == 200, analysis.text
    assert preview.json()["rows"] == [
        {"name": "Ana", "amount": 1234.56},
        {"name": "Bruno", "amount": 2000.44},
    ]
    assert analysis.json()["analysis"]["estatisticas"]["amount"]["mean"] == pytest.approx(1617.5)
    assert preview.json()["import_info"] == analysis.json()["import_info"]
    for key, value in options.items():
        assert preview.json()["import_info"]["options"][key] == value


@pytest.mark.parametrize("separator", [",", ";", "\t", "|"])
def test_supported_csv_separators(client, separator):
    content = f"name{separator}amount\nAna{separator}10".encode()

    response = upload(client, "/imports/preview", content, options={"separator": separator})

    assert response.status_code == 200, response.text
    assert response.json()["rows"] == [{"name": "Ana", "amount": 10}]


@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "latin-1", "cp1252"])
def test_csv_encodings_preserve_accents(client, encoding):
    content = "nome;valor\nAndré;10".encode(encoding)

    response = upload(
        client, "/imports/preview", content,
        options={"separator": ";", "encoding": encoding},
    )

    assert response.status_code == 200, response.text
    assert response.json()["rows"] == [{"nome": "André", "valor": 10}]


def test_csv_header_after_preamble_of_different_width(client):
    content = b"Report\nGenerated,2026,November\nname,amount\nAna,10\nBruno,20"
    options = {"header_row": 2}

    response = upload(client, "/imports/preview", content, options=options)

    assert response.status_code == 200, response.text
    assert response.json()["total_registros"] == 2
    assert response.json()["rows"][0] == {"name": "Ana", "amount": 10}


def test_csv_without_header_keeps_first_record(client):
    response = upload(
        client, "/imports/preview", b"Ana;10\nBruno;20",
        options={"separator": ";", "header_row": None},
    )

    assert response.status_code == 200, response.text
    assert response.json()["total_registros"] == 2
    assert response.json()["rows"] == [
        {"column_1": "Ana", "column_2": 10},
        {"column_1": "Bruno", "column_2": 20},
    ]


def test_text_override_preserves_leading_zeros_and_literal_na(client):
    response = upload(
        client, "/imports/preview", b"code,name\n00123,NA\n00456,Ana",
        options={"column_types": {"code": "text", "name": "text"}},
    )

    assert response.status_code == 200, response.text
    assert response.json()["rows"] == [
        {"code": "00123", "name": "NA"},
        {"code": "00456", "name": "Ana"},
    ]
    assert all(column["type"] == "text" for column in response.json()["columns"])


def test_default_inference_preserves_leading_zeros(client):
    response = upload(client, "/imports/preview", b"code\n00123\n00456")

    assert response.status_code == 200, response.text
    assert response.json()["rows"] == [{"code": "00123"}, {"code": "00456"}]
    assert response.json()["columns"][0]["type"] == "text"


def test_ambiguous_dates_remain_text_without_explicit_format(client):
    response = upload(client, "/imports/preview", b"date\n10/11/2026\n11/12/2026")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["rows"] == [{"date": "10/11/2026"}, {"date": "11/12/2026"}]
    assert body["columns"][0]["type"] == "text"
    assert any(warning["column"] == "date" and warning["message"] for warning in body["import_info"]["warnings"])


def test_mixed_types_are_preserved_and_reported(client):
    response = upload(client, "/imports/preview", b"value\n10\nunknown\n20")

    assert response.status_code == 200, response.text
    assert response.json()["rows"] == [{"value": "10"}, {"value": "unknown"}, {"value": "20"}]
    assert response.json()["columns"][0]["type"] == "text"
    warnings = response.json()["import_info"]["warnings"]
    assert any(warning["column"] == "value" and warning["message"] for warning in warnings)


def test_invalid_numeric_conversions_are_null_and_reported_for_complete_file(client):
    content = b"value\n10\nunknown\n20"
    options = {"column_types": {"value": "number"}}

    preview = upload(client, "/imports/preview", content, options=options, limit=1)
    analysis = upload(client, "/analyses", content, options=options)

    assert preview.status_code == 200, preview.text
    assert analysis.status_code == 200, analysis.text
    preview_body = preview.json()
    assert preview_body["total_registros"] == 3
    assert preview_body["rows"] == [{"value": 10}]
    assert preview_body["columns"][0]["null_count"] == 1
    assert preview_body["truncated"] is True
    warnings = preview_body["import_info"]["warnings"]
    warning = next(warning for warning in warnings if warning["code"] == "type_conversion")
    assert warning["column"] == "value"
    assert warning["count"] == 1
    assert "unknown" in warning["examples"]
    assert preview_body["import_info"] == analysis.json()["import_info"]
    result = analysis.json()["analysis"]
    assert result["nulos_por_coluna"]["value"] == 1
    assert result["estatisticas"]["value"]["mean"] == 15


def test_duplicate_headers_are_renamed_without_losing_columns(client):
    response = upload(client, "/imports/preview", b"amount,amount,amount.1\n10,20,30")

    assert response.status_code == 200, response.text
    body = response.json()
    names = [column["name"] for column in body["columns"]]
    assert len(names) == len(set(names)) == 3
    assert sorted(body["rows"][0].values()) == [10, 20, 30]
    assert any(warning["code"] == "duplicate_headers" for warning in body["import_info"]["warnings"])


def test_all_invalid_numeric_values_remain_null_with_undefined_statistics(client):
    content = b"amount\nunknown\ninvalid"
    options = {"column_types": {"amount": "number"}}

    preview = upload(client, "/imports/preview", content, options=options)
    analysis = upload(client, "/analyses", content, options=options)

    assert preview.status_code == 200, preview.text
    assert analysis.status_code == 200, analysis.text
    body = preview.json()
    assert body["rows"] == [{"amount": None}, {"amount": None}]
    assert body["columns"][0]["null_count"] == 2
    warning = next(warning for warning in body["import_info"]["warnings"] if warning["code"] == "type_conversion")
    assert warning["column"] == "amount"
    assert warning["count"] == 2
    assert set(warning["examples"]) == {"unknown", "invalid"}
    result = analysis.json()["analysis"]
    assert result["total_registros"] == 2
    assert result["nulos_por_coluna"]["amount"] == 2
    statistics = result["estatisticas"]["amount"]
    assert statistics.pop("count") == 0
    assert set(statistics) == {"mean", "std", "min", "25%", "50%", "75%", "max", "sum", "median"}
    assert all(value is None for value in statistics.values())
    assert body["import_info"] == analysis.json()["import_info"]


def test_empty_headers_receive_names_and_warning(client):
    response = upload(client, "/imports/preview", b"name,\nAna,10")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total_colunas"] == 2
    assert all(column["name"] for column in body["columns"])
    assert len(body["rows"][0]) == 2
    assert any(warning["code"] == "empty_headers" for warning in body["import_info"]["warnings"])


@pytest.mark.parametrize("sheet_name", [1, "Sales"])
def test_xlsx_sheet_and_header_selection(client, sheet_name):
    content = workbook_bytes([
        ("Summary", [["ignored"], [999]]),
        ("Sales", [["Report"], [], ["name", "amount"], ["Ana", 10], ["Bruno", 20]]),
    ])
    options = {"sheet_name": sheet_name, "header_row": 2}

    preview = upload(client, "/imports/preview", content, "data.xlsx", options)
    analysis = upload(client, "/analyses", content, "data.xlsx", options)

    assert preview.status_code == 200, preview.text
    assert analysis.status_code == 200, analysis.text
    body = preview.json()
    assert body["import_info"]["format"] == "xlsx"
    assert body["import_info"]["sheet_names"] == ["Summary", "Sales"]
    assert body["import_info"]["selected_sheet"] == "Sales"
    assert body["rows"] == [{"name": "Ana", "amount": 10}, {"name": "Bruno", "amount": 20}]
    assert body["import_info"] == analysis.json()["import_info"]
    assert analysis.json()["analysis"]["estatisticas"]["amount"]["mean"] == 15


def test_native_excel_numbers_are_not_reinterpreted_using_csv_locale(client):
    content = workbook_bytes([("Data", [["amount"], [1.234], [2.345]])])
    options = {"decimal": ",", "thousands": ".", "column_types": {"amount": "number"}}

    response = upload(client, "/imports/preview", content, "data.xlsx", options)

    assert response.status_code == 200, response.text
    assert response.json()["rows"][0]["amount"] == pytest.approx(1.234)
    assert response.json()["rows"][1]["amount"] == pytest.approx(2.345)


def test_excel_formula_without_cached_value_preserves_row_and_column(client):
    content = workbook_bytes([("Data", [["amount"], ["=1+2"]])])

    preview = upload(client, "/imports/preview", content, "formula.xlsx")
    analysis = upload(client, "/analyses", content, "formula.xlsx")

    assert preview.status_code == 200, preview.text
    assert analysis.status_code == 200, analysis.text
    body = preview.json()
    assert body["total_registros"] == 1
    assert body["total_colunas"] == 1
    assert body["rows"] == [{"amount": None}]
    assert body["columns"][0]["null_count"] == 1
    warnings = {warning["code"]: warning for warning in body["import_info"]["warnings"]}
    assert warnings["formula_values"]["count"] == 1
    assert warnings["uncached_formulas"]["count"] == 1
    result = analysis.json()["analysis"]
    assert result["total_registros"] == 1
    assert result["total_colunas"] == 1
    assert result["nulos_por_coluna"] == {"amount": 1}
    assert body["import_info"] == analysis.json()["import_info"]


def test_excel_error_cell_preserves_record_and_reports_warning(client):
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(["amount"])
    sheet.cell(row=2, column=1, value="#DIV/0!").data_type = "e"
    buffer = BytesIO()
    workbook.save(buffer)
    workbook.close()

    preview = upload(client, "/imports/preview", buffer.getvalue(), "error.xlsx")
    analysis = upload(client, "/analyses", buffer.getvalue(), "error.xlsx")

    assert preview.status_code == 200, preview.text
    assert analysis.status_code == 200, analysis.text
    body = preview.json()
    assert body["total_registros"] == 1
    assert body["total_colunas"] == 1
    assert body["rows"] == [{"amount": None}]
    warning = next(warning for warning in body["import_info"]["warnings"] if warning["code"] == "excel_errors")
    assert warning["count"] == 1
    assert analysis.json()["analysis"]["nulos_por_coluna"] == {"amount": 1}
    assert body["import_info"] == analysis.json()["import_info"]


def test_wide_excel_preamble_does_not_add_empty_columns_to_table(client):
    content = workbook_bytes([
        ("Data", [
            ["Report", "Year", "Month", "Owner", "Notes"],
            [],
            ["name", "amount"],
            ["Ana", 10],
            ["Bruno", 20],
        ]),
    ])

    response = upload(client, "/imports/preview", content, "report.xlsx", {"header_row": 2})

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total_colunas"] == 2
    assert body["total_registros"] == 2
    assert [column["name"] for column in body["columns"]] == ["name", "amount"]
    assert body["rows"] == [{"name": "Ana", "amount": 10}, {"name": "Bruno", "amount": 20}]


def test_explicit_date_format_and_boolean_conversion(client):
    content = b"date,active\n27/11/2026,true\n28/11/2026,false"
    options = {"column_types": {"date": "date", "active": "boolean"}, "date_format": "%d/%m/%Y"}

    response = upload(client, "/imports/preview", content, options=options)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["rows"][0]["date"].startswith("2026-11-27")
    assert body["rows"][1]["date"].startswith("2026-11-28")
    assert body["rows"][0]["active"] is True
    assert body["rows"][1]["active"] is False
    assert {column["name"]: column["type"] for column in body["columns"]} == {
        "date": "date", "active": "boolean",
    }
    json.dumps(body, allow_nan=False)


def test_excel_native_dates_are_json_serializable(client):
    content = workbook_bytes([("Data", [["date"], [datetime(2026, 11, 27, 12, 30)]])])

    response = upload(client, "/imports/preview", content, "dates.xlsx")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["rows"][0]["date"].startswith("2026-11-27")
    json.dumps(body, allow_nan=False)


def test_preview_non_finite_values_are_null_and_valid_json(client):
    response = upload(client, "/imports/preview", b"value\n1\ninf\n-inf")

    assert response.status_code == 200, response.text
    assert response.json()["rows"] == [{"value": 1}, {"value": None}, {"value": None}]
    json.dumps(response.json(), allow_nan=False)


@pytest.mark.parametrize("limit", [1, 20, 100])
def test_preview_limit_only_limits_rows_in_response(client, limit):
    content = ("amount\n" + "\n".join(str(value) for value in range(105))).encode()

    response = upload(client, "/imports/preview", content, limit=limit)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["total_registros"] == 105
    assert body["limit"] == limit
    assert len(body["rows"]) == limit
    assert body["truncated"] is True


@pytest.mark.parametrize("limit", [0, 101, "invalid", "1.5"])
def test_invalid_preview_limit(client, limit):
    response = upload(client, "/imports/preview", b"name\nAna", limit=limit)

    assert_error(response, 422, "invalid_request")


@pytest.mark.parametrize("endpoint", ["/imports/preview", "/analyses"])
@pytest.mark.parametrize(
    "options",
    [
        "not-json", "[]", "null", {"unknown": True}, {"separator": ":"},
        {"encoding": "ascii"}, {"decimal": ",", "thousands": ","},
        {"header_row": -1}, {"header_row": True}, {"sheet_name": -1},
        {"sheet_name": ""}, {"column_types": {"name": "integer"}},
    ],
)
def test_invalid_import_options(client, endpoint, options):
    response = upload(client, endpoint, b"name\nAna", options=options)

    assert_error(response, 422, "invalid_options")


@pytest.mark.parametrize("endpoint", ["/imports/preview", "/analyses"])
def test_unknown_column_override_is_rejected(client, endpoint):
    response = upload(
        client, endpoint, b"name\nAna", options={"column_types": {"missing": "number"}},
    )

    assert_error(response, 422, "invalid_options")


@pytest.mark.parametrize("endpoint", ["/imports/preview", "/analyses"])
@pytest.mark.parametrize("sheet_name", ["Missing", 3])
def test_unknown_excel_sheet_is_rejected(client, endpoint, sheet_name):
    content = workbook_bytes([("Data", [["name"], ["Ana"]])])

    response = upload(client, endpoint, content, "data.xlsx", {"sheet_name": sheet_name})

    assert_error(response, 422, "invalid_options")


@pytest.mark.parametrize("endpoint", ["/imports/preview", "/analyses"])
def test_corrupt_excel_is_rejected(client, endpoint):
    response = upload(client, endpoint, b"not an Excel workbook", "invalid.xlsx")

    assert_error(response, 422, "invalid_excel")


@pytest.mark.parametrize("endpoint", ["/imports/preview", "/analyses"])
def test_zip_without_workbook_is_rejected_as_invalid_excel(client, endpoint):
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        archive.writestr("data.csv", "name\nAna")

    response = upload(client, endpoint, buffer.getvalue(), "invalid.xlsx")

    assert_error(response, 422, "invalid_excel")


@pytest.mark.parametrize("endpoint", ["/imports/preview", "/analyses"])
@pytest.mark.parametrize(
    ("filename", "content", "status_code", "code"),
    [
        ("data.txt", b"name\nAna", 400, "invalid_file_type"),
        ("data.csv", b"name\n\xff", 422, "invalid_encoding"),
        ("data.csv", b'name\n"unfinished', 422, "invalid_csv"),
    ],
)
def test_upload_validation_is_consistent(client, endpoint, filename, content, status_code, code):
    response = upload(client, endpoint, content, filename)

    assert_error(response, status_code, code)


def test_preview_upload_size_limit(client):
    response = upload(client, "/imports/preview", b"a" * (5 * 1024 * 1024 + 1))

    assert_error(response, 413, "file_too_large")


def test_preview_requires_file(client):
    response = client.post("/imports/preview")

    assert_error(response, 422, "invalid_request")


@pytest.mark.parametrize("file_type", ["csv", "xlsx"])
def test_empty_data_preview_warns_and_analysis_rejects(client, file_type):
    content = b"name,amount\n" if file_type == "csv" else workbook_bytes([("Data", [])])
    filename = f"empty.{file_type}"

    preview = upload(client, "/imports/preview", content, filename)
    analysis = upload(client, "/analyses", content, filename)

    assert preview.status_code == 200, preview.text
    assert preview.json()["total_registros"] == 0
    assert preview.json()["rows"] == []
    assert preview.json()["truncated"] is False
    assert any(warning["code"] == "empty_data" for warning in preview.json()["import_info"]["warnings"])
    assert_error(analysis, 422, "empty_file")


def test_openapi_describes_json_options_for_both_uploads(client):
    response = client.get("/openapi.json")

    assert response.status_code == 200
    document = response.json()
    components = document["components"]["schemas"]
    assert "ImportOptions" in components
    for endpoint in ("/imports/preview", "/analyses"):
        operation = document["paths"][endpoint]["post"]
        body_schema = operation["requestBody"]["content"]["multipart/form-data"]["schema"]
        body = components[body_schema["$ref"].rsplit("/", 1)[-1]]
        assert "file" in body["required"]
        assert "options" not in body["required"]
        options = body["properties"]["options"]
        if "anyOf" in options:
            options = next(option for option in options["anyOf"] if option.get("type") != "null")
        assert options["contentMediaType"] == "application/json"
        assert options["contentSchema"]["$ref"] == "#/components/schemas/ImportOptions"
