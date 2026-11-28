import json
import math

import pandas as pd

from app.analyzer import DataAnalyzer

class TestDataAnalyzer:
    def setup_method(self):
        self.analyzer = DataAnalyzer()

    def test_total_records(self):
        df = pd.DataFrame({
            "name": ["Ana", "Bruno", "Carla"]
        })

        result = self.analyzer.analyze(df)

        assert result["total_registros"] == 3

    def test_null_values(self):
        df = pd.DataFrame({
            "name": ["Ana", None, "Carla"]
        })

        result = self.analyzer.analyze(df)

        assert result["nulos_por_coluna"]["name"] == 1

    def test_duplicates(self):
        df = pd.DataFrame({
            "name": ["Ana", "Carla", "Ana"]
        })

        result = self.analyzer.analyze(df)

        assert result["duplicados"] == 1

    def test_numeric_average(self):
        df = pd.DataFrame({
            "age": [20, 30, 40]
        })

        result = self.analyzer.analyze(df)

        assert result["estatisticas"]["age"]["mean"] == 30

    def test_undefined_standard_deviation_is_null(self):
        result = self.analyzer.analyze(pd.DataFrame({"age": [20]}))

        assert result["estatisticas"]["age"]["std"] is None
        json.dumps(result, allow_nan=False)

    def test_non_finite_statistics_are_null(self):
        dataframe = pd.DataFrame({"value": [1.0, float("inf"), float("-inf"), None]})

        result = self.analyzer.analyze(dataframe)

        statistics = result["estatisticas"]["value"]
        assert statistics["count"] == 3.0
        assert statistics["min"] is None
        assert statistics["max"] is None
        assert all(value is None or math.isfinite(value) for value in statistics.values())
        json.dumps(result, allow_nan=False)

    def test_non_numeric_data_has_no_numeric_statistics(self):
        result = self.analyzer.analyze(pd.DataFrame({"name": ["Ana", "Bruno"]}))

        assert result["estatisticas"] == {}

