import json

import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture
def client():
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def employees():
    return b"name,sector,salary\nAna,Sales,100\nBruno,Tech,200\nCarla,Sales,300\nDavi,,400\nEva,Tech,"


def analyze(client, content, query=None, options=None, endpoint="/analyses"):
    data = {}
    if query is not None:
        data["query"] = query if isinstance(query, str) else json.dumps(query)
    if options is not None:
        data["options"] = json.dumps(options)
    return client.post(endpoint, files={"file": ("data.csv", content, "text/csv")}, data=data)


def result_of(response):
    assert response.status_code == 200, response.text
    return response.json()["query_result"]


def metric_values(metrics):
    return {(metric["operation"], metric["column"]): metric["value"] for metric in metrics}


def assert_invalid_query(response):
    assert response.status_code == 422, response.text
    assert set(response.json()) == {"code", "detail"}
    assert response.json()["code"] == "invalid_query"
    assert isinstance(response.json()["detail"], str)
    assert response.json()["detail"]


def test_default_query_records_effective_columns_and_row_count(client, employees):
    response = analyze(client, employees, {})

    result = result_of(response)
    assert result["query"]["columns"] == ["name", "sector", "salary"]
    assert result["query"]["filters"] == []
    assert result["query"]["group_by"] == []
    assert result["query"]["include_null_groups"] is True
    assert result["source_rows"] == result["filtered_rows"] == 5
    assert result["excluded_group_rows"] == 0
    assert result["percentage_base"] == 5
    assert result["groups"] == []
    assert result["metrics"] == [{"operation": "row_count", "column": None, "value": 5}]


def test_numeric_metrics_and_summary_counts(client, employees):
    metrics = [{"operation": "row_count"}] + [
        {"operation": operation, "column": "salary"}
        for operation in ("count", "distinct_count", "sum", "mean", "median", "min", "max")
    ]

    response = analyze(client, employees, {"metrics": metrics})

    result = result_of(response)
    assert metric_values(result["metrics"]) == {
        ("row_count", None): 5,
        ("count", "salary"): 4,
        ("distinct_count", "salary"): 4,
        ("sum", "salary"): 1000,
        ("mean", "salary"): 250,
        ("median", "salary"): 250,
        ("min", "salary"): 100,
        ("max", "salary"): 400,
    }
    summary = response.json()["analysis"]
    assert summary["preenchidos_por_coluna"] == {"name": 5, "sector": 4, "salary": 4}
    assert summary["distintos_por_coluna"] == {"name": 5, "sector": 2, "salary": 4}
    assert summary["estatisticas"]["salary"]["sum"] == 1000
    assert summary["estatisticas"]["salary"]["median"] == 250


def test_employee_counts_and_percentages_by_sector(client, employees):
    response = analyze(client, employees, {"group_by": [{"column": "sector"}]})

    result = result_of(response)
    assert result["percentage_base"] == 5
    assert result["excluded_group_rows"] == 0
    assert [group["keys"] for group in result["groups"]] == [
        {"sector": "Sales"}, {"sector": "Tech"}, {"sector": None},
    ]
    assert [group["row_count"] for group in result["groups"]] == [2, 2, 1]
    assert [group["percentage"] for group in result["groups"]] == [40, 40, 20]
    assert [metric_values(group["metrics"])[("row_count", None)] for group in result["groups"]] == [2, 2, 1]


def test_excluding_null_groups_changes_percentage_base_but_not_global_metrics(client, employees):
    query = {
        "group_by": [{"column": "sector"}],
        "include_null_groups": False,
        "metrics": [{"operation": "sum", "column": "salary"}],
    }

    response = analyze(client, employees, query)

    result = result_of(response)
    assert result["filtered_rows"] == 5
    assert result["excluded_group_rows"] == 1
    assert result["percentage_base"] == 4
    assert metric_values(result["metrics"])[("sum", "salary")] == 1000
    assert [group["percentage"] for group in result["groups"]] == [50, 50]
    assert [metric_values(group["metrics"])[("sum", "salary")] for group in result["groups"]] == [400, 200]
    assert response.json()["analysis"]["total_registros"] == 5


