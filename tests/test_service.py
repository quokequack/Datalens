
from unittest.mock import Mock

import pandas as pd
import pytest
from pandas.errors import EmptyDataError

from app.analyzer import DataAnalyzer
from app.reader import CSVReader
from app.service import AnalysisService


class TestAnalysisService:
    def test_analyze_bytes(self):
        reader = Mock()
        analyzer = Mock()

        dataframe = pd.DataFrame({"age": [20]})
        reader.read_bytes.return_value = dataframe
        analyzer.analyze.return_value = {
            "total_registros": 5
        }

        service = AnalysisService(reader, analyzer)

        result = service.analyze_bytes(b"fake_csv")

        reader.read_bytes.assert_called_once_with(
            b"fake_csv"
        )

        analyzer.analyze.assert_called_once_with(
            dataframe
        )

        assert result["total_registros"] == 5

    def test_file_and_bytes_produce_the_same_analysis(self, tmp_path):
        content = b"name,age\nAna,20\nBruno,30\nCarla,40\nAna,20"
        csv_path = tmp_path / "people.csv"
        csv_path.write_bytes(content)
        service = AnalysisService(CSVReader(), DataAnalyzer())

        file_result = service.analyze_file(csv_path)
        bytes_result = service.analyze_bytes(content)

        assert file_result == bytes_result
        assert file_result["total_registros"] == 4
        assert file_result["duplicados"] == 1
        assert file_result["estatisticas"]["age"]["mean"] == 27.5

    @pytest.mark.parametrize("content", [b"", b" \n\n", b"name,age\n"])
    def test_reject_bytes_without_records(self, content):
        service = AnalysisService(CSVReader(), DataAnalyzer())

        with pytest.raises(EmptyDataError):
            service.analyze_bytes(content)

    @pytest.mark.parametrize("content", [b"", b" \n\n", b"name,age\n"])
    def test_reject_file_without_records(self, content, tmp_path):
        csv_path = tmp_path / "empty.csv"
        csv_path.write_bytes(content)
        service = AnalysisService(CSVReader(), DataAnalyzer())

        with pytest.raises(EmptyDataError):
            service.analyze_file(csv_path)