def test_multiple_group_keys_exclude_any_null_key_and_preserve_first_occurrence(client):
    content = b"sector,region,amount\nSales,NE,10\nTech,SE,20\nSales,NE,30\nSales,SE,40\n,NE,50\nTech,,60"
    query = {
        "group_by": [{"column": "sector"}, {"column": "region"}],
        "metrics": [{"operation": "sum", "column": "amount"}],
        "include_null_groups": False,
    }

    response = analyze(client, content, query)

    result = result_of(response)
    assert result["excluded_group_rows"] == 2
    assert result["percentage_base"] == 4
    assert [group["keys"] for group in result["groups"]] == [
        {"sector": "Sales", "region": "NE"},
        {"sector": "Tech", "region": "SE"},
        {"sector": "Sales", "region": "SE"},
    ]
    assert [group["row_count"] for group in result["groups"]] == [2, 1, 1]
    assert [group["percentage"] for group in result["groups"]] == [50, 25, 25]


def test_sales_totals_by_month_use_imported_dates_and_numbers(client):
    content = b"date;amount\n01/11/2026;1.000,50\n15/11/2026;999,50\n01/12/2026;500,00"
    options = {
        "separator": ";", "decimal": ",", "thousands": ".",
        "column_types": {"date": "date", "amount": "number"}, "date_format": "%d/%m/%Y",
    }
    query = {
        "group_by": [{"column": "date", "period": "month"}],
        "metrics": [{"operation": "sum", "column": "amount"}],
    }

    response = analyze(client, content, query, options)

    result = result_of(response)
    assert [group["keys"] for group in result["groups"]] == [{"date": "2026-11"}, {"date": "2026-12"}]
    assert [metric_values(group["metrics"])[("sum", "amount")] for group in result["groups"]] == [2000, 500]
    assert metric_values(result["metrics"])[("sum", "amount")] == 2500


@pytest.mark.parametrize(
    ("period", "keys", "counts"),
    [
        ("day", ["2026-11-27", "2026-11-29", "2027-01-01"], [1, 1, 1]),
        ("month", ["2026-11", "2027-01"], [2, 1]),
        ("year", ["2026", "2027"], [2, 1]),
    ],
)
def test_period_groups_do_not_synthesize_missing_periods(client, period, keys, counts):
    content = b"date,amount\n2026-11-27,10\n2026-11-29,20\n2027-01-01,30"
    query = {"group_by": [{"column": "date", "period": period}]}

    response = analyze(client, content, query, {"column_types": {"date": "date"}})

    result = result_of(response)
    assert [group["keys"]["date"] for group in result["groups"]] == keys
    assert [group["row_count"] for group in result["groups"]] == counts


def test_invalid_converted_date_becomes_null_group(client):
    content = b"date,amount\n2026-11-27,10\ninvalid,20"
    query = {"group_by": [{"column": "date", "period": "month"}]}

    response = analyze(client, content, query, {"column_types": {"date": "date"}})

    result = result_of(response)
    assert [group["keys"] for group in result["groups"]] == [{"date": "2026-11"}, {"date": None}]
    assert [group["percentage"] for group in result["groups"]] == [50, 50]
    assert any(warning["code"] == "type_conversion" for warning in response.json()["import_info"]["warnings"])


@pytest.mark.parametrize(
    ("operator", "value", "count"),
    [
        ("eq", 20, 1), ("ne", 20, 2), ("gt", 20, 1), ("gte", 20, 2),
        ("lt", 20, 1), ("lte", 20, 2), ("in", [10, 30], 2), ("not_in", [10, 30], 1),
        ("in", [None, 10], 2), ("not_in", [None, 10], 2),
        ("in", [None], 1), ("not_in", [None], 3),
        ("is_null", None, 1), ("not_null", None, 3),
    ],
)
def test_numeric_filters_and_explicit_null_membership(client, operator, value, count):
    content = b"name,value\nAna,10\nBruno,20\nCarla,30\nDavi,"
    query = {"filters": [{"column": "value", "operator": operator, "value": value}]}

    response = analyze(client, content, query)

    result = result_of(response)
    assert result["source_rows"] == 4
    assert result["filtered_rows"] == count
    assert response.json()["analysis"]["total_registros"] == count
    assert metric_values(result["metrics"])[("row_count", None)] == count


def test_filters_are_combined_with_and_and_projection_is_applied(client, employees):
    query = {
        "columns": ["sector", "salary"],
        "filters": [
            {"column": "sector", "operator": "eq", "value": "Sales"},
            {"column": "salary", "operator": "gte", "value": 200},
        ],
        "metrics": [{"operation": "sum", "column": "salary"}],
    }

    response = analyze(client, employees, query)

    result = result_of(response)
    assert result["source_rows"] == 5
    assert result["filtered_rows"] == 1
    assert result["query"]["columns"] == ["sector", "salary"]
    assert metric_values(result["metrics"])[("sum", "salary")] == 300
    summary = response.json()["analysis"]
    assert summary["total_colunas"] == 2
    assert summary["preenchidos_por_coluna"] == {"sector": 1, "salary": 1}
    assert "name" not in summary["nulos_por_coluna"]


@pytest.mark.parametrize(("value", "count"), [(".", 2), ("Ana", 2)])
def test_contains_is_literal_and_case_sensitive(client, value, count):
    content = b"name\nAna.A\nana.A\nAnaXA"
    query = {"filters": [{"column": "name", "operator": "contains", "value": value}]}

    response = analyze(client, content, query)

    assert result_of(response)["filtered_rows"] == count


def test_boolean_filter_requires_and_uses_boolean_value(client):
    content = b"name,active\nAna,true\nBruno,false\nCarla,true"
    query = {"filters": [{"column": "active", "operator": "eq", "value": True}]}

    response = analyze(client, content, query, {"column_types": {"active": "boolean"}})

    assert result_of(response)["filtered_rows"] == 2


def test_date_range_uses_iso_values_after_explicit_import_format(client):
    content = b"date,amount\n01/11/2026,10\n15/11/2026,20\n01/12/2026,30"
    options = {"column_types": {"date": "date"}, "date_format": "%d/%m/%Y"}
    query = {
        "filters": [
            {"column": "date", "operator": "gte", "value": "2026-11-01"},
            {"column": "date", "operator": "lt", "value": "2026-12-01"},
        ],
        "metrics": [{"operation": "sum", "column": "amount"}],
    }

    response = analyze(client, content, query, options)

    result = result_of(response)
    assert result["filtered_rows"] == 2
    assert metric_values(result["metrics"])[("sum", "amount")] == 30


def test_text_only_data_supports_counts_and_distinct_ignores_null(client):
    content = b"name,sector\nAna,Sales\nBruno,Tech\nCarla,Sales\nDavi,"
    query = {"metrics": [
        {"operation": "row_count"}, {"operation": "count", "column": "sector"},
        {"operation": "distinct_count", "column": "sector"},
    ]}

    response = analyze(client, content, query)

    result = result_of(response)
    assert response.json()["analysis"]["estatisticas"] == {}
    assert metric_values(result["metrics"]) == {
        ("row_count", None): 4, ("count", "sector"): 3, ("distinct_count", "sector"): 2,
    }


def test_all_null_numeric_metric_values_are_null_except_counts(client):
    content = b"name,amount\nAna,invalid\nBruno,unknown"
    query = {"metrics": [
        {"operation": operation, "column": "amount"}
        for operation in ("count", "distinct_count", "sum", "mean", "median", "min", "max")
    ]}

    response = analyze(client, content, query, {"column_types": {"amount": "number"}})

    result = result_of(response)
    values = metric_values(result["metrics"])
    assert values[("count", "amount")] == values[("distinct_count", "amount")] == 0
    assert all(values[(operation, "amount")] is None for operation in ("sum", "mean", "median", "min", "max"))
    assert response.json()["analysis"]["estatisticas"]["amount"]["sum"] is None


def test_no_matching_rows_returns_empty_summary_and_groups(client, employees):
    query = {
        "filters": [{"column": "salary", "operator": "gt", "value": 10000}],
        "group_by": [{"column": "sector"}],
        "metrics": [{"operation": "row_count"}, {"operation": "sum", "column": "salary"}],
    }

    response = analyze(client, employees, query)

    result = result_of(response)
    assert result["source_rows"] == 5
    assert result["filtered_rows"] == result["percentage_base"] == 0
    assert result["groups"] == []
    assert metric_values(result["metrics"]) == {("row_count", None): 0, ("sum", "salary"): None}
    summary = response.json()["analysis"]
    assert summary["total_registros"] == summary["duplicados"] == 0
    assert all(value == 0 for value in summary["preenchidos_por_coluna"].values())
    assert all(value == 0 for value in summary["distintos_por_coluna"].values())
    assert summary["estatisticas"] == {}


def test_query_does_not_hide_source_import_warnings(client):
    content = b"name,amount\nAna,10\nBruno,invalid"
    options = {"column_types": {"amount": "number"}}
    query = {"filters": [{"column": "name", "operator": "eq", "value": "Ana"}]}

    filtered = analyze(client, content, query, options)
    original = analyze(client, content, options=options)

    assert result_of(filtered)["filtered_rows"] == 1
    assert original.status_code == 200, original.text
    assert filtered.json()["import_info"] == original.json()["import_info"]
    assert any(warning["code"] == "type_conversion" for warning in filtered.json()["import_info"]["warnings"])


def test_query_does_not_change_import_preview(client, employees):
    query = {"filters": [{"column": "salary", "operator": "gt", "value": 10000}]}

    response = analyze(client, employees, query, endpoint="/imports/preview")

    assert response.status_code == 200, response.text
    assert response.json()["total_registros"] == 5
    assert len(response.json()["rows"]) == 5
    assert "query_result" not in response.json()


def test_empty_source_is_rejected_even_with_query(client):
    response = analyze(client, b"name,amount\n", {})

    assert response.status_code == 422
    assert response.json()["code"] == "empty_file"


def test_non_finite_metrics_are_serialized_as_null(client):
    content = b"sector,amount\nSales,1\nSales,inf\nSales,-inf"
    query = {
        "group_by": [{"column": "sector"}],
        "metrics": [{"operation": operation, "column": "amount"} for operation in ("sum", "mean", "min", "max")],
    }

    response = analyze(client, content, query)

    result = result_of(response)
    assert all(metric["value"] is None for metric in result["metrics"])
    assert all(metric["value"] is None for metric in result["groups"][0]["metrics"])
    json.dumps(response.json(), allow_nan=False)


def test_integer_sum_does_not_overflow_int64(client):
    content = b"amount\n4611686018427387904\n4611686018427387904"
    query = {"metrics": [{"operation": "sum", "column": "amount"}]}

    response = analyze(client, content, query)

    result = result_of(response)
    total = metric_values(result["metrics"])[("sum", "amount")]
    assert type(total) is int
    assert total == 9223372036854775808
    assert response.json()["analysis"]["estatisticas"]["amount"]["sum"] > 0


def test_excluding_only_null_groups_keeps_global_metrics_and_zero_percentage_base(client):
    content = b"name,sector,amount\nAna,,10\nBruno,,20"
    query = {
        "group_by": [{"column": "sector"}], "include_null_groups": False,
        "metrics": [{"operation": "sum", "column": "amount"}],
    }

    response = analyze(client, content, query)

    result = result_of(response)
    assert result["filtered_rows"] == result["excluded_group_rows"] == 2
    assert result["percentage_base"] == 0
    assert result["groups"] == []
    assert metric_values(result["metrics"])[("sum", "amount")] == 30


@pytest.mark.parametrize("include_null_groups", [True, False])
def test_non_finite_group_keys_are_normalized_before_grouping(client, include_null_groups):
    content = b"name,key,amount\nAna,inf,10\nBruno,-inf,20\nCarla,1,30"
    query = {
        "group_by": [{"column": "key"}], "include_null_groups": include_null_groups,
        "metrics": [{"operation": "count", "column": "key"}, {"operation": "sum", "column": "amount"}],
    }

    response = analyze(client, content, query)

    result = result_of(response)
    assert metric_values(result["metrics"])[("count", "key")] == 3
    assert metric_values(result["metrics"])[("sum", "amount")] == 60
    assert response.json()["analysis"]["preenchidos_por_coluna"]["key"] == 3
    if include_null_groups:
        assert [group["keys"] for group in result["groups"]] == [{"key": None}, {"key": 1}]
        assert [group["row_count"] for group in result["groups"]] == [2, 1]
        assert result["percentage_base"] == 3
        assert result["excluded_group_rows"] == 0
    else:
        assert [group["keys"] for group in result["groups"]] == [{"key": 1}]
        assert result["percentage_base"] == 1
        assert result["excluded_group_rows"] == 2
    json.dumps(response.json(), allow_nan=False)


@pytest.mark.parametrize("include_null_groups", [True, False])
def test_large_integer_group_keys_remain_distinct_when_column_has_nulls(client, include_null_groups):
    content = b"category,amount\n9007199254740992,10\n9007199254740993,20\n,30"
    query = {
        "group_by": [{"column": "category"}],
        "include_null_groups": include_null_groups,
        "metrics": [{"operation": "sum", "column": "amount"}],
    }

    response = analyze(client, content, query)

    result = result_of(response)
    keys = [group["keys"]["category"] for group in result["groups"]]
    assert keys[:2] == [9007199254740992, 9007199254740993]
    assert all(type(key) is int for key in keys[:2])
    assert metric_values(result["metrics"])[("sum", "amount")] == 60
    assert result["filtered_rows"] == 3
    if include_null_groups:
        assert keys == [9007199254740992, 9007199254740993, None]
        assert result["percentage_base"] == 3
        assert result["excluded_group_rows"] == 0
        expected_sums = [10, 20, 30]
    else:
        assert keys == [9007199254740992, 9007199254740993]
        assert result["percentage_base"] == 2
        assert result["excluded_group_rows"] == 1
        expected_sums = [10, 20]
    assert [metric_values(group["metrics"])[("sum", "amount")] for group in result["groups"]] == expected_sums
    assert all(group["row_count"] == 1 for group in result["groups"])


def test_large_integer_filter_keeps_exact_equality_when_column_has_nulls(client):
    content = b"category,amount\n9007199254740992,10\n9007199254740993,20\n,30"
    query = {
        "filters": [{"column": "category", "operator": "eq", "value": 9007199254740993}],
        "metrics": [{"operation": "sum", "column": "amount"}],
    }

    response = analyze(client, content, query)

    result = result_of(response)
    assert result["source_rows"] == 3
    assert result["filtered_rows"] == 1
    assert metric_values(result["metrics"])[("sum", "amount")] == 20


@pytest.mark.parametrize(
    "query",
    [
        "not-json", "[]", "null", {"unknown": True}, {"columns": []},
        {"columns": ["name", "name"]}, {"metrics": []},
        {"metrics": [{"operation": "row_count", "column": "name"}]},
        {"metrics": [{"operation": "sum"}]}, {"metrics": [{"operation": "variance", "column": "salary"}]},
        {"metrics": [{"operation": "count", "column": "name"}, {"operation": "count", "column": "name"}]},
        {"group_by": [{"column": "sector"}, {"column": "sector"}]},
        {"group_by": [{"column": "sector", "period": "week"}]},
        {"group_by": [{"column": "sector", "unknown": True}]},
        {"filters": [{"column": "name", "operator": "eq"}]},
        {"filters": [{"column": "name", "operator": "in", "value": []}]},
        {"filters": [{"column": "name", "operator": "contains", "value": 1}]},
        {"filters": [{"column": "name", "operator": "is_null", "value": "Ana"}]},
        {"filters": [{"column": "name", "operator": "eq", "value": "Ana", "unknown": True}]},
    ],
)
def test_invalid_query_json_and_schema_have_distinct_error_code(client, employees, query):
    assert_invalid_query(analyze(client, employees, query))


@pytest.mark.parametrize(
    "query",
    [
        {"columns": ["missing"]},
        {"filters": [{"column": "missing", "operator": "eq", "value": 10}]},
        {"metrics": [{"operation": "sum", "column": "missing"}]},
        {"group_by": [{"column": "missing"}]},
        {"columns": ["name"], "filters": [{"column": "salary", "operator": "eq", "value": 10}]},
        {"columns": ["name"], "metrics": [{"operation": "count", "column": "salary"}]},
        {"columns": ["name"], "group_by": [{"column": "sector"}]},
    ],
)
def test_unknown_or_unselected_columns_are_rejected(client, employees, query):
    assert_invalid_query(analyze(client, employees, query))


@pytest.mark.parametrize("column", ["name", "active"])
@pytest.mark.parametrize("operation", ["sum", "mean", "median", "min", "max"])
def test_numeric_metrics_reject_text_and_boolean_columns(client, column, operation):
    content = b"name,active\nAna,true\nBruno,false"
    options = {"column_types": {"active": "boolean"}}
    query = {"metrics": [{"operation": operation, "column": column}]}

    assert_invalid_query(analyze(client, content, query, options))


@pytest.mark.parametrize(
    ("column", "operator", "value"),
    [
        ("salary", "eq", "100"), ("salary", "eq", True),
        ("salary", "contains", "1"), ("name", "gt", "Ana"),
        ("name", "eq", 1), ("salary", "in", [100, "200"]),
    ],
)
def test_incompatible_filter_types_are_rejected(client, employees, column, operator, value):
    query = {"filters": [{"column": column, "operator": operator, "value": value}]}

    assert_invalid_query(analyze(client, employees, query))


def test_numeric_filter_value_is_not_accepted_for_boolean_column(client):
    content = b"active\ntrue\nfalse"
    query = {"filters": [{"column": "active", "operator": "eq", "value": 1}]}

    assert_invalid_query(analyze(client, content, query, {"column_types": {"active": "boolean"}}))


def test_period_group_requires_a_date_column(client, employees):
    query = {"group_by": [{"column": "sector", "period": "month"}]}

    assert_invalid_query(analyze(client, employees, query))


def test_ambiguous_date_filter_is_rejected_even_with_import_date_format(client):
    content = b"date\n27/11/2026"
    options = {"column_types": {"date": "date"}, "date_format": "%d/%m/%Y"}
    query = {"filters": [{"column": "date", "operator": "gte", "value": "10/11/2026"}]}

    assert_invalid_query(analyze(client, content, query, options))


def test_query_types_are_validated_even_when_filter_matches_no_rows(client, employees):
    query = {
        "filters": [{"column": "salary", "operator": "gt", "value": 10000}],
        "metrics": [{"operation": "sum", "column": "sector"}],
    }

    assert_invalid_query(analyze(client, employees, query))


def test_openapi_describes_optional_json_query_and_result(client):
    response = client.get("/openapi.json")

    assert response.status_code == 200
    document = response.json()
    schemas = document["components"]["schemas"]
    operation = document["paths"]["/analyses"]["post"]
    body_ref = operation["requestBody"]["content"]["multipart/form-data"]["schema"]["$ref"]
    body = schemas[body_ref.rsplit("/", 1)[-1]]
    assert "query" not in body["required"]
    query_schema = body["properties"]["query"]
    if "anyOf" in query_schema:
        query_schema = next(item for item in query_schema["anyOf"] if item.get("type") != "null")
    assert query_schema["contentMediaType"] == "application/json"
    assert query_schema["contentSchema"]["$ref"] == "#/components/schemas/QueryOptions"
    assert "QueryOptions" in schemas
    assert "QueryResult" in schemas
    assert "query_result" in schemas["AnalysisResponse"]["properties"]
